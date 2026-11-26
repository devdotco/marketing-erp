/**
 * Final approval → every target of the video goes to its platform as a draft.
 *
 * Each PublishTarget moves PENDING|FAILED → UPLOADING by compare-and-set before
 * any network call, so two approvals racing (or a retry while one is still
 * uploading) cannot upload the same file twice. A target with platformPostId
 * set is never touched again.
 *
 * The project goes RENDERED → PUBLISHING on the first call and PUBLISHING →
 * PUBLISHED once nothing is left pending, uploading or failed. A FAILED target
 * keeps the project in PUBLISHING so "retry" is the same call again.
 */
import type { Integration, IntegrationProvider, PublishStatus, PublishTarget, SocialPlatform } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decryptCredentials } from "@/lib/crypto";
import { googleCredentials } from "@/lib/integrations/google";
import type { MetaCredentials } from "@/lib/integrations/meta";
import { tiktokCredentials } from "@/lib/integrations/tiktok";
import { openStoredFile } from "../storage";
import { transitionProject } from "../transition";
import { draftFacebookReel, draftInstagram, publishInstagram } from "./meta";
import { draftTiktok } from "./tiktok";
import { AdapterDeps, DraftResult, PublishError, TargetCopy } from "./types";
import { draftYoutube } from "./youtube";

const PROVIDER: Record<SocialPlatform, IntegrationProvider | null> = {
  YOUTUBE: "YOUTUBE",
  FACEBOOK: "META",
  INSTAGRAM: "META",
  TIKTOK: "TIKTOK",
  LINKEDIN: null,
  TWITTER_X: null,
};

const SETTLED: PublishStatus[] = ["DRAFTED", "READY_TO_POST", "PUBLISHED", "PUBLISH_BLOCKED"];

export function parseCopy(json: unknown): TargetCopy {
  const c = (json ?? {}) as Partial<TargetCopy> & { caption?: string; description?: string };
  return {
    title: String(c.title ?? ""),
    text: String(c.text ?? c.description ?? c.caption ?? ""),
    hashtags: Array.isArray(c.hashtags) ? c.hashtags.map(String) : [],
  };
}

async function runAdapter(target: PublishTarget, integration: Integration, deps: AdapterDeps): Promise<DraftResult> {
  if (!target.objectKey) throw new PublishError("This target has no rendered file yet");
  const copy = parseCopy(target.copy);
  switch (target.platform) {
    case "YOUTUBE": {
      const creds = await googleCredentials(integration);
      return draftYoutube(await openStoredFile(target.objectKey, deps.fetchImpl), copy, creds.access_token, { short: Boolean(target.videoShortId) }, deps);
    }
    case "FACEBOOK": {
      const creds = await decryptCredentials<MetaCredentials>(integration.encryptedCredentials);
      return draftFacebookReel(await openStoredFile(target.objectKey, deps.fetchImpl), copy, creds, deps);
    }
    case "INSTAGRAM":
      return draftInstagram(await decryptCredentials<MetaCredentials>(integration.encryptedCredentials));
    case "TIKTOK": {
      const creds = await tiktokCredentials(integration);
      return draftTiktok(await openStoredFile(target.objectKey, deps.fetchImpl), copy, creds.access_token, deps);
    }
    default:
      throw new PublishError(`${target.platform} is not a video platform`, true);
  }
}

export type TargetOutcome = { targetId: string; platform: SocialPlatform; short: boolean; status: PublishStatus; note?: string; url?: string | null };

