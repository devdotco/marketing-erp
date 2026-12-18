/**
 * Local end-to-end run of one manifest: narration → avatar → B-roll → render.
 *
 *   node src/local-run.mjs fixtures/erpio-intro.json [--stage narration|avatar|broll|images|stills|render|thumbnails|all]
 *                          [--only master|shorts] [--platforms tiktok,instagram,facebook]
 *
 * The brand comes from the manifest's optional `brand` block (name, theme,
 * speak rules, assets); a manifest without one is ERP.io, as before.
 *
 * Every billable stage writes its result into .work/<name>/ and is skipped on a
 * re-run when its inputs have not changed, so a visual fix costs a render, not
 * another voice or avatar. Keys come from files outside the repo:
 *   ~/tools/heygen/HEYGEN_API_KEY.txt, ~/tools/pexels/PEXELS_API_KEY.txt,
 *   ~/tools/remotion/REMOTION_LICENSE_KEY.txt
 * Nothing here publishes anything.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

// ── Config for this run ────────────────────────────────────────────────────
// The presenters. HeyGen's own labels are unreliable (Nate's groups are both
// named "Ryan Nead", the voice named "Nate Nead" is not him), so go by id only.
// Each person speaks ONLY with their own voice, and their looks must sit in
// their own groups; the avatar stage re-checks that against HeyGen. Group
// b73ddd0c90b74654a7413e4c38ccfca5 (labelled "Nate Nead") is Dallin: never use it.
const PEOPLE = {
  nate: { name: "Nate Nead", groups: ["636fc8b4d9e5425f833dfa25f2d6023e", "4e35e121df0c4b6f986b7765b6a188fe"], voiceId: "73e24b1a22784b2396d0d218f8ad2756", voiceSeed: 7 },
  eric: { name: "Eric Lamanna", groups: ["b0a7cb52295a42a08100b69b37a6bc17"], voiceId: "2a17e59ff4be4927910b8ad49098c309", voiceSeed: 7 },
  tim: { name: "Tim Carter", groups: ["9004853279534664baa8fe885538db80"], voiceId: "7ea383fa58cc4bfea1760db7e8f61351", voiceSeed: 7 },
  samuel: { name: "Samuel Edwards", groups: ["1fa086262c864bc59b480142f2215310"], voiceId: "7cd56df5022641adb6fc092b62ddbcdc", voiceSeed: 7 },
};
const NEVER_GROUPS = ["b73ddd0c90b74654a7413e4c38ccfca5"];
const NEVER_VOICES = ["1069b762071d404f8c456e2b84bd5e03", "7b112183cbc64d23b91e6288eb840509"];
const HEYGEN_ENGINE = "avatar_v";
/**
 * Every usable look, by person (checked by eye: Nate 2026-12-02, the rest
 * 2026-12-03). `kind` is "video" for a filmed digital twin, "photo" for a
 * HeyGen photo avatar (landscape ones, plus any marked `portrait: true` on request:
 * those must be checked for 16:9 framing on first use).
 * Videos rotate so the same scene isn't on every channel: each new video gets
 * the person's setting used least recently, then the look in it used least
 * recently. `faceCrop` frames head and shoulders in the 1920×1080 clip for
 * thumbnails (crop=w:h:x:y); a manifest's thumbnails.face.crop overrides it.
 */
