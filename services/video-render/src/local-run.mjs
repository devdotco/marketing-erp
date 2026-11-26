/**
 * Local end-to-end run of one manifest: narration → avatar → B-roll → render.
 *
 *   node src/local-run.mjs fixtures/erpio-intro.json [--stage narration|avatar|broll|render|all]
 *                          [--only master|shorts] [--platforms tiktok,instagram,facebook]
 *
 * Every billable stage writes its result into .work/<name>/ and is skipped on a
 * re-run when its inputs have not changed, so a visual fix costs a render, not
 * another voice or avatar. Keys come from files outside the repo:
 *   ~/tools/heygen/HEYGEN_API_KEY.txt, ~/tools/pexels/PEXELS_API_KEY.txt,
 *   ~/tools/remotion/REMOTION_LICENSE_KEY.txt
 * Nothing here publishes anything.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

// ── Config for this run ────────────────────────────────────────────────────
// Nate's identities in HeyGen. The account's own labels are wrong (see memory):
// group "Ryan Nead" is Nate, the voice "Nate Nead" is not. Go by id only.
const BRAND = {
  name: "ERP.io",
  heygenAvatarGroupId: "636fc8b4d9e5425f833dfa25f2d6023e",
  heygenLookId: "17bdbe4034844962ae2ccb8390a5f68f",
  heygenEngine: "avatar_v",
  voiceId: "73e24b1a22784b2396d0d218f8ad2756",
  voiceSeed: 7,
  /** Display text → what the voice should say. Captions map back. */
  speak: [[/ERP\.io/g, "ERP dot I O"]],
  assets: { "erp-boardroom-hero": path.join(homedir(), "Projects/erp-io/public/video/erp-boardroom-hero.v2.mp4") },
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
const WORK = path.join(ROOT, ".work", NAME);
for (const d of ["", "narration", "avatar", "broll", "out", "public"]) mkdirSync(path.join(WORK, d), { recursive: true });

const COMPOSITOR = path.join(ROOT, "node_modules/@remotion/compositor-darwin-x64");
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

const spoken = (text) => BRAND.speak.reduce((t, [re, s]) => t.replace(re, s), text);
/** The narration cache file for a segment. Shared so every stage finds the same audio. */
const segmentWav = (seg) =>
  path.join(WORK, "narration", `${seg.id}-${sha({ text: spoken(seg.text), voice: BRAND.voiceId, seed: BRAND.voiceSeed, model: "heygen-voice-1" })}.wav`);

