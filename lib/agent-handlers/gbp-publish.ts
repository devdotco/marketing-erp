/**
 * Local SEO / GBP — the "one fresh post per run" path.
 *
 * The run (local-seo-gbp.ts, runMode "One post per run") picks the least-used
 * photo from the client's library (GbpPhoto), writes ONE post around it, and
 * stages it in `output.gbpPublish`. Publishing — here — happens either inside
 * the run (once enough posts have been approved by a person, or when approval
 * is off) or from the approve route via the on-approve hook. Both go through
 * publishStagedGbpPost, which is idempotent: once `postName` is recorded it
 * never posts again.
 *
 * Images: real client photos only. Google requires Business Profile photos to
 * represent the business, so this path never generates images. Google fetches
 * the bytes from the public /api/gbp-photo/<token> route; the token is 32
 * random bytes and is the only thing that route accepts.
 *
 * Gallery: alongside the post, about once every `galleryEveryDays` days a
 * photo that has never been in the profile's photo gallery is added to it.
 * A gallery failure is recorded on the run but never undoes a published post.
 */
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { googleCredentials, liveCallFailed } from "@/lib/integrations/google";
import { resolvePropertyOverride } from "@/lib/integrations/google-resources";
import { AgentInputError } from "@/lib/ai/errors";
import { appUrl } from "@/lib/base-path";

export const GBP_V4 = "https://mybusiness.googleapis.com/v4";

/** Business Profile caps a post summary at 1,500 characters. */
export const GBP_SUMMARY_MAX = 1500;

export const GBP_PHOTO_CATEGORIES = [
  "EXTERIOR",
  "INTERIOR",
  "COMMON_AREA",
  "ROOMS",
  "TEAMS",
  "AT_WORK",
  "PRODUCT",
  "ADDITIONAL",
] as const;

export interface GbpTarget {
  accessToken: string;
  accountId: string;
  locationId: string;
}

export interface StagedGbpPost {
  status: "staged" | "published";
  summary: string;
  angle?: string;
  ctaUrl?: string;
  photoId: string;
  photoCaption: string;
  /** Set by gbpLocation at run time so approval publishes to the same place. */
  gbpLocation: string;
  galleryEveryDays: number;
  postName?: string;
  searchUrl?: string;
  publishedAt?: string;
  gallery?: { photoId: string; mediaName?: string; error?: string; at: string } | null;
}

export function newPhotoToken(): string {
  return randomBytes(32).toString("hex");
}

export function gbpPhotoUrl(publicToken: string): string {
  return appUrl(`/api/gbp-photo/${publicToken}`);
}

/**
 * The connected location for a workspace. `override` is a dropdown value
 * ("accountId/locationId"); it's checked against what the grant can reach.
 */
export async function resolveGbpTarget(workspaceId: string, override: string): Promise<GbpTarget | null> {
  const integration = await prisma.integration.findUnique({
    where: { workspaceId_provider: { workspaceId, provider: "GOOGLE_BUSINESS_PROFILE" } },
  });
  if (!integration) return null;
  const creds = await googleCredentials(integration);
  const resolved = await resolvePropertyOverride("GOOGLE_BUSINESS_PROFILE", creds, override);
  const [accountId, locationId] = resolved ? resolved.split("/") : [creds.account_id, creds.location_id];
  if (!accountId || !locationId) {
    throw new AgentInputError(
      "Google Business Profile is connected, but no location has been selected.",
      "Open Integrations → Google Business Profile and choose a location.",
      "integration_not_configured",
    );
  }
  return { accessToken: creds.access_token, accountId, locationId };
}

function locationBase(t: GbpTarget): string {
  return `${GBP_V4}/accounts/${t.accountId}/locations/${t.locationId}`;
}

export interface RecentGbpPost {
  summary?: string;
  topicType?: string;
  createTime?: string;
}