const LOOKS = [
  { person: "nate", group: "636fc8b4d9e5425f833dfa25f2d6023e", kind: "video", id: "17bdbe4034844962ae2ccb8390a5f68f", setting: "couch", note: "blue shirt, leaning on the couch", faceCrop: "560:620:690:50" },
  { person: "nate", group: "636fc8b4d9e5425f833dfa25f2d6023e", kind: "video", id: "171050d5b0b5419f9eca2ed6f3b09ac0", setting: "couch", note: "grey tee, centre of the couch", faceCrop: "600:660:718:40" },
  { person: "nate", group: "636fc8b4d9e5425f833dfa25f2d6023e", kind: "video", id: "8b6f9da2580e42feb9ca43476265bae9", setting: "couch", note: "grey tee and cap, centre of the couch", faceCrop: "520:580:730:40" },
  { person: "nate", group: "636fc8b4d9e5425f833dfa25f2d6023e", kind: "video", id: "47b81c68d29647bbabac433fa13e1633", setting: "kitchen", note: "grey suit at the kitchen island", faceCrop: "520:580:820:30" },
  { person: "nate", group: "636fc8b4d9e5425f833dfa25f2d6023e", kind: "video", id: "f31d768fed9246bbadbd821345e4ca63", setting: "kitchen", note: "grey suit at the kitchen island, wider", faceCrop: "500:556:770:40" },
  { person: "nate", group: "636fc8b4d9e5425f833dfa25f2d6023e", kind: "video", id: "c6c0fb2fc6b64d58870e320ef273e0fa", setting: "studio", note: "grey suit on black, close", faceCrop: "760:840:550:0" },
  { person: "nate", group: "636fc8b4d9e5425f833dfa25f2d6023e", kind: "video", id: "a682aa18ba024f2ea86c9be662d3caea", setting: "office", note: "navy tee, home office, close", faceCrop: "700:780:640:60" },
  { person: "nate", group: "636fc8b4d9e5425f833dfa25f2d6023e", kind: "video", id: "5ed0782079604caab2ca3f65631c7501", setting: "wall", note: "grey tee, plain wall", faceCrop: "560:620:632:150" },
  { person: "nate", group: "636fc8b4d9e5425f833dfa25f2d6023e", kind: "video", id: "73b40d0eb5654fc3baf1e62580d0eae1", setting: "plant", note: "blue shirt, standing by a plant", faceCrop: "760:840:580:0" },
  { person: "nate", group: "636fc8b4d9e5425f833dfa25f2d6023e", kind: "video", id: "f51e8798820c4d6c92b9e7432ceb9ebe", setting: "plant", note: "black tee, standing by a plant" },
  { person: "nate", group: "4e35e121df0c4b6f986b7765b6a188fe", kind: "video", id: "6f6de147824b45cd9617257032065b5f", setting: "plant", note: "light blue shirt by a plant, 4K", faceCrop: "700:780:632:40" },
  { person: "nate", group: "4e35e121df0c4b6f986b7765b6a188fe", kind: "photo", id: "07a2263134194301b443d940b1eb2bcc", setting: "polo", note: "navy polo, plain grey wall (photo avatar)", faceCrop: "780:860:570:20" },
  { person: "nate", group: "4e35e121df0c4b6f986b7765b6a188fe", kind: "photo", id: "63330e9788834eb487234336263860fa", setting: "blue-shirt", note: "blue button-down, plain grey wall (photo avatar)", faceCrop: "860:960:530:0" },
  { person: "nate", group: "4e35e121df0c4b6f986b7765b6a188fe", kind: "photo", id: "0253e001d06a44d19e50d718e01f8e16", setting: "suit", note: "navy suit and tie (photo avatar, PORTRAIT image: check the 16:9 framing)", portrait: true },
  { person: "eric", group: "b0a7cb52295a42a08100b69b37a6bc17", kind: "video", id: "4cc6350429d44d568d46176e3bde4b37", setting: "podcast", note: "Hawaiian shirt at a mic, grey backdrop", faceCrop: "800:900:540:0" },
  { person: "eric", group: "b0a7cb52295a42a08100b69b37a6bc17", kind: "photo", id: "413f3aaff15c4f72bf4c80f35de74a43", setting: "studio", note: "navy polo, lit studio wall (photo avatar)", faceCrop: "900:1000:470:0" },
  { person: "eric", group: "b0a7cb52295a42a08100b69b37a6bc17", kind: "photo", id: "9d48c923d80942188a5435a62394b946", setting: "grey", note: "navy polo, plain grey (photo avatar)", faceCrop: "760:840:580:10" },
  { person: "tim", group: "9004853279534664baa8fe885538db80", kind: "video", id: "a2f7f9cbd1e44ce096f5892949aa5685", setting: "plant", note: "Hawaiian shirt, standing by a plant", faceCrop: "760:840:700:0" },
  { person: "tim", group: "9004853279534664baa8fe885538db80", kind: "photo", id: "7345954865384e9792d3111dc80e228b", setting: "office", note: "tropical shirt, office with a city view (photo avatar)", faceCrop: "800:900:525:0" },
  { person: "tim", group: "9004853279534664baa8fe885538db80", kind: "photo", id: "519369c2e0834cfd98f6350752e76669", setting: "office", note: "floral shirt, office with a city view (photo avatar)", faceCrop: "800:900:480:0" },
  { person: "samuel", group: "1fa086262c864bc59b480142f2215310", kind: "video", id: "30b5d644900e4e18b01f2b9d11de5ba9", setting: "plant", note: "white polo, standing by a plant", faceCrop: "760:840:660:0" },
  { person: "samuel", group: "1fa086262c864bc59b480142f2215310", kind: "photo", id: "34b56e6c34694d738045408fe743a609", setting: "office", note: "navy polo, open office (photo avatar)", faceCrop: "720:800:540:0" },
  { person: "samuel", group: "1fa086262c864bc59b480142f2215310", kind: "photo", id: "be2ed4634cb645628cf7c6eb1aa12bb5", setting: "agency", note: "navy polo, agency office with a marketing slogan on the wall (photo avatar)" },
];
for (const l of LOOKS) if (!PEOPLE[l.person]?.groups.includes(l.group) || NEVER_GROUPS.includes(l.group)) throw new Error(`LOOKS: ${l.id} is not in ${l.person}'s groups`);
/** The look every video used before rotation; kept for manifests rendered with it. */
const LEGACY_LOOK = "17bdbe4034844962ae2ccb8390a5f68f";
/** Which look each video got, newest last. Outside the repo: it is this machine's history. */
const LOOK_HISTORY = path.join(homedir(), "tools", "heygen", "look-history.json");
/** The brand a manifest without a `brand` block gets. */
const ERPIO = {
  name: "ERP.io",
  theme: "erpio",
  /** Display text → what the voice should say. Captions map back to `display`. */
  speak: [{ match: "ERP\\.io", say: "ERP dot I O", display: "ERP.io" }],
  assets: { "erp-boardroom-hero": "~/Projects/erp-io/public/video/erp-boardroom-hero.v2.mp4" },
};
const GAP_MS = 350; // breath between segments
const HEYGEN = "https://api.heygen.com";

