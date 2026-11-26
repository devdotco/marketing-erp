/**
 * Manifest v2: the checks that stand between a model's script and a billable
 * render. Pure — run with `npm run test:video`.
 */
import {
  avatarSeconds,
  avatarStretches,
  brollShare,
  checkManifest,
  DEFAULT_CHARS_PER_SECOND,
  estimateSeconds,
  manifestRepairInstruction,
  ManifestV2Schema,
  parseManifest,
  type ManifestPolicy,
  type ManifestV2,
  type ManifestVisual,
} from "@/lib/video/manifest";
import { NEUTRAL_PROFILE } from "@/lib/content/editorial";

let failures = 0;
const check = (name: string, cond: boolean, got?: unknown) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  got: ${JSON.stringify(got)}`}`);
  if (!cond) failures += 1;
};

/** Text that narrates for about `sec` seconds at the default rate. */
const speech = (sec: number) => "Teams ship and then stop watching. ".repeat(Math.ceil((sec * DEFAULT_CHARS_PER_SECOND) / 35)).trim();

const visual = (over: Partial<ManifestVisual> = {}): ManifestVisual => ({
  type: "title", template: "", title: "", nodes: [], edges: [], series: [], unit: "",
  imageUrl: "", queries: [], text: "Post-launch", attribution: "", ...over,
});

const policy = (over: Partial<ManifestPolicy> = {}): ManifestPolicy => ({
  editorial: NEUTRAL_PROFILE,
  forbidMoney: false,
  allowedCtaHosts: ["dev.co"],
  sourceHosts: ["dev.co"],
  maxAvatarSeconds: 30,
  maxAvatarStretchSec: 30,
  avatarOnlyInHook: true,
  minBrollShare: 0,
  minDurationSec: 1,
  maxDurationSec: 10_000,
  maxStaticSeconds: 12,
  minShorts: 2,
  shortMinSec: 15,
  shortMaxSec: 60,
  ...over,
});

const base = (): ManifestV2 => ({
  version: 2,
  format: "AVATAR_HYBRID",
  source: { url: "https://dev.co/blog/post-launch", title: "After launch", hash: "abc" },
  citations: [{ id: "c1", url: "https://dev.co/blog/post-launch", title: "After launch" }],
  titleOptions: ["Why software projects fail after launch"],
  segments: [
    { id: "n01", role: "hook", text: speech(20), citationIds: [] },
    { id: "n02", role: "explain", text: speech(20), citationIds: ["c1"] },
    { id: "n03", role: "apply", text: speech(20), citationIds: [] },
  ],
  scenes: [
    { id: "s01", segmentId: "n01", from: 0, to: 1, visual: visual({ type: "avatar" }), caption: "" },
    { id: "s02", segmentId: "n02", from: 0, to: 0.5, visual: visual({ type: "diagram", template: "flow", nodes: ["Ship", "Watch", "Fix"] }), caption: "" },
    { id: "s03", segmentId: "n02", from: 0.5, to: 1, visual: visual({ type: "chart", template: "bar", series: [{ label: "Defects found", value: 3, citationId: "c1" }] }), caption: "" },
    { id: "s04", segmentId: "n03", from: 0, to: 0.5, visual: visual({ type: "broll", queries: ["developer monitoring dashboard"] }), caption: "" },
    { id: "s05", segmentId: "n03", from: 0.5, to: 1, visual: visual({ type: "source_image", imageUrl: "https://dev.co/img/a.png" }), caption: "" },
  ],
  shorts: [
    { id: "sh1", segmentIds: ["n01"], hook: "Launch is not the finish line.", copy: { youtubeTitle: "a", youtubeDescription: "b", instagramCaption: "c", tiktokCaption: "d", facebookCaption: "e", hashtags: ["#DevOps"] } },
    { id: "sh2", segmentIds: ["n02"], hook: "Three things break first.", copy: { youtubeTitle: "a", youtubeDescription: "b", instagramCaption: "c", tiktokCaption: "d", facebookCaption: "e", hashtags: [] } },
  ],
  youtube: { description: "What breaks after launch.", tags: ["devops"], chapters: [{ segmentId: "n02", label: "What breaks" }] },
  thumbnailText: "After launch",
  cta: { text: "Talk to DEV.co", url: "https://dev.co/" },
  syntheticMedia: true,
});