/** Turn the voice's words back into display words: "ERP dot I O's" → "ERP.io's". */
function displayWords(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^ERP$/i.test(w.text) && /^dot$/i.test(words[i + 1]?.text ?? "") && /^I$/i.test(words[i + 2]?.text ?? "") && /^O/i.test(words[i + 3]?.text ?? "")) {
      const tail = words[i + 3].text.slice(1);
      out.push({ text: `ERP.io${tail}`, start: w.start, end: words[i + 3].end });
      i += 3;
      continue;
    }
    out.push(w);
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
    for (const w of displayWords((s.meta.words ?? []).map((x) => ({ text: x.text, start: x.start_time, end: x.end_time })))) {
      timeline.words.push({ segmentId: s.id, text: w.text, startMs: Math.round(at + w.start * 1000), endMs: Math.round(at + w.end * 1000) });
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
  for (const scene of manifest.scenes.filter((s) => s.visual.type === "avatar")) {
    const seg = manifest.segments.find((s) => s.id === scene.segmentId);
    const w = readWav(readFileSync(segmentWav(seg)));
    const samples = w.pcm.length / 2;
    const a = Math.round(samples * scene.from) * 2;
    const b = Math.round(samples * scene.to) * 2;
    const audio = wav({ rate: w.rate, pcm: w.pcm.subarray(a, b) });
    const cacheKey = sha({ wav: sha(audio.toString("base64")), look: BRAND.heygenLookId, engine: BRAND.heygenEngine });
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
    // The person, not just the look: refuse a look outside Nate's group.
    const looks = await heygen("GET", `/v3/avatars/looks?group_id=${BRAND.heygenAvatarGroupId}`);
    const look = (Array.isArray(looks) ? looks : looks.data ?? []).find((l) => l.id === BRAND.heygenLookId);
    if (!look) throw new Error(`look ${BRAND.heygenLookId} is not in avatar group ${BRAND.heygenAvatarGroupId}; refusing`);
    if (!look.supported_api_engines?.includes(BRAND.heygenEngine)) throw new Error(`look does not support ${BRAND.heygenEngine}; refusing rather than substituting`);

    log(`avatar ${scene.id}: uploading ${((b - a) / 2 / w.rate).toFixed(1)} s of ${seg.id}`);
    const form = new FormData();
    form.append("file", new Blob([audio], { type: "audio/wav" }), `${scene.id}.wav`);
    const asset = await heygen("POST", "/v3/assets", form, { "Idempotency-Key": `asset-${cacheKey}` });
    const created = await heygen(
      "POST",
      "/v3/videos",
      { type: "avatar", avatar_id: BRAND.heygenLookId, engine: { type: BRAND.heygenEngine }, audio_asset_id: asset.asset_id, resolution: "1080p", aspect_ratio: "16:9", title: `${NAME} ${scene.id}` },
      { "Idempotency-Key": `video-${cacheKey}` },
    );
    log(`avatar ${scene.id}: rendering ${created.video_id}`);
    let v;
    for (;;) {
      await sleep(15000);
      v = await heygen("GET", `/v3/videos/${created.video_id}`);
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
      chosen[scene.id] = { file, durationSec, license: "Brand-owned (erp.io)", attribution: "" };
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

// ── Stage 4: render ────────────────────────────────────────────────────────
async function render() {
  const { bundle } = await import("@remotion/bundler");
  const { renderMedia, selectComposition } = await import("@remotion/renderer");
  const timeline = readJson(path.join(WORK, "timeline.json"));
  const broll = readJson(path.join(WORK, "broll", "chosen.json"), {});
  const avatarClips = readJson(path.join(WORK, "avatar", "clips.json"), {});
  const licenseKey = key("remotion/REMOTION_LICENSE_KEY.txt");

  log("bundling compositions");
  const serveUrl = await bundle({ entryPoint: path.join(ROOT, "remotion/index.ts"), publicDir: path.join(WORK, "public") });
  const baseProps = { manifest, timeline, broll, avatarClips, brand: { name: BRAND.name } };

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
}

// ── Stills: one frame from the middle of chosen scenes, to check layouts cheaply ──
async function stills() {
  const { bundle } = await import("@remotion/bundler");
  const { renderStill, selectComposition } = await import("@remotion/renderer");
  const timeline = readJson(path.join(WORK, "timeline.json"));
  const props = {
    manifest, timeline,
    broll: readJson(path.join(WORK, "broll", "chosen.json"), {}),
    avatarClips: readJson(path.join(WORK, "avatar", "clips.json"), {}),
    brand: { name: BRAND.name },
  };
  const serveUrl = await bundle({ entryPoint: path.join(ROOT, "remotion/index.ts"), publicDir: path.join(WORK, "public") });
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
  const sh = manifest.shorts.find((s) => s.id === flag("shorts", "")) ?? manifest.shorts[0];
  for (const platform of ["tiktok"]) {
    const comp = await selectComposition({ serveUrl, id: "Short", inputProps: { ...props, shortId: sh.id, platform } });
    for (const f of [45, 150, Math.round(comp.durationInFrames * 0.6), comp.durationInFrames - 20]) {
      await renderStill({ composition: comp, serveUrl, inputProps: { ...props, shortId: sh.id, platform }, frame: f, output: path.join(WORK, "stills", `${sh.id}-${platform}-${f}.jpeg`), imageFormat: "jpeg", jpegQuality: 70, licenseKey: key("remotion/REMOTION_LICENSE_KEY.txt") });
      log(`still ${sh.id} ${platform} @ ${f}`);
    }
  }
}

const stages = { narration, avatar, broll, render, stills };
const order = STAGE === "all" ? ["narration", "avatar", "broll", "render"] : [STAGE];
for (const s of order) {
  log(`── ${s}`);
  await stages[s]();
}
log("done");
