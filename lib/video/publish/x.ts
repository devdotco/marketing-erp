/**
 * X: the v2 chunked media upload (scope media.write), then a post that carries
 * it (tweet.write). X has no drafts, so this runs only from "Publish" on an
 * approved target — draftVideo leaves X targets READY_TO_POST.
 *
 * initialize (JSON) → append ≤5 MB segments (multipart) → finalize → poll
 * STATUS while processing_info says pending/in_progress → POST /2/tweets.
 */
import { AdapterDeps, DraftResult, PublishError, StoredFile, TargetCopy, captionWithTags, defaultSleep, readJson } from "./types";

const API = "https://api.x.com/2";
export const X_CHUNK = 4 * 1024 * 1024;
/** Standard accounts; links count as 23 either way, so this is a slight under-count at worst. */
const MAX_TEXT = 280;

type Processing = { state: "pending" | "in_progress" | "succeeded" | "failed"; check_after_secs?: number; error?: { message?: string } };
type MediaEnvelope = { data: { id: string; processing_info?: Processing } };

export async function publishX(file: StoredFile, copy: TargetCopy, accessToken: string, deps: AdapterDeps = {}): Promise<DraftResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const bearer = { Authorization: `Bearer ${accessToken}` };

  const init = await readJson<MediaEnvelope>(
    await fetchImpl(`${API}/media/upload/initialize`, {
      method: "POST",
      headers: { ...bearer, "Content-Type": "application/json" },
      body: JSON.stringify({ media_type: "video/mp4", total_bytes: file.size, media_category: "tweet_video" }),
    }),
    "X upload start",
  );
  const mediaId = init.data.id;

  for (let i = 0, start = 0; start < file.size; i++, start += X_CHUNK) {
    const end = Math.min(start + X_CHUNK, file.size);
    const form = new FormData();
    form.append("segment_index", String(i));
    form.append("media", new Blob([await file.read(start, end)], { type: "video/mp4" }), "chunk.mp4");
    const res = await fetchImpl(`${API}/media/upload/${mediaId}/append`, { method: "POST", headers: bearer, body: form });
    if (!res.ok) await readJson(res, `X chunk ${i + 1}`);
  }

  let processing = (
    await readJson<MediaEnvelope>(await fetchImpl(`${API}/media/upload/${mediaId}/finalize`, { method: "POST", headers: bearer }), "X upload finish")
  ).data.processing_info;
  for (let polls = 0; processing && processing.state !== "succeeded"; polls++) {
    if (processing.state === "failed") throw new PublishError(`X could not process the video: ${processing.error?.message ?? "unknown error"}`);
    if (polls >= 60) throw new PublishError("X is still processing the video after several minutes; publish again to retry");
    await sleep((processing.check_after_secs ?? 5) * 1000);
    processing = (
      await readJson<MediaEnvelope>(await fetchImpl(`${API}/media/upload?command=STATUS&media_id=${mediaId}`, { headers: bearer }), "X processing check")
    ).data.processing_info;
  }

  const post = await readJson<{ data: { id: string } }>(
    await fetchImpl(`${API}/tweets`, {
      method: "POST",
      headers: { ...bearer, "Content-Type": "application/json" },
      body: JSON.stringify({ text: captionWithTags(copy, MAX_TEXT), media: { media_ids: [mediaId] } }),
    }),
    "X post",
  );
  return { status: "PUBLISHED", platformPostId: post.data.id, platformUrl: `https://x.com/i/status/${post.data.id}` };
}
