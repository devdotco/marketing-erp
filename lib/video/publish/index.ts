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
import type { Integration, IntegrationProvider, Prisma, PublishStatus, PublishTarget, SocialAccount, SocialPlatform } from "@prisma/client";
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
import { publishLinkedIn } from "./linkedin";
import { publishX } from "./x";
import { draftYoutube } from "./youtube";
import { refreshPagesToken } from "@/lib/social/linkedin-pages";
import { refreshXToken } from "@/lib/social/x-publish";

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
    const r = SOCIAL[t.platform] ? await readySocialTarget(t) : await settleTarget(t, integrations, deps);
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

/** Platforms posted from a connected SocialAccount (not an Integration), on "Publish" only — neither has drafts. */
const SOCIAL: Partial<Record<SocialPlatform, { where: Prisma.SocialAccountWhereInput; label: string }>> = {
  TWITTER_X: { where: { platform: "TWITTER_X" }, label: "X" },
  LINKEDIN: { where: { platform: "LINKEDIN", accountType: "COMPANY" }, label: "a LinkedIn Page" },
};

/** The workspace's account for the platform, with a live token. X rotates refresh tokens, so the new one is stored. */
async function socialAccount(workspaceId: string, platform: SocialPlatform): Promise<SocialAccount | null> {
  const spec = SOCIAL[platform]!;
  const account = await prisma.socialAccount.findFirst({ where: { workspaceId, ...spec.where }, orderBy: { updatedAt: "desc" } });
  if (!account) return null;
  const reconnect = (why: string) => new PublishError(`Reconnect ${spec.label} on Social → Accounts: ${why}`, true);
  if (platform === "TWITTER_X" && !account.scopes?.includes("media.write")) throw reconnect("the connection predates video posting");
  if (account.expiresAt.getTime() > Date.now() + 5 * 60_000) return account;
  if (!account.refreshToken) throw reconnect("the token expired");
  const r = await (platform === "TWITTER_X" ? refreshXToken(account.refreshToken) : refreshPagesToken(account.refreshToken)).catch(() => {
    throw reconnect("the token could not be refreshed");
  });
  return prisma.socialAccount.update({
    where: { id: account.id },
    data: { accessToken: r.accessToken, refreshToken: r.refreshToken ?? account.refreshToken, expiresAt: r.expiresAt },
  });
}

/** On approval an X or LinkedIn target only becomes READY_TO_POST (or blocked when no account is connected). */
async function readySocialTarget(target: PublishTarget): Promise<TargetOutcome | null> {
  const spec = SOCIAL[target.platform]!;
  const base = { targetId: target.id, platform: target.platform, short: Boolean(target.videoShortId) };
  const connected = await prisma.socialAccount.count({ where: { workspaceId: target.workspaceId, ...spec.where } });
  const [status, note] = connected
    ? (["READY_TO_POST", `${spec.label} has no drafts — Publish posts it`] as const)
    : (["PUBLISH_BLOCKED", `Connect ${spec.label} on Social → Accounts`] as const);
  const { count } = await prisma.publishTarget.updateMany({
    where: { id: target.id, platformPostId: null, status: { in: ["PENDING", "FAILED", "PUBLISH_BLOCKED"] } },
    data: { status, blockedReason: note, errorMessage: null },
  });
  return count ? { ...base, status, note } : null;
}

/** "Publish" on an approved X or LinkedIn target. */
export async function publishSocialTarget(targetId: string, deps: AdapterDeps = {}): Promise<TargetOutcome | null> {
  const target = await prisma.publishTarget.findUniqueOrThrow({ where: { id: targetId } });
  const spec = SOCIAL[target.platform];
  if (!spec) throw new PublishError(`${target.platform} is not published from here`);
  if (target.status !== "READY_TO_POST" && target.status !== "FAILED") throw new PublishError(`This post is ${target.status}, not ready to post`);
  const base = { targetId: target.id, platform: target.platform, short: Boolean(target.videoShortId) };
  const { count } = await prisma.publishTarget.updateMany({
    where: { id: target.id, platformPostId: null, status: { in: ["READY_TO_POST", "FAILED"] } },
    data: { status: "UPLOADING", errorMessage: null },
  });
  if (count === 0) return null;
  try {
    if (!target.objectKey) throw new PublishError("This target has no rendered file yet");
    const account = await socialAccount(target.workspaceId, target.platform);
    if (!account) throw new PublishError(`Connect ${spec.label} on Social → Accounts`, true);
    const file = await openStoredFile(target.objectKey, deps.fetchImpl);
    const copy = parseCopy(target.copy);
    const r =
      target.platform === "TWITTER_X"
        ? await publishX(file, copy, account.accessToken, deps)
        : await publishLinkedIn(file, copy, account.accessToken, account.organizationUrn ?? account.platformAccountId, deps);
    if (r.status === "READY_TO_POST") throw new PublishError("The adapter returned no post");
    await prisma.publishTarget.update({
      where: { id: target.id },
      data: { status: "PUBLISHED", platformPostId: r.platformPostId, platformUrl: r.platformUrl, publishedAt: new Date(), blockedReason: null },
    });
    await settleProject(target.videoProjectId);
    return { ...base, status: "PUBLISHED", url: r.platformUrl };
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
