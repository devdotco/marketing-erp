/**
 * YouTube: a resumable upload, always Private. "Draft" on YouTube means a
 * private video in Studio; a person sets it Public (or schedules it) there.
 * A vertical video of 3 minutes or less is classed as a Short by YouTube itself
 * — no separate API.
 *
 * containsSyntheticMedia is set: the presenter is an AI avatar of a real person,
 * which is exactly YouTube's "altered or synthetic content" disclosure.
 */
import { AdapterDeps, DraftResult, PublishError, StoredFile, TargetCopy, readJson } from "./types";

const UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status";
/** Must be a multiple of 256 KiB. */
const CHUNK = 32 * 1024 * 1024;
/** Science & Technology. */
const CATEGORY_ID = "28";

export async function draftYoutube(
  file: StoredFile,
  copy: TargetCopy,
  accessToken: string,
  opts: { short: boolean },
  deps: AdapterDeps = {},
): Promise<DraftResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const title = (opts.short && !/#shorts/i.test(copy.title) ? `${copy.title} #Shorts` : copy.title).slice(0, 100);
  const init = await fetchImpl(UPLOAD_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Length": String(file.size),
      "X-Upload-Content-Type": "video/mp4",
    },
    body: JSON.stringify({
      snippet: {
        title,
        description: [copy.text, copy.hashtags.map((t) => (t.startsWith("#") ? t : `#${t}`)).join(" ")].filter(Boolean).join("\n\n").slice(0, 5000),
        tags: copy.hashtags.map((t) => t.replace(/^#/, "")).slice(0, 30),
        categoryId: CATEGORY_ID,
      },
      status: { privacyStatus: "private", selfDeclaredMadeForKids: false, containsSyntheticMedia: true },
    }),
  });
  if (!init.ok) await readJson(init, "YouTube upload start");
  const session = init.headers.get("location");
  if (!session) throw new PublishError("YouTube did not return an upload session");

  let video: { id?: string } | null = null;
  for (let start = 0; start < file.size; start += CHUNK) {
    const end = Math.min(start + CHUNK, file.size);
    const res = await fetchImpl(session, {
      method: "PUT",
      headers: { "Content-Length": String(end - start), "Content-Range": `bytes ${start}-${end - 1}/${file.size}` },
      body: await file.read(start, end),
    });
    // 308 = chunk accepted, more to come.
    if (res.status === 308) continue;
    video = await readJson<{ id?: string }>(res, "YouTube upload");
  }
  if (!video?.id) throw new PublishError("YouTube finished the upload without a video id");
  return {
    status: "DRAFTED",
    platformPostId: video.id,
    platformUrl: opts.short ? `https://youtube.com/shorts/${video.id}` : `https://youtu.be/${video.id}`,
    note: "Private on YouTube — set it Public or schedule it in YouTube Studio.",
  };
}
