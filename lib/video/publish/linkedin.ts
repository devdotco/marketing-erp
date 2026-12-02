/**
 * LinkedIn company Page: the Videos API (initializeUpload → PUT each part the
 * instructions name, keeping its ETag → finalizeUpload → wait for AVAILABLE),
 * then a Posts API post that carries the video. Scope w_organization_social,
 * on the Community Management app (lib/social/linkedin-pages.ts).
 *
 * No drafts through the API, so like X this runs only from "Publish".
 */
import { restHeaders } from "@/lib/social/linkedin-pages";
import { AdapterDeps, DraftResult, PublishError, StoredFile, TargetCopy, captionWithTags, defaultSleep, readJson } from "./types";

const REST = "https://api.linkedin.com/rest";
const MAX_TEXT = 3000;

/** Commentary is LinkedIn "little text": these characters must be escaped or the post is cut off at them. */
export function littleText(s: string): string {
  return s.replace(/[\\|{}@[\]()<>#*_~]/g, (c) => `\\${c}`);
}

type Init = { value: { video: string; uploadToken: string; uploadInstructions: { uploadUrl: string; firstByte: number; lastByte: number }[] } };

export async function publishLinkedIn(file: StoredFile, copy: TargetCopy, accessToken: string, orgUrn: string, deps: AdapterDeps = {}): Promise<DraftResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? defaultSleep;
  const headers = restHeaders(accessToken);

  const init = await readJson<Init>(
    await fetchImpl(`${REST}/videos?action=initializeUpload`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ initializeUploadRequest: { owner: orgUrn, fileSizeBytes: file.size, uploadCaptions: false, uploadThumbnail: false } }),
    }),
    "LinkedIn upload start",
  );
  const { video, uploadToken, uploadInstructions } = init.value;

  const etags: string[] = [];
  for (const [i, part] of uploadInstructions.entries()) {
    const res = await fetchImpl(part.uploadUrl, {
      method: "PUT",
      headers: { Authorization: headers.Authorization, "Content-Type": "application/octet-stream" },
      body: await file.read(part.firstByte, part.lastByte + 1),
    });
    if (!res.ok) await readJson(res, `LinkedIn part ${i + 1}/${uploadInstructions.length}`);
    const etag = res.headers.get("etag");
    if (!etag) throw new PublishError(`LinkedIn part ${i + 1} returned no ETag`);
    etags.push(etag);
  }

  const fin = await fetchImpl(`${REST}/videos?action=finalizeUpload`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ finalizeUploadRequest: { video, uploadToken, uploadedPartIds: etags } }),
  });
  if (!fin.ok) await readJson(fin, "LinkedIn upload finish");

  for (let polls = 0; ; polls++) {
    const v = await readJson<{ status: string }>(await fetchImpl(`${REST}/videos/${encodeURIComponent(video)}`, { headers }), "LinkedIn processing check");
    if (v.status === "AVAILABLE") break;
    if (v.status === "PROCESSING_FAILED") throw new PublishError("LinkedIn could not process the video");
    if (polls >= 60) throw new PublishError("LinkedIn is still processing the video after several minutes; publish again to retry");
    await sleep(5000);
  }

  const post = await fetchImpl(`${REST}/posts`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      author: orgUrn,
      commentary: littleText(captionWithTags(copy, MAX_TEXT)),
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      content: { media: { title: copy.title || copy.text.slice(0, 100), id: video } },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    }),
  });
  if (!post.ok) await readJson(post, "LinkedIn post");
  const urn = post.headers.get("x-restli-id");
  if (!urn) throw new PublishError("LinkedIn accepted the post but returned no id");
  return { status: "PUBLISHED", platformPostId: urn, platformUrl: `https://www.linkedin.com/feed/update/${urn}` };
}
