/**
 * The platform draft adapters and the R2 presigner. No network: every adapter
 * runs against a scripted fake fetch that records what it was sent. Run with
 * `npm run test:video`.
 */
import { presignUrl } from "@/lib/video/storage";
import { draftYoutube } from "@/lib/video/publish/youtube";
import { draftFacebookReel, draftInstagram, publishInstagram } from "@/lib/video/publish/meta";
import { draftTiktok, tiktokChunks } from "@/lib/video/publish/tiktok";
import { littleText, publishLinkedIn } from "@/lib/video/publish/linkedin";
import { publishX, X_CHUNK } from "@/lib/video/publish/x";
import { captionWithTags, PublishError, type StoredFile, type TargetCopy } from "@/lib/video/publish/types";

let failures = 0;
const check = (name: string, cond: boolean, got?: unknown) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  got: ${JSON.stringify(got)}`}`);
  if (!cond) failures += 1;
};

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
function fakeFetch(responses: Array<(c: Call) => Response>) {
  const calls: Call[] = [];
  let i = 0;
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const c: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: init?.body,
    };
    calls.push(c);
    const r = responses[Math.min(i++, responses.length - 1)];
    return r(c);
  }) as typeof fetch;
  return { impl, calls };
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function memFile(size: number, publicUrl: string | null = "https://r2.example/v.mp4?sig=1"): StoredFile {
  return { key: "k/v.mp4", size, publicUrl, read: async (s, e) => new Uint8Array(new ArrayBuffer(e - s)) };
}
const copy: TargetCopy = { title: "Run your books on one ledger", text: "ERP.io keeps a shadow ledger from day one.", hashtags: ["erp", "#accounting"] };
const noSleep = async () => {};