const codes = (m: ManifestV2, p = policy()) => checkManifest(m, p).map((d) => d.code);
const withScene = (m: ManifestV2, id: string, over: Partial<ManifestV2["scenes"][number]>) => ({
  ...m,
  scenes: m.scenes.map((s) => (s.id === id ? { ...s, ...over } : s)),
});

// ── A good manifest passes and is valid against the stored schema ───────────
check("a well-formed manifest has no defects", codes(base()).length === 0, checkManifest(base(), policy()));
check("the fixture satisfies ManifestV2Schema", ManifestV2Schema.safeParse(base()).success);

// ── Avatar ──────────────────────────────────────────────────────────────────
check(
  "avatarSeconds counts the avatar's share of its segment",
  Math.abs(avatarSeconds(base()) - estimateSeconds(base().segments[0].text)) < 0.01,
  avatarSeconds(base()),
);
{
  const m = { ...base(), segments: base().segments.map((s) => (s.id === "n01" ? { ...s, text: speech(40) } : s)) };
  check("40 s of avatar breaks the 30 s cap", codes(m).includes("avatar_over_cap"));
}
check("the avatar outside the hook is refused", codes(withScene(base(), "s04", { visual: visual({ type: "avatar" }) })).includes("avatar_outside_hook"));

{
  // The avatar may come back later when the brand allows it, but each run is capped.
  const twoStretches = {
    ...base(),
    scenes: base().scenes.map((s) => (s.id === "s04" ? { ...s, visual: visual({ type: "avatar" }) } : s)),
  };
  check("a returning avatar is fine when the brand allows it", !codes(twoStretches, policy({ avatarOnlyInHook: false })).includes("avatar_outside_hook"));
  const n = avatarStretches(twoStretches).length;
  check("two separated avatar appearances are two stretches", n === 2, n);
  const joined = {
    ...base(),
    scenes: base().scenes.map((s) => (s.segmentId === "n02" ? { ...s, visual: visual({ type: "avatar" }) } : s)),
  };
  const runs = avatarStretches(joined);
  check("avatar across a segment boundary is ONE unbroken stretch", runs.length === 1 && runs[0].sceneIds.length === 3, runs);
  check(
    "a ~40 s unbroken avatar run breaks a 30 s stretch cap even under a higher total cap",
    codes(joined, policy({ avatarOnlyInHook: false, maxAvatarSeconds: 120 })).includes("avatar_stretch_too_long"),
  );
}

// ── B-roll carries the narration ────────────────────────────────────────────
check("B-roll share is a quarter in the fixture (one of four off-avatar halves)", Math.abs(brollShare(base()) - 0.25) < 0.01, brollShare(base()));
check("a brand asking for 60% B-roll refuses the fixture", codes(base(), policy({ minBrollShare: 0.6 })).includes("broll_share_low"));

// ── Figures need sources ────────────────────────────────────────────────────
check(
  "a chart value naming no real citation is refused",
  codes(withScene(base(), "s03", { visual: visual({ type: "chart", series: [{ label: "x", value: 40, citationId: "c9" }] }) })).includes("chart_uncited"),
);
check("a segment citing an unknown source is refused", codes({ ...base(), segments: base().segments.map((s) => ({ ...s, citationIds: ["nope"] })) }).includes("unknown_citation"));

// ── Money, everywhere text appears (DEV.co publishes no prices) ─────────────
check(
  "a money figure inside a DIAGRAM label is caught when the brand forbids it",
  codes(withScene(base(), "s02", { visual: visual({ type: "diagram", nodes: ["Budget: $40,000"] }) }), policy({ forbidMoney: true })).includes("money_forbidden"),
);
check(
  "a money figure in a short's TikTok caption is caught",
  codes({ ...base(), shorts: base().shorts.map((s) => ({ ...s, copy: { ...s.copy, tiktokCaption: "Saved $5k" } })) }, policy({ forbidMoney: true })).includes("money_forbidden"),
);
check("money is fine for a brand that allows it", !codes(withScene(base(), "s02", { visual: visual({ type: "diagram", nodes: ["$40,000"] }) })).includes("money_forbidden"));

