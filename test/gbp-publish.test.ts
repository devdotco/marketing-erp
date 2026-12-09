/**
 * gbp-publish.ts against a fake Google: the exact requests a staged post
 * produces, idempotency, error surfacing, and the gallery cadence.
 * Prisma and the Google credential helpers are swapped for fakes at bundle
 * time (see the test:gbp script's --alias flags).
 */
import { db, type FakePhoto } from "./fakes/gbp-prisma";
import { publishStagedGbpPost, withGbpUtm, type StagedGbpPost } from "@/lib/agent-handlers/gbp-publish";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok || !detail ? "" : ` — ${detail}`}`);
}

const TOKEN_A = "a".repeat(64);
const TOKEN_B = "b".repeat(64);
function photo(id: string, token: string, extra: Partial<FakePhoto> = {}): FakePhoto {
  return {
    id, workspaceId: "ws1", publicToken: token, caption: `photo ${id}`, category: "EXTERIOR",
    postCount: 0, lastPostedAt: null, galleryUploadedAt: null, galleryMediaName: null,
    archived: false, createdAt: new Date(id === "p1" ? 1 : 2), ...extra,
  };
}

interface Call { url: string; method: string; body: Record<string, unknown> | null }
let calls: Call[] = [];
let responder: (url: string) => Response = () => new Response("{}");
globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
  return responder(url);
}) as typeof fetch;

const staged = (): StagedGbpPost => ({
  status: "staged",
  summary: "Pool season at Piney Shores.",
  ctaUrl: "https://example.com/?utm_source=google",
  photoId: "p1",
  photoCaption: "pool",
  gbpLocation: "acc1/loc1",
  galleryEveryDays: 7,
});

async function main() {
  // 1. Happy path: post + gallery upload.
  db.photos = [photo("p1", TOKEN_A), photo("p2", TOKEN_B)];
  calls = [];
  responder = (url) =>
    url.endsWith("/localPosts")
      ? Response.json({ name: "accounts/acc1/locations/loc1/localPosts/123", searchUrl: "https://g.co/x" })
      : Response.json({ name: "accounts/acc1/locations/loc1/media/m1" });
  const out = await publishStagedGbpPost("ws1", staged());
  const post = calls[0];
  check("posts to the location's localPosts", post?.url === "https://mybusiness.googleapis.com/v4/accounts/acc1/locations/loc1/localPosts" && post.method === "POST");
  const media = (post?.body?.media as Array<{ sourceUrl: string }>)?.[0];
  check("post carries the photo's public URL", media?.sourceUrl?.endsWith(`/api/gbp-photo/${TOKEN_A}`) ?? false, media?.sourceUrl);
  check("post carries the CTA", (post?.body?.callToAction as { url?: string })?.url === "https://example.com/?utm_source=google");
  check("records postName + published", out.postName === "accounts/acc1/locations/loc1/localPosts/123" && out.status === "published");
  check("photo use counted", db.photos[0].postCount === 1 && db.photos[0].lastPostedAt instanceof Date);
  check("gallery upload sent to /media", calls[1]?.url.endsWith("/locations/loc1/media") && (calls[1]?.body?.locationAssociation as { category?: string })?.category === "EXTERIOR");
  check("gallery recorded", out.gallery?.mediaName === "accounts/acc1/locations/loc1/media/m1" && db.photos[0].galleryUploadedAt instanceof Date);

  // 2. Idempotent.
  calls = [];
  const again = await publishStagedGbpPost("ws1", out);
  check("already-published post is not sent again", calls.length === 0 && again.postName === out.postName);

  // 3. Gallery not due within the window.
  calls = [];
  const second = await publishStagedGbpPost("ws1", { ...staged(), photoId: "p2" });
  check("no gallery upload within 7 days of the last", calls.length === 1 && second.gallery === null);

  // 4. Google rejects the post → throws with Google's reason, photo untouched.
  db.photos = [photo("p1", TOKEN_A)];
  responder = () => Response.json({ error: { status: "PERMISSION_DENIED", message: "API not enabled" } }, { status: 403 });
  let message = "";
  try { await publishStagedGbpPost("ws1", staged()); } catch (e) { message = (e as Error).message; }
  check("post failure throws Google's message", message.includes("403") && message.includes("API not enabled"), message);
  check("failed post does not count photo use", db.photos[0].postCount === 0);

  // 5. Gallery failure is recorded, post still published.
  db.photos = [photo("p1", TOKEN_A)];
  responder = (url) => (url.endsWith("/localPosts") ? Response.json({ name: "posts/9" }) : new Response("nope", { status: 500 }));
  const partial = await publishStagedGbpPost("ws1", staged());
  check("gallery error recorded without failing the post", partial.postName === "posts/9" && Boolean(partial.gallery?.error));

  // 6. galleryEveryDays 0 disables gallery.
  db.photos = [photo("p1", TOKEN_A)];
  responder = () => Response.json({ name: "posts/10" });
  calls = [];
  await publishStagedGbpPost("ws1", { ...staged(), galleryEveryDays: 0 });
  check("galleryEveryDays 0 never uploads to the gallery", calls.length === 1);

  // 7. UTM tagging.
  check("UTM added", withGbpUtm("https://x.com/a") === "https://x.com/a?utm_source=google&utm_medium=organic&utm_campaign=gbp_post");
  check("existing UTM kept", withGbpUtm("https://x.com/?utm_source=gmb").includes("utm_source=gmb"));

  if (failures) { console.error(`${failures} failed`); process.exit(1); }
  console.log("all passed");
}
void main();