export async function fetchRecentPosts(t: GbpTarget, pageSize = 10): Promise<RecentGbpPost[]> {
  const res = await fetch(`${locationBase(t)}/localPosts?pageSize=${pageSize}`, {
    headers: { Authorization: `Bearer ${t.accessToken}` },
  });
  if (!res.ok) {
    throw liveCallFailed("Google Business Profile", `Local Posts API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  const data = (await res.json()) as { localPosts?: RecentGbpPost[] };
  return data.localPosts ?? [];
}

/** Least-posted photo first; ties go to the one posted longest ago (never-posted first). */
export async function pickPostPhoto(workspaceId: string) {
  const photo = await prisma.gbpPhoto.findFirst({
    where: { workspaceId, archived: false },
    orderBy: [{ postCount: "asc" }, { lastPostedAt: { sort: "asc", nulls: "first" } }, { createdAt: "asc" }],
    select: { id: true, caption: true, category: true, publicToken: true, postCount: true },
  });
  if (!photo) {
    throw new AgentInputError(
      "There are no photos in this workspace's GBP photo library.",
      "Open Agents → Local SEO / GBP → Photo library and upload real photos of the business, each with a one-line caption.",
      "missing_input",
    );
  }
  return photo;
}

/** Google's error body is JSON with a message; keep it short for the run page. */
async function googleError(res: Response): Promise<string> {
  const text = await res.text();
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string; status?: string } };
    if (parsed.error?.message) return `${res.status} ${parsed.error.status ?? ""} ${parsed.error.message}`.trim();
  } catch {
    // not JSON
  }
  return `${res.status} ${text.slice(0, 300)}`;
}

/**
 * Publish a staged post (and, when due, one gallery photo). Safe to call twice:
 * a recorded postName short-circuits. Throws on a post failure so the approve
 * route releases its claim and the run page shows Google's reason.
 */
export async function publishStagedGbpPost(workspaceId: string, staged: StagedGbpPost): Promise<StagedGbpPost> {
  if (staged.postName) return staged;

  const target = await resolveGbpTarget(workspaceId, staged.gbpLocation);
  if (!target) {
    throw new AgentInputError(
      "Google Business Profile is not connected for this workspace.",
      "Connect it on the Integrations page, then approve this run again.",
      "integration_not_configured",
    );
  }

  const photo = await prisma.gbpPhoto.findFirst({
    where: { id: staged.photoId, workspaceId },
    select: { id: true, publicToken: true },
  });
  if (!photo) {
    throw new AgentInputError(
      "The photo this post was written around has been deleted from the library.",
      "Reject this run and run the agent again to pick another photo.",
      "missing_input",
    );
  }

  const payload: Record<string, unknown> = {
    languageCode: "en-US",
    summary: staged.summary.slice(0, GBP_SUMMARY_MAX),
    topicType: "STANDARD",
    media: [{ mediaFormat: "PHOTO", sourceUrl: gbpPhotoUrl(photo.publicToken) }],
  };
  if (staged.ctaUrl) payload.callToAction = { actionType: "LEARN_MORE", url: staged.ctaUrl };

  const res = await fetch(`${locationBase(target)}/localPosts`, {
    method: "POST",
    headers: { Authorization: `Bearer ${target.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Google rejected the post: ${await googleError(res)}`);
  }
  const created = (await res.json()) as { name?: string; searchUrl?: string };
  const now = new Date();

  await prisma.gbpPhoto.update({
    where: { id: photo.id },
    data: { postCount: { increment: 1 }, lastPostedAt: now },
  });

  const published: StagedGbpPost = {
    ...staged,
    status: "published",
    postName: created.name ?? "created",
    searchUrl: created.searchUrl,
    publishedAt: now.toISOString(),
  };
  published.gallery = await maybeUploadGalleryPhoto(workspaceId, target, staged.galleryEveryDays, now);
  return published;
}

async function maybeUploadGalleryPhoto(
  workspaceId: string,
  target: GbpTarget,
  everyDays: number,
  now: Date,
): Promise<StagedGbpPost["gallery"]> {
  if (everyDays <= 0) return null;
  const since = new Date(now.getTime() - everyDays * 86_400_000);
  const recent = await prisma.gbpPhoto.findFirst({
    where: { workspaceId, galleryUploadedAt: { gte: since } },
    select: { id: true },
  });
  if (recent) return null;

  const next = await prisma.gbpPhoto.findFirst({
    where: { workspaceId, archived: false, galleryUploadedAt: null },
    orderBy: { createdAt: "asc" },
    select: { id: true, publicToken: true, category: true, caption: true },
  });
  if (!next) return null; // every photo is already in the gallery

  const at = now.toISOString();
  try {
    const res = await fetch(`${locationBase(target)}/media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${target.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        mediaFormat: "PHOTO",
        locationAssociation: { category: next.category || "ADDITIONAL" },
        sourceUrl: gbpPhotoUrl(next.publicToken),
        description: next.caption.slice(0, 250),
      }),
    });
    if (!res.ok) return { photoId: next.id, error: await googleError(res), at };
    const media = (await res.json()) as { name?: string };
    await prisma.gbpPhoto.update({
      where: { id: next.id },
      data: { galleryUploadedAt: now, galleryMediaName: media.name ?? null },
    });
    return { photoId: next.id, mediaName: media.name, at };
  } catch (err) {
    return { photoId: next.id, error: err instanceof Error ? err.message : String(err), at };
  }
}

/** Add UTM tags so GBP post clicks are attributable in GA4. Leaves existing utm_* alone. */
export function withGbpUtm(url: string): string {
  try {
    const u = new URL(url);
    if (!u.searchParams.has("utm_source")) u.searchParams.set("utm_source", "google");
    if (!u.searchParams.has("utm_medium")) u.searchParams.set("utm_medium", "organic");
    if (!u.searchParams.has("utm_campaign")) u.searchParams.set("utm_campaign", "gbp_post");
    return u.toString();
  } catch {
    return url;
  }
}