async function main() {
  // ── SigV4 presign: AWS's published example (s3 "Authenticating Requests: Using Query Parameters") ──
  const url = presignUrl({
    method: "GET",
    host: "examplebucket.s3.amazonaws.com",
    path: "/test.txt",
    region: "us-east-1",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    expiresSec: 86400,
    now: new Date("2013-05-24T00:00:00Z"),
  });
  check(
    "presign matches AWS's documented signature",
    url.endsWith("X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"),
    url,
  );

  // ── Captions ──
  check("hashtags appended once, with #", captionWithTags(copy, 2200).endsWith("#erp #accounting"), captionWithTags(copy, 2200));
  check("a tag already in the text is not repeated", !captionWithTags({ ...copy, text: "Hello #erp" }, 2200).includes("#erp #"), captionWithTags({ ...copy, text: "Hello #erp" }, 2200));
  check("caption is cut to the platform limit", captionWithTags({ ...copy, text: "x".repeat(3000) }, 2200).length === 2200);

  // ── YouTube: resumable, private, synthetic disclosed, chunked ──
  {
    const size = 70 * 1024 * 1024;
    const f = fakeFetch([
      () => new Response(null, { status: 200, headers: { location: "https://upload.example/session" } }),
      () => new Response(null, { status: 308 }),
      () => new Response(null, { status: 308 }),
      () => json({ id: "vid123" }),
    ]);
    const r = await draftYoutube(memFile(size), copy, "tok", { short: true }, { fetchImpl: f.impl });
    const meta = JSON.parse(String(f.calls[0].body));
    check("youtube: uploads Private", meta.status.privacyStatus === "private", meta.status);
    check("youtube: discloses synthetic media (AI avatar)", meta.status.containsSyntheticMedia === true);
    check("youtube: a short is titled #Shorts", meta.snippet.title.endsWith("#Shorts"), meta.snippet.title);
    check("youtube: three 32 MiB-aligned chunks for 70 MiB", f.calls.length === 4 && f.calls[3].headers["content-range"] === `bytes ${64 * 1024 * 1024}-${size - 1}/${size}`, f.calls.map((c) => c.headers["content-range"]));
    check("youtube: DRAFTED with a Shorts URL", r.status === "DRAFTED" && "platformUrl" in r && r.platformUrl === "https://youtube.com/shorts/vid123", r);
  }
  {
    const f = fakeFetch([() => json({ error: { message: "Invalid Credentials" } }, 401)]);
    let err: unknown;
    await draftYoutube(memFile(1000), copy, "bad", { short: false }, { fetchImpl: f.impl }).catch((e) => (err = e));
    check("youtube: a 401 is a blocked error (reconnect), not a retryable failure", err instanceof PublishError && err.blocked, String(err));
  }

  // ── Facebook Reel: start → rupload by URL → finish as DRAFT ──
  {
    const creds = { page_access_token: "ptok", page_id: "p1", page_name: "ERP.io" };
    const f = fakeFetch([() => json({ video_id: "fbv1", upload_url: "x" }), () => json({ success: true }), () => json({ success: true })]);
    const r = await draftFacebookReel(memFile(5000), copy, creds, { fetchImpl: f.impl });
    const finish = new URLSearchParams(String(f.calls[2].body));
    check("facebook: rupload is told the presigned file_url", f.calls[1].headers["file_url"] === "https://r2.example/v.mp4?sig=1", f.calls[1].headers);
    check("facebook: finished as video_state=DRAFT", finish.get("upload_phase") === "finish" && finish.get("video_state") === "DRAFT", Object.fromEntries(finish));
    check("facebook: DRAFTED", r.status === "DRAFTED");
    let err: unknown;
    await draftFacebookReel(memFile(5000, null), copy, creds, { fetchImpl: f.impl }).catch((e) => (err = e));
    check("facebook: no storage URL is blocked, not attempted", err instanceof PublishError && err.blocked);
  }

  // ── Instagram: no drafts; publish only on request ──
  {
    const creds = { page_access_token: "ptok", page_id: "p1", page_name: "ERP.io", ig_user_id: "ig1", ig_username: "erp.io" };
    const d = await draftInstagram(creds);
    check("instagram: drafting reports READY_TO_POST, posts nothing", d.status === "READY_TO_POST");
    let err: unknown;
    await draftInstagram({ ...creds, ig_user_id: undefined }).catch((e) => (err = e));
    check("instagram: no linked IG account is blocked", err instanceof PublishError && err.blocked);

    const f = fakeFetch([
      () => json({ id: "cont1" }),
      () => json({ status_code: "IN_PROGRESS" }),
      () => json({ status_code: "FINISHED" }),
      () => json({ id: "media9" }),
      () => json({ permalink: "https://instagram.com/reel/abc" }),
    ]);
    const r = await publishInstagram(memFile(5000), copy, creds, { fetchImpl: f.impl, sleep: noSleep });
    const create = new URLSearchParams(String(f.calls[0].body));
    check("instagram: container is a REEL from the presigned URL", create.get("media_type") === "REELS" && create.get("video_url") === "https://r2.example/v.mp4?sig=1");
    check("instagram: waits for FINISHED before publishing", f.calls[3].url.endsWith("/ig1/media_publish"), f.calls.map((c) => c.url));
    check("instagram: PUBLISHED with permalink", r.status === "PUBLISHED" && "platformUrl" in r && r.platformUrl === "https://instagram.com/reel/abc", r);
  }

  // ── TikTok: inbox upload, chunk rules ──
  check("tiktok: under 5 MB is one chunk", JSON.stringify(tiktokChunks(4_000_000)) === JSON.stringify({ chunkSize: 4_000_000, count: 1 }));
  check("tiktok: 25 MB is two 10 MB chunks, the last absorbing the rest", JSON.stringify(tiktokChunks(25 * 1024 * 1024)) === JSON.stringify({ chunkSize: 10 * 1024 * 1024, count: 2 }));
  {
    const size = 25 * 1024 * 1024;
    const ok = { error: { code: "ok", message: "" } };
    const f = fakeFetch([
      () => json({ data: { publish_id: "pub1", upload_url: "https://up.tiktok/1" }, ...ok }),
      () => new Response(null, { status: 206 }),
      () => new Response(null, { status: 201 }),
      () => json({ data: { status: "PROCESSING_UPLOAD" }, ...ok }),
      () => json({ data: { status: "SEND_TO_USER_INBOX" }, ...ok }),
    ]);
    const r = await draftTiktok(memFile(size), copy, "tt", { fetchImpl: f.impl, sleep: noSleep });
    const init = JSON.parse(String(f.calls[0].body));
    check("tiktok: inbox endpoint, FILE_UPLOAD", f.calls[0].url.endsWith("/post/publish/inbox/video/init/") && init.source_info.source === "FILE_UPLOAD", init);
    check("tiktok: last chunk runs to the end of the file", f.calls[2].headers["content-range"] === `bytes ${10 * 1024 * 1024}-${size - 1}/${size}`, f.calls[2].headers);
    check("tiktok: DRAFTED once in the inbox", r.status === "DRAFTED" && "platformPostId" in r && r.platformPostId === "pub1");
  }
  {
    const f = fakeFetch([() => json({ data: {}, error: { code: "scope_not_authorized", message: "no video.upload" } })]);
    let err: unknown;
    await draftTiktok(memFile(1000), copy, "tt", { fetchImpl: f.impl, sleep: noSleep }).catch((e) => (err = e));
    check("tiktok: a missing scope is blocked (reconnect)", err instanceof PublishError && err.blocked, String(err));
  }
  {
    const size = 2 * X_CHUNK + 10;
    const f = fakeFetch([
      () => json({ data: { id: "m1" } }),
      () => new Response(null, { status: 204 }),
      () => new Response(null, { status: 204 }),
      () => new Response(null, { status: 204 }),
      () => json({ data: { id: "m1", processing_info: { state: "pending", check_after_secs: 1 } } }),
      () => json({ data: { id: "m1", processing_info: { state: "succeeded" } } }),
      () => json({ data: { id: "t9" } }, 201),
    ]);
    const r = await publishX(memFile(size), copy, "xt", { fetchImpl: f.impl, sleep: noSleep });
    const init = JSON.parse(String(f.calls[0].body));
    check("x: initialize as tweet_video with the file size", f.calls[0].url.endsWith("/2/media/upload/initialize") && init.media_category === "tweet_video" && init.total_bytes === size, init);
    const appends = f.calls.filter((c) => c.url.endsWith("/media/upload/m1/append"));
    check("x: three segments, indexed from 0", appends.length === 3 && (appends[2].body as FormData).get("segment_index") === "2", appends.length);
    check("x: polls STATUS until processing succeeds", f.calls[5].url.includes("command=STATUS&media_id=m1"), f.calls[5].url);
    const post = JSON.parse(String(f.calls[6].body));
    check("x: the post carries the media and the tagged caption", post.media.media_ids[0] === "m1" && post.text.includes("#erp"), post);
    check("x: PUBLISHED with the status URL", r.status === "PUBLISHED" && "platformUrl" in r && r.platformUrl === "https://x.com/i/status/t9", r);
  }
  {
    const f = fakeFetch([() => json({ title: "Forbidden", detail: "missing media.write" }, 403)]);
    let err: unknown;
    await publishX(memFile(1000), copy, "xt", { fetchImpl: f.impl, sleep: noSleep }).catch((e) => (err = e));
    check("x: a 403 is blocked (reconnect)", err instanceof PublishError && err.blocked, String(err));
  }
  check("linkedin: little-text reserved characters are escaped", littleText("#ERP (new) @x") === "\\#ERP \\(new\\) \\@x", littleText("#ERP (new) @x"));
  {
    const f = fakeFetch([
      () => json({ value: { video: "urn:li:video:V1", uploadToken: "tok", uploadInstructions: [
        { uploadUrl: "https://up.li/1", firstByte: 0, lastByte: 99 },
        { uploadUrl: "https://up.li/2", firstByte: 100, lastByte: 149 },
      ] } }),
      () => new Response(null, { status: 200, headers: { etag: "e1" } }),
      () => new Response(null, { status: 200, headers: { etag: "e2" } }),
      () => new Response(null, { status: 200 }),
      () => json({ status: "PROCESSING" }),
      () => json({ status: "AVAILABLE" }),
      () => new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:S1" } }),
    ]);
    const r = await publishLinkedIn(memFile(150), copy, "li", "urn:li:organization:42", { fetchImpl: f.impl, sleep: noSleep });
    const init = JSON.parse(String(f.calls[0].body));
    check("linkedin: initializeUpload owned by the Page, with the file size", init.initializeUploadRequest.owner === "urn:li:organization:42" && init.initializeUploadRequest.fileSizeBytes === 150, init);
    check("linkedin: versioned REST headers", f.calls[0].headers["linkedin-version"] === "202510", f.calls[0].headers);
    check("linkedin: parts are uploaded at the byte ranges LinkedIn gave", (f.calls[2].body as Uint8Array).byteLength === 50);
    const fin = JSON.parse(String(f.calls[3].body));
    check("linkedin: finalize sends the ETags in order", JSON.stringify(fin.finalizeUploadRequest.uploadedPartIds) === '["e1","e2"]', fin);
    const post = JSON.parse(String(f.calls[6].body));
    check("linkedin: post by the Page, carrying the video", post.author === "urn:li:organization:42" && post.content.media.id === "urn:li:video:V1" && post.lifecycleState === "PUBLISHED", post);
    check("linkedin: PUBLISHED with the feed URL", r.status === "PUBLISHED" && "platformUrl" in r && r.platformUrl === "https://www.linkedin.com/feed/update/urn:li:share:S1", r);
  }

  if (failures) {
    console.error(`\n${failures} failure(s)`);
    process.exit(1);
  }
  console.log("\nall video-publish checks passed");
}

main();