// ── Coverage and pacing ─────────────────────────────────────────────────────
check("a gap in a segment's visuals is refused", codes(withScene(base(), "s03", { from: 0.6 })).includes("segment_uncovered"));
check("a reversed scene range is refused", codes(withScene(base(), "s02", { from: 0.5, to: 0.2 })).includes("scene_bounds"));
check(
  "one visual held for a whole 20 s segment breaks a 12 s static limit",
  codes({ ...base(), scenes: [...base().scenes.filter((s) => s.segmentId !== "n03"), { id: "s9", segmentId: "n03", from: 0, to: 1, visual: visual(), caption: "" }] }).includes("static_too_long"),
);
check("the avatar is exempt from the static limit", !codes(base()).includes("static_too_long"));
check("a too-short video is refused", codes(base(), policy({ minDurationSec: 300 })).includes("duration_out_of_range"));

// ── Sources of imagery and destinations ─────────────────────────────────────
check("an image from another site is refused", codes(withScene(base(), "s05", { visual: visual({ type: "source_image", imageUrl: "https://example.com/a.png" }) })).includes("image_offsite"));
check("a CTA off the brand's hosts is refused", codes({ ...base(), cta: { text: "x", url: "https://evil.example/" } }).includes("cta_not_allowed"));
check("a CTA on a subdomain of an allowed host passes", !codes({ ...base(), cta: { text: "x", url: "https://www.dev.co/" } }).includes("cta_not_allowed"));

// ── Shorts ──────────────────────────────────────────────────────────────────
check("one short where two are required is refused", codes({ ...base(), shorts: base().shorts.slice(0, 1) }).includes("too_few_shorts"));
check("a short of a 5 s segment is too short", codes({ ...base(), segments: base().segments.map((s) => (s.id === "n02" ? { ...s, text: speech(5) } : s)) }).includes("short_length"));
check("a short of a missing segment is refused", codes({ ...base(), shorts: [...base().shorts, { ...base().shorts[0], id: "sh3", segmentIds: ["n99"] }] }).includes("short_unknown_segment"));

// ── Repair instruction ──────────────────────────────────────────────────────
{
  const d = checkManifest({ ...base(), cta: { text: "x", url: "https://evil.example/" }, shorts: [] }, policy());
  const text = manifestRepairInstruction(d, "submit_video_manifest");
  check("the repair instruction names every defect by code", d.every((x) => text.includes(`[${x.code}]`)), text);
  check("the repair instruction asks for the COMPLETE manifest", /COMPLETE manifest/.test(text));
}

// ── Parsing hostile tool input ──────────────────────────────────────────────
const ctx = { source: base().source, cta: base().cta };
const toolInput = {
  title_options: "One bare string, not an array",
  citations: [{ id: "c1", url: "https://dev.co/blog/post-launch", title: "After launch" }, { id: "c2", url: "not a url", title: "x" }],
  segments: [{ id: "n01", role: "hook", text: "Hello there.", citation_ids: "c1" }, { id: "n02", role: "bogus", text: "  ", citation_ids: [] }],
  scenes: [{ id: "s01", segment_id: "n01", from: "0", to: 1, visual_type: "avatar", template: "", title: "", nodes: [], edges: [], series: [{ label: "x", value: "oops", citation_id: "c1" }], unit: "", image_url: "", queries: [], text: "", attribution: "", caption: "" }],
  shorts: [{ id: "sh1", segment_ids: ["n01"], hook: "Hi", youtube_title: "t", youtube_description: "d", instagram_caption: "i", tiktok_caption: "k", facebook_caption: "f", hashtags: "#one" }],
  description: "desc", tags: [], chapters: [], thumbnail_text: "Thumb",
};
{
  const m = parseManifest(toolInput, ctx);
  check("parseManifest accepts a bare string where an array was asked for", m?.titleOptions[0] === "One bare string, not an array", m?.titleOptions);
  check("parseManifest drops a citation whose url is not a url", m?.citations.length === 1, m?.citations);
  check("parseManifest drops an empty segment", m?.segments.length === 1, m?.segments);
  check("parseManifest coerces a numeric string for scene bounds", m?.scenes[0].from === 0, m?.scenes[0]);
  check("parseManifest drops a chart value that is not a number", m?.scenes[0].visual.series.length === 0, m?.scenes[0].visual.series);
  check("parseManifest pins syntheticMedia regardless of input", m?.syntheticMedia === true);
  check("parseManifest takes the CTA from the caller, never the model", m?.cta.url === "https://dev.co/");
}
check("no segments at all reads as 'not submitted', not an empty video", parseManifest({ ...toolInput, segments: [] }, ctx) === null);
check("garbage input returns null", parseManifest("nope", ctx) === null);

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL PASS");
