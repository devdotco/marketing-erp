/**
 * Facebook Reels and Instagram Reels, on the Page token the Meta integration
 * already stores (lib/integrations/meta.ts). Both have Meta fetch the file from
 * a presigned URL rather than being pushed the bytes.
 *
 * Facebook: start → rupload (file_url) → finish with video_state=DRAFT, so the
 * Reel waits in Meta Business Suite for a person to publish or schedule.
 *
 * Instagram: the Graph API has no drafts. draftInstagram() only checks the
 * account and reports READY_TO_POST — the draft is the approved package in this
 * app — and publishInstagram() posts it when a person presses Publish.
 */
import { META_GRAPH_VERSION, type MetaCredentials } from "@/lib/integrations/meta";
import { AdapterDeps, DraftResult, PublishError, StoredFile, TargetCopy, captionWithTags, defaultSleep, readJson } from "./types";

const GRAPH = `https://graph.facebook.com/${META_GRAPH_VERSION}`;
const RUPLOAD = `https://rupload.facebook.com/video-upload/${META_GRAPH_VERSION}`;

function needUrl(file: StoredFile): string {
  if (!file.publicUrl) throw new PublishError("Meta fetches the video from a URL, and video storage (R2) is not configured", true);
  return file.publicUrl;
}

export async function draftFacebookReel(file: StoredFile, copy: TargetCopy, creds: MetaCredentials, deps: AdapterDeps = {}): Promise<DraftResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const url = needUrl(file);
  const form = (o: Record<string, string>) => new URLSearchParams({ ...o, access_token: creds.page_access_token });

  const start = await readJson<{ video_id: string }>(
    await fetchImpl(`${GRAPH}/${creds.page_id}/video_reels`, { method: "POST", body: form({ upload_phase: "start" }) }),
    "Facebook Reel start",
  );
  await readJson(
    await fetchImpl(`${RUPLOAD}/${start.video_id}`, {
      method: "POST",
      headers: { Authorization: `OAuth ${creds.page_access_token}`, file_url: url },
    }),
    "Facebook Reel upload",
  );
  await readJson(
    await fetchImpl(`${GRAPH}/${creds.page_id}/video_reels`, {
      method: "POST",
      body: form({ upload_phase: "finish", video_id: start.video_id, video_state: "DRAFT", description: captionWithTags(copy, 2200) }),
    }),
    "Facebook Reel finish",
  );
  return {
    status: "DRAFTED",
    platformPostId: start.video_id,
    platformUrl: null,
    note: `Draft Reel on ${creds.page_name} — publish or schedule it in Meta Business Suite.`,
  };
}

export async function draftInstagram(creds: MetaCredentials): Promise<DraftResult> {
  if (!creds.ig_user_id) {
    throw new PublishError(`${creds.page_name} has no linked Instagram Business account — link one and reconnect Meta`, true);
  }
  return { status: "READY_TO_POST", note: `Instagram has no drafts. Approved and ready — press Publish to post it to @${creds.ig_username ?? creds.ig_user_id}.` };
}

export async function publishInstagram(file: StoredFile, copy: TargetCopy, creds: MetaCredentials, deps: AdapterDeps = {}): Promise<DraftResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  if (!creds.ig_user_id) throw new PublishError(`${creds.page_name} has no linked Instagram Business account`, true);
  const token = creds.page_access_token;

  const container = await readJson<{ id: string }>(
    await fetchImpl(`${GRAPH}/${creds.ig_user_id}/media`, {
      method: "POST",
      body: new URLSearchParams({ media_type: "REELS", video_url: needUrl(file), caption: captionWithTags(copy, 2200), share_to_feed: "true", access_token: token }),
    }),
    "Instagram Reel container",
  );
  // Instagram transcodes before it will publish; a 5-minute ceiling is generous for a 60 s short.
  for (let i = 0; ; i++) {
    const s = await readJson<{ status_code: string; status?: string }>(
      await fetchImpl(`${GRAPH}/${container.id}?fields=status_code,status&access_token=${encodeURIComponent(token)}`),
      "Instagram Reel status",
    );
    if (s.status_code === "FINISHED") break;
    if (s.status_code === "ERROR" || s.status_code === "EXPIRED") throw new PublishError(`Instagram could not process the video: ${s.status ?? s.status_code}`);
    if (i >= 60) throw new PublishError("Instagram was still processing the video after 5 minutes");
    await sleep(5000);
  }
  const media = await readJson<{ id: string }>(
    await fetchImpl(`${GRAPH}/${creds.ig_user_id}/media_publish`, {
      method: "POST",
      body: new URLSearchParams({ creation_id: container.id, access_token: token }),
    }),
    "Instagram publish",
  );
  const link = await fetchImpl(`${GRAPH}/${media.id}?fields=permalink&access_token=${encodeURIComponent(token)}`)
    .then((r) => (r.ok ? (r.json() as Promise<{ permalink?: string }>) : {}))
    .catch(() => ({}) as { permalink?: string });
  return { status: "PUBLISHED", platformPostId: media.id, platformUrl: (link as { permalink?: string }).permalink ?? null };
}
