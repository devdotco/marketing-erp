/**
 * TikTok: the Content Posting API's inbox upload (scope video.upload). The video
 * lands in the creator's TikTok inbox as a draft; they add sound/text and post
 * from the app. That is TikTok's own draft flow — and unlike Direct Post it
 * does not need TikTok's audit to be visible publicly once posted.
 *
 * FILE_UPLOAD (pushing the bytes) rather than PULL_FROM_URL, which would need
 * the storage domain verified with TikTok.
 */
import { AdapterDeps, DraftResult, PublishError, StoredFile, TargetCopy, defaultSleep, readJson } from "./types";

const API = "https://open.tiktokapis.com/v2";
const MIN_CHUNK = 5 * 1024 * 1024;
const CHUNK = 10 * 1024 * 1024;

/** TikTok's chunk rules: ≥5 MB per chunk, the last chunk absorbs the remainder; under 5 MB is one chunk. */
export function tiktokChunks(size: number): { chunkSize: number; count: number } {
  if (size <= MIN_CHUNK) return { chunkSize: size, count: 1 };
  const count = Math.max(1, Math.floor(size / CHUNK));
  return { chunkSize: CHUNK, count };
}

type Envelope<T> = { data: T; error: { code: string; message: string } };

async function tiktokJson<T>(res: Response, what: string): Promise<T> {
  const body = await readJson<Envelope<T>>(res, what);
  if (body.error && body.error.code !== "ok") {
    const blocked = ["access_token_invalid", "scope_not_authorized", "unaudited_client_can_only_post_to_private_accounts"].includes(body.error.code);
    throw new PublishError(`${what}: ${body.error.message || body.error.code}`, blocked);
  }
  return body.data;
}

export async function draftTiktok(file: StoredFile, _copy: TargetCopy, accessToken: string, deps: AdapterDeps = {}): Promise<DraftResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const auth = { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json; charset=UTF-8" };
  const { chunkSize, count } = tiktokChunks(file.size);

  const init = await tiktokJson<{ publish_id: string; upload_url: string }>(
    await fetchImpl(`${API}/post/publish/inbox/video/init/`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ source_info: { source: "FILE_UPLOAD", video_size: file.size, chunk_size: chunkSize, total_chunk_count: count } }),
    }),
    "TikTok upload start",
  );

  for (let i = 0; i < count; i++) {
    const start = i * chunkSize;
    const end = i === count - 1 ? file.size : start + chunkSize;
    const res = await fetchImpl(init.upload_url, {
      method: "PUT",
      headers: { "Content-Type": "video/mp4", "Content-Length": String(end - start), "Content-Range": `bytes ${start}-${end - 1}/${file.size}` },
      body: await file.read(start, end),
    });
    if (!res.ok && res.status !== 206) throw new PublishError(`TikTok chunk ${i + 1}/${count} failed (${res.status})`);
  }

  // The inbox hand-off is quick; wait for it so a failure is reported here, not silently.
  for (let i = 0; i < 24; i++) {
    const s = await tiktokJson<{ status: string; fail_reason?: string }>(
      await fetchImpl(`${API}/post/publish/status/fetch/`, { method: "POST", headers: auth, body: JSON.stringify({ publish_id: init.publish_id }) }),
      "TikTok status",
    );
    if (s.status === "SEND_TO_USER_INBOX" || s.status === "PUBLISH_COMPLETE") break;
    if (s.status === "FAILED") throw new PublishError(`TikTok rejected the video: ${s.fail_reason ?? "unknown reason"}`);
    await sleep(5000);
  }
  return {
    status: "DRAFTED",
    platformPostId: init.publish_id,
    platformUrl: null,
    note: "In the TikTok inbox — open TikTok, tap the notification, add the caption and post.",
  };
}