// ── Small helpers ──────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const manifestPath = path.resolve(args[0] ?? "");
const flag = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const STAGE = flag("stage", "all");
const key = (file) => readFileSync(path.join(homedir(), "tools", file), "utf8").trim().replace(/^[A-Z_]+=/, "");
const sha = (v) => createHash("sha256").update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex").slice(0, 16);
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
const readJson = (p, d = null) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : d);
const writeJson = (p, v) => writeFileSync(p, JSON.stringify(v, null, 2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const NAME = path.basename(manifestPath, ".json");
const brandIn = { ...ERPIO, ...(manifest.brand ?? {}) };
/**
 * The presenter: `presenter.person` (nate | eric | tim | samuel), else the
 * person a pinned look belongs to, else Nate (every manifest before 2026-12-03).
 * Fixed before narration, because the voice is the person's.
 */
const PERSON_KEY = (() => {
  const want = manifest.presenter?.person?.toLowerCase();
  const pinned = LOOKS.find((l) => l.id === manifest.presenter?.lookId);
  if (want && !PEOPLE[want]) throw new Error(`presenter.person "${want}" is not one of ${Object.keys(PEOPLE).join(", ")}`);
  if (want && pinned && pinned.person !== want) throw new Error(`presenter.lookId ${pinned.id} is ${pinned.person}'s, not ${want}'s; refusing`);
  return want ?? pinned?.person ?? "nate";
})();
const PERSON = PEOPLE[PERSON_KEY];
if (NEVER_VOICES.includes(PERSON.voiceId)) throw new Error("refusing a voice on the never-use list");
const BRAND = {
  heygenEngine: HEYGEN_ENGINE,
  voiceId: PERSON.voiceId,
  voiceSeed: PERSON.voiceSeed,
  name: brandIn.name,
  theme: brandIn.theme,
  speak: brandIn.speak.map((r) => ({ re: new RegExp(r.match, "g"), say: r.say, display: r.display })),
  assets: Object.fromEntries(Object.entries(brandIn.assets ?? {}).map(([k, v]) => [k, v.replace(/^~(?=\/)/, homedir())])),
};
/**
 * Years are read as years ("twenty nineteen", "nineteen ninety-eight", "two thousand five"),
 * not as amounts ("two thousand nineteen"), wherever the text marks a number as a year: after
 * in/since/from/by/until/through/before/after/during/of/between/and/to/early/late/mid/around/the or a
 * month, after "May 14,", or at the start of a sentence. They are added as speak rules, so the
 * captions still show "2019". Counts are written with commas ("2,000 files") and are never touched.
 */
const ONES = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const TEENS = ["ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const twoDigits = (n) => (n < 10 ? ONES[n] : n < 20 ? TEENS[n - 10] : TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : ""));
function yearWords(y) {
  const hi = Math.floor(y / 100), lo = y % 100;
  if (y >= 2000 && y <= 2009) return y === 2000 ? "two thousand" : `two thousand ${ONES[lo]}`;
  return `${twoDigits(hi)} ${lo === 0 ? "hundred" : lo < 10 ? `oh ${ONES[lo]}` : twoDigits(lo)}`;
}
const MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec";
const yearRe = (y) => new RegExp(
  `(?<=(?:\\b(?:[Ii]n|[Ss]ince|[Ff]rom|[Bb]y|[Uu]ntil|[Tt]hrough|[Bb]efore|[Aa]fter|[Dd]uring|of|[Bb]etween|and|to|[Ee]arly|[Ll]ate|[Mm]id|[Aa]round|[Tt]he|${MONTHS})\\s+|\\b\\d{1,2},\\s+|^|[.!?:;]\\s+|\\(|-))(${y})(?![\\d%]|[,.]\\d|\\s*percent)`,
  "g");
const yearsInScript = new Set(
  (manifest.segments ?? []).flatMap((s) => [...String(s.text).matchAll(yearRe("(?:19|20)\\d\\d"))].map((m) => m[1])),
);
// Longest reading first, so the captions turn "two thousand five" into 2005, not "2000 five".
const yearRules = [...yearsInScript].map((y) => ({ re: yearRe(y), say: yearWords(Number(y)), display: y }));
for (const r of yearRules.sort((a, b) => b.say.length - a.say.length)) BRAND.speak.push(r);

/** What the compositions are told about the brand. */
const brandProps = { name: BRAND.name, theme: BRAND.theme };
const WORK = path.join(ROOT, ".work", NAME);

/**
 * The video's look. Pinned in the manifest (`presenter.lookId`) the first time
 * the avatar stage runs, so every re-run, cache key and thumbnail agrees. A
 * manifest with avatar clips from before rotation keeps the look they used.
 * Only the presenter's own looks are ever candidates.
 */
function presenterLook() {
  const mine = LOOKS.filter((l) => l.person === PERSON_KEY);
  const pinned = manifest.presenter?.lookId;
  if (pinned) {
    const look = mine.find((l) => l.id === pinned);
    if (!look) throw new Error(`presenter.lookId ${pinned} is not one of ${PERSON.name}'s looks; refusing`);
    return look;
  }
  const hadClips = Object.keys(readJson(path.join(WORK, "avatar", "clips.json"), {})).length > 0;
  const history = readJson(LOOK_HISTORY, []);
  let look;
  if (hadClips && PERSON_KEY === "nate") look = LOOKS.find((l) => l.id === LEGACY_LOOK);
  else {
    const lastUse = (pred) => history.reduce((at, h, i) => (pred(h) ? i : at), -1);
    const settingOf = (h) => mine.find((l) => l.id === h.lookId)?.setting;
    // A requested setting (`presenter.setting`, from the sheet's Presenter column) narrows the choice.
    const want = manifest.presenter?.setting?.toLowerCase();
    const all = [...new Set(mine.map((l) => l.setting))];
    if (want && !all.includes(want)) throw new Error(`presenter.setting "${want}" is not one of ${PERSON.name}'s: ${all.join(", ")}`);
    const settings = all.filter((s) => !want || s === want).sort((a, b) => lastUse((h) => settingOf(h) === a) - lastUse((h) => settingOf(h) === b));
    const pool = mine.filter((l) => l.setting === settings[0]);
    look = pool.sort((a, b) => lastUse((h) => h.lookId === a.id) - lastUse((h) => h.lookId === b.id))[0];
  }
  manifest.presenter = { ...(manifest.presenter ?? {}), person: PERSON_KEY, lookId: look.id };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  if (!history.some((h) => h.manifest === NAME)) {
    history.push({ manifest: NAME, person: PERSON_KEY, lookId: look.id, setting: look.setting, at: new Date().toISOString() });
    writeJson(LOOK_HISTORY, history);
  }
  log(`presenter ${PERSON.name}, look ${look.id} (${look.setting}: ${look.note}) pinned in the manifest`);
  return look;
}
for (const d of ["", "narration", "avatar", "broll", "out", "public"]) mkdirSync(path.join(WORK, d), { recursive: true });

const COMPOSITOR = path.join(ROOT, `node_modules/@remotion/compositor-${process.platform}-${process.arch}`);
/** Remotion's bundled ffprobe/ffmpeg only find their dylibs from their own folder. */
const ff = (bin, argv) => execFileSync(path.join(COMPOSITOR, bin), argv, { cwd: COMPOSITOR, encoding: "utf8", maxBuffer: 64 << 20 });

async function heygen(method, url, body, headers = {}) {
  const res = await fetch(`${HEYGEN}${url}`, {
    method,
    headers: { "x-api-key": key("heygen/HEYGEN_API_KEY.txt"), ...(body && !(body instanceof FormData) ? { "content-type": "application/json" } : {}), ...headers },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(`HeyGen ${method} ${url} → ${res.status} ${JSON.stringify(json.error ?? json).slice(0, 300)}`);
  return json.data ?? json;
}

// ── WAV (mono PCM16) ───────────────────────────────────────────────────────
function readWav(buf) {
  let off = 12;
  let fmt = null;
  while (off < buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") fmt = { channels: buf.readUInt16LE(off + 10), rate: buf.readUInt32LE(off + 12), bits: buf.readUInt16LE(off + 22) };
    if (id === "data") return { ...fmt, pcm: buf.subarray(off + 8, off + 8 + size) };
    off += 8 + size + (size % 2);
  }
  throw new Error("no data chunk in WAV");
}
function wav({ rate, pcm }) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

const spoken = (text) => BRAND.speak.reduce((t, r) => t.replace(r.re, r.say), text);
/** The narration cache file for a segment. Shared so every stage finds the same audio. */
const segmentWav = (seg) =>
  path.join(WORK, "narration", `${seg.id}-${sha({ text: spoken(seg.text), voice: BRAND.voiceId, seed: BRAND.voiceSeed, model: "heygen-voice-1" })}.wav`);

/**
 * Turn the voice's words back into display words: "ERP dot I O's" → "ERP.io's",
 * "Dev dot co." → "DEV.co.". The last spoken word may carry punctuation or a
 * possessive; whatever follows it is kept.
 */
function displayWords(words) {
  const out = [];
  outer: for (let i = 0; i < words.length; i++) {
    // The voice's timestamps may split "twenty-five" into "twenty", "five": try both readings.
    for (const r of BRAND.speak) for (const said of [r.say.split(/\s+/), r.say.split(/[\s-]+/)]) {
      const n = said.length;
      const head = said.slice(0, -1).every((s, k) => (words[i + k]?.text ?? "").replace(/[^\w]/g, "").toLowerCase() === s.replace(/[^\w]/g, "").toLowerCase());
      const last = words[i + n - 1]?.text ?? "";
      // Only punctuation or a possessive may follow ("a rolling" is not "A R" + "olling").
      if (head && last.toLowerCase().startsWith(said[n - 1].toLowerCase()) && /^(?:['’]?s)?[^\p{L}\p{N}]*$/u.test(last.slice(said[n - 1].length))) {
        out.push({ text: `${r.display}${last.slice(said[n - 1].length)}`, start: words[i].start, end: words[i + n - 1].end });
        i += n - 1;
        continue outer;
      }
    }
    out.push(words[i]);
  }
  return out;
}

// ── Stage 1: narration ─────────────────────────────────────────────────────
async function narration() {
  const segs = [];
  let rate = 44100;
  for (const s of manifest.segments) {
    const text = spoken(s.text);
    const wavPath = segmentWav(s);
    const metaPath = wavPath.replace(/\.wav$/, ".json");
    if (!existsSync(wavPath)) {
      log(`voice ${s.id} (${text.length} chars)`);
      const d = await heygen("POST", "/v3/models/audio/tts", {
        voice_id: BRAND.voiceId, text, model: "heygen-voice-1", language: "en", seed: BRAND.voiceSeed, with_timestamps: true,
      });
      const audio = Buffer.from(await (await fetch(d.audio_url)).arrayBuffer());
      writeFileSync(wavPath, audio);
      writeJson(metaPath, { duration: d.duration, words: d.original_words, characters: text.length });
    } else log(`voice ${s.id} cached`);
    const w = readWav(readFileSync(wavPath));
    if (w.channels !== 1 || w.bits !== 16) throw new Error(`${s.id}: expected mono PCM16, got ${w.channels}ch ${w.bits}-bit`);
    rate = w.rate;
    segs.push({ id: s.id, pcm: w.pcm, meta: readJson(metaPath) });
  }

  // One master track. Every timing downstream is in this track's milliseconds.
  const gap = Buffer.alloc(Math.round((rate * GAP_MS) / 1000) * 2);
  const parts = [];
  const timeline = { segments: [], words: [], durationMs: 0, sampleRate: rate };
  let at = 0;
  for (const s of segs) {
    const ms = (s.pcm.length / 2 / rate) * 1000;
    timeline.segments.push({ id: s.id, startMs: Math.round(at), durationMs: Math.round(ms) });
    // The voice's timestamps drop the "$" of "$50,000": put it back on the captions, in script order.
    const money = [...String(manifest.segments.find((x) => x.id === s.id).text).matchAll(/\$(\d[\d,.]*\d|\d)/g)].map((m) => m[1]);
    // Same for the "%" of "13%".
    const pct = [...String(manifest.segments.find((x) => x.id === s.id).text).matchAll(/(\d[\d,.]*)%/g)].map((m) => m[1]);
    for (const w of displayWords((s.meta.words ?? []).map((x) => ({ text: x.text, start: x.start_time, end: x.end_time })))) {
      let text = w.text;
      if (money.length && !text.startsWith("$") && text.replace(/[^\d,.]+$/, "") === money[0]) { text = `$${text}`; money.shift(); }
      const num = text.match(/^(\d[\d,.]*?)([^\d%]*)$/);
      if (pct.length && num && num[1] === pct[0]) { text = `${num[1]}%${num[2]}`; pct.shift(); }
      timeline.words.push({ segmentId: s.id, text, startMs: Math.round(at + w.start * 1000), endMs: Math.round(at + w.end * 1000) });
    }
    parts.push(s.pcm, gap);
    at += ms + GAP_MS;
  }
  timeline.durationMs = Math.round(at);
  writeFileSync(path.join(WORK, "public", "narration.wav"), wav({ rate, pcm: Buffer.concat(parts) }));
  writeJson(path.join(WORK, "timeline.json"), timeline);
  const chars = manifest.segments.reduce((n, s) => n + spoken(s.text).length, 0);
  log(`narration ${(timeline.durationMs / 1000).toFixed(1)} s · ${chars} chars · ${timeline.words.length} words`);
}

// ── Stage 2: avatar (lip-synced to the master track's own audio) ───────────
/**
 * One HeyGen clip per avatar SCENE, rendered from exactly that scene's slice of
 * the narration — so a flashback mid-segment pays for its seconds on screen,
 * not for the whole segment.
 */
async function avatar() {
  const timeline = readJson(path.join(WORK, "timeline.json"));
  if (!timeline) throw new Error("run narration first");
  const clips = readJson(path.join(WORK, "avatar", "clips.json"), {});
  const LOOK = presenterLook();
  for (const scene of manifest.scenes.filter((s) => s.visual.type === "avatar")) {
    const seg = manifest.segments.find((s) => s.id === scene.segmentId);
    const w = readWav(readFileSync(segmentWav(seg)));
    const samples = w.pcm.length / 2;
    const a = Math.round(samples * scene.from) * 2;
    const b = Math.round(samples * scene.to) * 2;
    const audio = wav({ rate: w.rate, pcm: w.pcm.subarray(a, b) });
    const cacheKey = sha({ wav: sha(audio.toString("base64")), look: LOOK.id, engine: BRAND.heygenEngine });
    const out = path.join(WORK, "public", `avatar-${scene.id}.mp4`);
    if (clips[scene.id]?.cacheKey === cacheKey && existsSync(out)) {
      log(`avatar ${scene.id} cached`);
      continue;
    }
    // A whole-segment clip rendered before scenes were keyed by id is the same audio: reuse it.
    const legacy = clips[scene.segmentId];
    if (scene.from === 0 && scene.to === 1 && legacy && existsSync(path.join(WORK, "public", legacy.file))) {
      copyFileSync(path.join(WORK, "public", legacy.file), out);
      clips[scene.id] = { ...legacy, cacheKey, file: path.basename(out) };
      delete clips[scene.segmentId];
      writeJson(path.join(WORK, "avatar", "clips.json"), clips);
      log(`avatar ${scene.id} reused from ${legacy.file}`);
      continue;
    }
    // The person, not just the look: refuse a look outside the presenter's own group.
    if (!PERSON.groups.includes(LOOK.group) || NEVER_GROUPS.includes(LOOK.group)) throw new Error(`look ${LOOK.id} is not ${PERSON.name}'s; refusing`);
    const looks = await heygen("GET", `/v3/avatars/looks?group_id=${LOOK.group}`);
    const look = (Array.isArray(looks) ? looks : looks.data ?? []).find((l) => l.id === LOOK.id);
    if (!look) throw new Error(`look ${LOOK.id} is not in avatar group ${LOOK.group}; refusing`);
    if (!look.supported_api_engines?.includes(BRAND.heygenEngine)) throw new Error(`look does not support ${BRAND.heygenEngine}; refusing rather than substituting`);

    log(`avatar ${scene.id}: uploading ${((b - a) / 2 / w.rate).toFixed(1)} s of ${seg.id}`);
    const form = new FormData();
    form.append("file", new Blob([audio], { type: "audio/wav" }), `${scene.id}.wav`);
    const asset = await heygen("POST", "/v3/assets", form, { "Idempotency-Key": `asset-${cacheKey}` });
    const created = await heygen(
      "POST",
      "/v3/videos",
      { type: "avatar", avatar_id: LOOK.id, engine: { type: BRAND.heygenEngine }, audio_asset_id: asset.asset_id, resolution: "1080p", aspect_ratio: "16:9", title: `${NAME} ${scene.id}` },
      { "Idempotency-Key": `video-${cacheKey}` },
    );
    log(`avatar ${scene.id}: rendering ${created.video_id}`);
    let v;
    for (;;) {
      await sleep(15000);
      // A dropped connection while polling is not a failed render: try again next round.
      try { v = await heygen("GET", `/v3/videos/${created.video_id}`); } catch (e) { if (!/fetch failed/.test(String(e?.message))) throw e; log(`avatar ${scene.id}: poll failed (${e.cause?.code ?? e.message}), retrying`); continue; }
      if (v.status === "completed") break;
      if (v.status === "failed") throw new Error(`avatar render failed: ${JSON.stringify(v).slice(0, 300)}`);
    }
    writeFileSync(out, Buffer.from(await (await fetch(v.video_url)).arrayBuffer()));
    clips[scene.id] = { cacheKey, videoId: created.video_id, durationSec: v.duration, file: path.basename(out) };
    writeJson(path.join(WORK, "avatar", "clips.json"), clips);
    log(`avatar ${scene.id}: ${v.duration}s saved`);
  }
}

// ── Stage 3: B-roll ────────────────────────────────────────────────────────
/** How long each scene is on screen, in seconds, from the real narration. */
function sceneSeconds(timeline, scene) {
  const seg = timeline.segments.find((s) => s.id === scene.segmentId);
  return (seg.durationMs / 1000) * (scene.to - scene.from);
}

async function pexelsSearch(query) {
  const u = new URL("https://api.pexels.com/videos/search");
  u.searchParams.set("query", query);
  u.searchParams.set("per_page", "20");
  u.searchParams.set("orientation", "landscape");
  u.searchParams.set("size", "medium");
  const res = await fetch(u, { headers: { Authorization: key("pexels/PEXELS_API_KEY.txt") } });
  if (!res.ok) throw new Error(`Pexels ${res.status} for "${query}"`);
  return (await res.json()).videos ?? [];
}

/**
 * The best clip for a scene: real footage, at least full HD, long enough to
 * cover the scene without looping, never used twice in one video. Ranked by
 * how well the length fits and how many query words its page describes.
 */
function pickClip(videos, need, used, query) {
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 3);
  const ranked = [];
  for (const v of videos) {
    if (used.has(v.id) || v.duration < need + 0.5) continue;
    const files = (v.video_files ?? []).filter((f) => f.file_type === "video/mp4" && f.width >= 1920 && f.height >= 1080 && f.width / f.height > 1.7);
    if (files.length === 0) continue;
    const file = files.sort((a, b) => a.width - b.width)[0]; // smallest file that is still full HD
    const slug = (v.url ?? "").toLowerCase();
    const relevance = words.filter((w) => slug.includes(w)).length;
    const fit = Math.min(v.duration, need * 3) / (need * 3); // prefer room to choose a start, not 60 s clips
    ranked.push({ v, file, score: relevance * 2 + fit });
  }
  ranked.sort((a, b) => b.score - a.score);
  return ranked[0] ?? null;
}

async function broll() {
  const timeline = readJson(path.join(WORK, "timeline.json"));
  if (!timeline) throw new Error("run narration first");
  const chosen = readJson(path.join(WORK, "broll", "chosen.json"), {});
  // Clips a person (or a review pass) turned down, per scene. Never offered again.
  const rejected = readJson(path.join(WORK, "broll", "rejected.json"), {});
  const used = new Set([...Object.values(chosen).map((c) => c.pexelsId), ...Object.values(rejected).flat()].filter(Boolean));
  for (const scene of manifest.scenes.filter((s) => s.visual.type === "broll")) {
    const need = sceneSeconds(timeline, scene);
    if (chosen[scene.id] && existsSync(path.join(WORK, "public", chosen[scene.id].file)) && chosen[scene.id].durationSec >= need) {
      continue;
    }
    const assetQuery = scene.visual.queries.find((q) => q.startsWith("asset:"));
    if (assetQuery) {
      const name = assetQuery.slice("asset:".length);
      const src = BRAND.assets[name];
      if (!src || !existsSync(src)) throw new Error(`brand asset "${name}" not found`);
      const file = `broll-${scene.id}-${name}.mp4`;
      copyFileSync(src, path.join(WORK, "public", file));
      const durationSec = Number(ff("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path.join(WORK, "public", file)]).trim());
      chosen[scene.id] = { file, durationSec, license: `Brand-owned (${BRAND.name})`, attribution: "" };
      continue;
    }
    let pick = null;
    for (const q of scene.visual.queries) {
      pick = pickClip(await pexelsSearch(q), need, used, q);
      if (pick) break;
    }
    if (!pick) throw new Error(`no B-roll long enough (${need.toFixed(1)} s) for ${scene.id}: ${scene.visual.queries.join(" | ")}`);
    const file = `broll-${scene.id}-${pick.v.id}.mp4`;
    log(`broll ${scene.id}: pexels ${pick.v.id} ${pick.file.width}x${pick.file.height} ${pick.v.duration}s for ${need.toFixed(1)}s`);
    writeFileSync(path.join(WORK, "public", file), Buffer.from(await (await fetch(pick.file.link)).arrayBuffer()));
    used.add(pick.v.id);
    chosen[scene.id] = {
      file, pexelsId: pick.v.id, durationSec: pick.v.duration, width: pick.file.width, height: pick.file.height,
      pageUrl: pick.v.url, license: "Pexels License", attribution: pick.v.user?.name ?? "", attributionUrl: pick.v.user?.url ?? "",
    };
    writeJson(path.join(WORK, "broll", "chosen.json"), chosen);
  }
  writeJson(path.join(WORK, "broll", "chosen.json"), chosen);
  log(`broll: ${Object.keys(chosen).length} clips ready`);
}

// ── Stage 4: source images ─────────────────────────────────────────────────
/**
 * Every `source_image` scene's imageUrl (a page or embed on the brand's own
 * site) screenshotted twice with Remotion's own headless Chrome: at a desktop
 * width for 16:9 and a phone width for 9:16. The page's own charts, not a
 * redraw of them. Cached by URL; delete the file to recapture.
 */
async function images() {
  const scenes = manifest.scenes.filter((s) => s.visual.type === "source_image");
  const todo = scenes.flatMap((s) => [["wide", 1200], ["tall", 480]].map(([k, w]) => ({ s, w, file: path.join(WORK, "public", `img-${s.id}-${k}.png`) })));
  const missing = todo.filter((t) => !existsSync(t.file));
  if (!missing.length) return log(`images: ${todo.length} cached`);
  const { ensureBrowser } = await import("@remotion/renderer");
  await ensureBrowser();
  const chrome = path.join(ROOT, "node_modules/.remotion/chrome-headless-shell", `${process.platform === "darwin" ? "mac" : "linux"}-${process.arch}`);
  const bin = execFileSync("find", [chrome, "-name", "chrome-headless-shell", "-type", "f"], { encoding: "utf8" }).trim().split("\n")[0];
  const { spawn } = await import("node:child_process");
  const port = 9333;
  const proc = spawn(bin, ["--headless", `--remote-debugging-port=${port}`, "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
  try {
    let wsUrl;
    for (let i = 0; i < 60 && !wsUrl; i++) {
      await sleep(250);
      wsUrl = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).then((l) => l.find((x) => x.type === "page")?.webSocketDebuggerUrl).catch(() => null);
    }
    const ws = new WebSocket(wsUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    let seq = 0;
    const waiting = new Map();
    ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); waiting.delete(d.id); };
    const cdp = (method, params = {}) => new Promise((r) => { const id = ++seq; waiting.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
    await cdp("Page.enable");
    for (const t of missing) {
      const viewport = (height) => cdp("Emulation.setDeviceMetricsOverride", { width: t.w, height, deviceScaleFactor: 2, mobile: false });
      await viewport(1000);
      await cdp("Page.navigate", { url: t.s.visual.imageUrl });
      await sleep(4500); // charts animate in
      // `visual.selector` (+ `selectorIndex`) crops to one element of an ordinary page, such as a
      // blog post's inline chart. A stylesheet hides everything but that element, so cookie
      // banners, chat widgets and popups that open on a timer never reach the shot.
      const sel = t.s.visual.selector;
      if (sel) {
        await viewport(1000);
        await sleep(1500);
        const el = await cdp("Runtime.evaluate", {
          returnByValue: true,
          expression: `(() => {
            const e = document.querySelectorAll(${JSON.stringify(sel)})[${Number(t.s.visual.selectorIndex ?? 0)}];
            if (!e) return null;
            e.classList.add("__vr-keep");
            const st = document.createElement("style");
            st.textContent = "body * { visibility: hidden !important; } .__vr-keep, .__vr-keep * { visibility: visible !important; opacity: 1 !important; transition: none !important; animation: none !important; }";
            document.head.appendChild(st);
            e.scrollIntoView({ block: "start" });
            const b = e.getBoundingClientRect();
            return { x: b.x + scrollX, y: b.y + scrollY, w: b.width, h: b.height };
          })()`,
        }).then((d) => d.result.result.value);
        if (!el) throw new Error(`${t.s.id}: no element ${sel}[${t.s.visual.selectorIndex ?? 0}] on ${t.s.visual.imageUrl}`);
        await sleep(800);
        const shot = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: el.x, y: el.y, width: el.w, height: Math.ceil(el.h), scale: 1 } });
        writeFileSync(t.file, Buffer.from(shot.result.data, "base64"));
        log(`image ${path.basename(t.file)} ← ${sel}[${t.s.visual.selectorIndex ?? 0}] of ${t.s.visual.imageUrl}`);
        continue;
      }
      // The graphic's card is the first element with an id; crop to it.
      const box = await cdp("Runtime.evaluate", {
        returnByValue: true,
        expression: `(() => { const e = document.querySelector('[id^="dg-"]') ?? document.body; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; })()`,
      }).then((d) => d.result.result.value);
      await viewport(Math.ceil(box.y + box.h + 8));
      await sleep(600);
      const shot = await cdp("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: t.w, height: Math.ceil(box.y + box.h + 4), scale: 1 } });
      writeFileSync(t.file, Buffer.from(shot.result.data, "base64"));
      log(`image ${path.basename(t.file)} ← ${t.s.visual.imageUrl}`);
    }
    ws.close();
  } finally {
    proc.kill();
  }
}

/** The brand's own files (faces, marks) next to the media, for staticFile(). */
function copyBrandFiles() {
  const dir = path.join(ROOT, "brands", BRAND.theme);
  if (!existsSync(dir)) return;
  for (const f of execFileSync("ls", [dir], { encoding: "utf8" }).split("\n").filter((f) => /\.(woff2?|png|svg)$/.test(f))) {
    copyFileSync(path.join(dir, f), path.join(WORK, "public", f));
  }
}

// ── Remotion bundles ───────────────────────────────────────────────────────
// bundle() writes a 300–600 MB remotion-webpack-bundle-* dir to the OS temp dir and never deletes it;
// they filled the Mac mini's disk (87 dirs = 20 GB by 2026-12-07). Every stage bundles through
// withBundle(), which deletes its bundle when the stage ends, and startup sweeps bundles left by killed runs.
const BUNDLE_PREFIX = "remotion-webpack-bundle-";

function dropBundle(dir) {
  // Only ever a direct child of the temp dir with Remotion's prefix.
  if (path.dirname(path.resolve(dir)) !== path.resolve(tmpdir()) || !path.basename(dir).startsWith(BUNDLE_PREFIX)) return;
  try { rmSync(dir, { recursive: true, force: true }); } catch (e) { log(`could not delete bundle ${dir}: ${e.message}`); }
}

function sweepStaleBundles(maxAgeMs = 3 * 3600_000) {
  let freed = 0;
  for (const name of readdirSync(tmpdir())) {
    if (!name.startsWith(BUNDLE_PREFIX)) continue;
    const dir = path.join(tmpdir(), name);
    try { if (Date.now() - statSync(dir).mtimeMs < maxAgeMs) continue; } catch { continue; } // younger: another render may be using it
    dropBundle(dir);
    freed++;
  }
  if (freed) log(`deleted ${freed} stale Remotion bundle(s) from ${tmpdir()}`);
}

async function withBundle(fn) {
  const { bundle } = await import("@remotion/bundler");
  const serveUrl = await bundle({ entryPoint: path.join(ROOT, "remotion/index.ts"), publicDir: path.join(WORK, "public") });
  try { return await fn(serveUrl); } finally { dropBundle(serveUrl); }
}

// ── Stage 5: render ────────────────────────────────────────────────────────
async function render() {
  const { renderMedia, selectComposition } = await import("@remotion/renderer");
  const timeline = readJson(path.join(WORK, "timeline.json"));
  const broll = readJson(path.join(WORK, "broll", "chosen.json"), {});
  const avatarClips = readJson(path.join(WORK, "avatar", "clips.json"), {});
  const licenseKey = key("remotion/REMOTION_LICENSE_KEY.txt");

  log("bundling compositions");
  copyBrandFiles();
  await withBundle(async (serveUrl) => {
  const baseProps = { manifest, timeline, broll, avatarClips, brand: brandProps };

  const only = flag("only", "all");
  const jobs = [];
  if (only === "all" || only === "master") jobs.push({ id: "Master", props: baseProps, out: "master-16x9.mp4" });
  if (only === "all" || only === "shorts") {
    const platforms = flag("platforms", "tiktok,instagram,facebook").split(",");
    const pickShorts = flag("shorts", "");
    for (const sh of manifest.shorts.filter((x) => !pickShorts || pickShorts.split(",").includes(x.id))) {
      for (const platform of platforms) jobs.push({ id: "Short", props: { ...baseProps, shortId: sh.id, platform }, out: `${sh.id}-${platform}-9x16.mp4` });
    }
  }
  for (const job of jobs) {
    const composition = await selectComposition({ serveUrl, id: job.id, inputProps: job.props });
    const t0 = Date.now();
    log(`render ${job.out}: ${composition.durationInFrames} frames @ ${composition.width}x${composition.height}`);
    let last = -1;
    await renderMedia({
      composition, serveUrl, codec: "h264", inputProps: job.props, licenseKey,
      outputLocation: path.join(WORK, "out", job.out),
      concurrency: 4, crf: 20, audioBitrate: "192k",
      onProgress: ({ progress }) => {
        const pct = Math.floor(progress * 20) * 5;
        if (pct !== last) { last = pct; process.stdout.write(`  ${pct}%`); }
      },
    });
    process.stdout.write("\n");
    log(`render ${job.out}: done in ${((Date.now() - t0) / 60000).toFixed(1)} min`);
  }
  });
}

// ── Stills: one frame from the middle of chosen scenes, to check layouts cheaply ──
async function stills() {
  const { renderStill, selectComposition } = await import("@remotion/renderer");
  const timeline = readJson(path.join(WORK, "timeline.json"));
  const props = {
    manifest, timeline,
    broll: readJson(path.join(WORK, "broll", "chosen.json"), {}),
    avatarClips: readJson(path.join(WORK, "avatar", "clips.json"), {}),
    brand: brandProps,
  };
  copyBrandFiles();
  await withBundle(async (serveUrl) => {
  mkdirSync(path.join(WORK, "stills"), { recursive: true });
  const ids = (flag("scenes", "") || manifest.scenes.map((s) => s.id).join(",")).split(",");
  const master = await selectComposition({ serveUrl, id: "Master", inputProps: props });
  for (const id of ids) {
    const sc = manifest.scenes.find((s) => s.id === id);
    const seg = timeline.segments.find((s) => s.id === sc.segmentId);
    const ms = seg.startMs + seg.durationMs * (sc.from + (sc.to - sc.from) * 0.7);
    const frame = Math.round((ms / 1000) * 30);
    await renderStill({ composition: master, serveUrl, inputProps: props, frame, output: path.join(WORK, "stills", `${id}.jpeg`), imageFormat: "jpeg", jpegQuality: 70, licenseKey: key("remotion/REMOTION_LICENSE_KEY.txt") });
    log(`still ${id} @ frame ${frame}`);
  }
  const pick = flag("shorts", "");
  for (const sh of manifest.shorts.filter((x) => !pick || pick.split(",").includes(x.id)))
  for (const platform of flag("platforms", "tiktok").split(",")) {
    const comp = await selectComposition({ serveUrl, id: "Short", inputProps: { ...props, shortId: sh.id, platform } });
    // `--frames 300,420` picks the Short frames to check instead of the default four.
    const frames = flag("frames", "") ? flag("frames").split(",").map(Number) : [45, 150, Math.round(comp.durationInFrames * 0.6), comp.durationInFrames - 20];
    for (const f of frames) {
      await renderStill({ composition: comp, serveUrl, inputProps: { ...props, shortId: sh.id, platform }, frame: f, output: path.join(WORK, "stills", `${sh.id}-${platform}-${f}.jpeg`), imageFormat: "jpeg", jpegQuality: 70, licenseKey: key("remotion/REMOTION_LICENSE_KEY.txt") });
      log(`still ${sh.id} ${platform} @ ${f}`);
    }
  }
  });
}

// ── Thumbnails: one 1280×720 for the master, one 1080×1920 per Short ───────
/**
 * From the manifest's `thumbnails` block:
 *   { face: { scene: "<avatar scene id>", atSec: 7, crop: "w:h:x:y" }, master: ThumbSpec, <shortId>: ThumbSpec }
 * ThumbSpec = { kicker, from?, figure, line, note? } (remotion/Thumbnail.tsx).
 * The face is one frame of an avatar clip already rendered, so it costs nothing.
 * Writes out/thumb-master.png and out/thumb-<shortId>.png.
 */
async function thumbnails() {
  const spec = manifest.thumbnails;
  if (!spec) throw new Error("manifest has no thumbnails block");
  const { renderStill, selectComposition } = await import("@remotion/renderer");
  let face = "";
  if (spec.face) {
    const clip = path.join(WORK, "public", `avatar-${spec.face.scene}.mp4`);
    if (!existsSync(clip)) throw new Error(`run avatar first: ${path.basename(clip)} is missing`);
    face = "thumb-face.png";
    // crop "w:h:x:y" in the 1920×1080 clip: head and shoulders, so the face reads at feed size.
    const cropSpec = spec.face.crop ?? presenterLook().faceCrop;
    const crop = cropSpec ? ["-vf", `crop=${cropSpec}`] : [];
    ff("ffmpeg", ["-v", "error", "-y", "-ss", String(spec.face.atSec ?? 1), "-i", clip, "-frames:v", "1", ...crop, path.join(WORK, "public", face)]);
  }
  copyBrandFiles();
  await withBundle(async (serveUrl) => {
  const jobs = [["master", "Thumbnail"], ...manifest.shorts.map((s) => [s.id, "ThumbnailShort"])].filter(([k]) => spec[k]);
  for (const [k, id] of jobs) {
    const inputProps = { brand: brandProps, thumb: spec[k], face };
    const composition = await selectComposition({ serveUrl, id, inputProps });
    const output = path.join(WORK, "out", `thumb-${k}.png`);
    await renderStill({ composition, serveUrl, inputProps, frame: 0, output, imageFormat: "png", licenseKey: key("remotion/REMOTION_LICENSE_KEY.txt") });
    log(`thumbnail ${path.basename(output)} ${composition.width}x${composition.height}`);
  }
  });
}

const stages = { narration, avatar, broll, images, render, stills, thumbnails };
sweepStaleBundles();
const order = STAGE === "all" ? ["narration", "avatar", "broll", "images", "render"] : [STAGE];
for (const s of order) {
  log(`── ${s}`);
  await stages[s]();
}
log("done");