/** Claim one target (CAS), run its adapter and record the result. Returns null when someone else holds it. */
async function settleTarget(
  target: PublishTarget,
  integrations: Map<IntegrationProvider, Integration>,
  deps: AdapterDeps,
  run: (t: PublishTarget, i: Integration) => Promise<DraftResult> = (t, i) => runAdapter(t, i, deps),
): Promise<TargetOutcome | null> {
  const base = { targetId: target.id, platform: target.platform, short: Boolean(target.videoShortId) };
  const { count } = await prisma.publishTarget.updateMany({
    where: { id: target.id, platformPostId: null, status: { in: ["PENDING", "FAILED", "READY_TO_POST"] } },
    data: { status: "UPLOADING", errorMessage: null, blockedReason: null },
  });
  if (count === 0) return null;

  const provider = PROVIDER[target.platform];
  const integration = provider ? integrations.get(provider) : undefined;
  if (!integration) {
    const reason = `Connect ${provider === "META" ? "Meta (Facebook + Instagram)" : provider ?? target.platform} on the Integrations page`;
    await prisma.publishTarget.update({ where: { id: target.id }, data: { status: "PUBLISH_BLOCKED", blockedReason: reason } });
    return { ...base, status: "PUBLISH_BLOCKED", note: reason };
  }

  try {
    const r = await run(target, integration);
    if (r.status === "READY_TO_POST") {
      await prisma.publishTarget.update({ where: { id: target.id }, data: { status: "READY_TO_POST", blockedReason: r.note } });
      return { ...base, status: "READY_TO_POST", note: r.note };
    }
    await prisma.publishTarget.update({
      where: { id: target.id },
      data: {
        status: r.status,
        platformPostId: r.platformPostId,
        platformUrl: r.platformUrl,
        publishedAt: r.status === "PUBLISHED" ? new Date() : null,
        blockedReason: r.note ?? null,
      },
    });
    return { ...base, status: r.status, note: r.note, url: r.platformUrl };
  } catch (err) {
    const message = (err as Error).message;
    const blocked = err instanceof PublishError && err.blocked;
    await prisma.publishTarget.update({
      where: { id: target.id },
      data: blocked ? { status: "PUBLISH_BLOCKED", blockedReason: message } : { status: "FAILED", errorMessage: message },
    });
    return { ...base, status: blocked ? "PUBLISH_BLOCKED" : "FAILED", note: message };
  }
}

async function workspaceIntegrations(workspaceId: string) {
  const rows = await prisma.integration.findMany({ where: { workspaceId, provider: { in: ["YOUTUBE", "META", "TIKTOK"] } } });
  return new Map(rows.map((r) => [r.provider, r] as const));
}

async function settleProject(projectId: string): Promise<void> {
  const left = await prisma.publishTarget.count({ where: { videoProjectId: projectId, status: { notIn: SETTLED } } });
  if (left > 0) return;
  await transitionProject(projectId, "PUBLISHING", "PUBLISHED").catch(() => {
    /* already moved by a concurrent call */
  });
}

/**
 * Draft every pending target of an approved (RENDERED) or in-progress
 * (PUBLISHING) video. `platforms` narrows it, e.g. a retry of TikTok alone.
 */
export async function draftVideo(projectId: string, opts: { platforms?: SocialPlatform[]; approvedBy?: string } = {}, deps: AdapterDeps = {}): Promise<TargetOutcome[]> {
  const project = await prisma.videoProject.findUniqueOrThrow({ where: { id: projectId }, select: { id: true, workspaceId: true, status: true } });
  if (project.status === "RENDERED") {
    await transitionProject(project.id, "RENDERED", "PUBLISHING", opts.approvedBy ? { finalApprovedBy: opts.approvedBy, finalApprovedAt: new Date() } : {});
  } else if (project.status !== "PUBLISHING" && project.status !== "PUBLISHED") {
    throw new PublishError(`Only a rendered, approved video can be drafted (this one is ${project.status})`);
  }
  const targets = await prisma.publishTarget.findMany({
    where: { videoProjectId: projectId, ...(opts.platforms ? { platform: { in: opts.platforms } } : {}) },
    orderBy: [{ videoShortId: "asc" }, { platform: "asc" }],
  });
  const integrations = await workspaceIntegrations(project.workspaceId);
  const out: TargetOutcome[] = [];
  // One at a time: uploads are large, and YouTube's quota is per project, not per call.
  for (const t of targets) {
    const r = await settleTarget(t, integrations, deps);
    if (r) out.push(r);
  }
  await settleProject(projectId);
  return out;
}

/** Instagram has no drafts: this is the Publish button on an approved, READY_TO_POST Reel. */
export async function publishInstagramTarget(targetId: string, deps: AdapterDeps = {}): Promise<TargetOutcome | null> {
  const target = await prisma.publishTarget.findUniqueOrThrow({ where: { id: targetId } });
  if (target.platform !== "INSTAGRAM") throw new PublishError("Only Instagram targets are published from here");
  if (target.status !== "READY_TO_POST") throw new PublishError(`This Reel is ${target.status}, not ready to post`);
  const integrations = await workspaceIntegrations(target.workspaceId);
  const r = await settleTarget(target, integrations, deps, async (t, i) => {
    if (!t.objectKey) throw new PublishError("This target has no rendered file yet");
    const creds = await decryptCredentials<MetaCredentials>(i.encryptedCredentials);
    return publishInstagram(await openStoredFile(t.objectKey, deps.fetchImpl), parseCopy(t.copy), creds, deps);
  });
  await settleProject(target.videoProjectId);
  return r;
}
