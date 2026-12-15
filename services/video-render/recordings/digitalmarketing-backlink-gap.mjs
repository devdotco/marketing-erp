// Screen recordings for fixtures/digitalmarketing-backlink-gap.json: the public Backlink Gap demo driven with
// Playwright (~/node_modules/playwright, an existing chromium headless shell), one clip per broll "asset:" scene.
// Output goes to .work/digitalmarketing-backlink-gap/rec/, which the manifest's brand.assets point at.

// Screen recordings of the public Backlink Gap demo, timed to the narration.
//   node record.mjs <name> <sceneSeconds> <outDir>
// The clip starts with 1 s of pre-roll (the B-roll player skips up to 1 s) and ends with a 0.8 s hold.
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
const require = createRequire("/Users/natemacmini/node_modules/");
const { chromium } = require("playwright");

const [name, durArg, outDir] = process.argv.slice(2);
const D = Number(durArg);
const PRE = 1, POST = 0.8;
const URL_GUIDE = "https://account.digital.marketing/p/guides/backlink-gap";
const W = 1200, H = 675, DPR = 1.6;
const FF = "/Users/natemacmini/marketing-erp/services/video-render/node_modules/@remotion/compositor-darwin-arm64";

const b = await chromium.launch({ executablePath: "/Users/natemacmini/Library/Caches/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell" });
const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: DPR });
const p = await ctx.newPage();
await p.goto(name === "rec-signin" ? "https://account.digital.marketing/" : URL_GUIDE, { waitUntil: "networkidle" });
await p.waitForTimeout(800);

// ── page helpers ──
await p.addStyleTag({ content: `
  #__cur{position:fixed;left:0;top:0;width:26px;height:26px;z-index:2147483647;pointer-events:none;transition:transform .05s linear;filter:drop-shadow(0 2px 3px rgba(0,0,0,.35))}
  #__cur.down .ring{opacity:1;transform:scale(1)}
  #__cur .ring{position:absolute;left:-14px;top:-14px;width:28px;height:28px;border-radius:50%;background:rgba(31,75,255,.25);opacity:0;transform:scale(.4);transition:all .15s}
  .__hl{position:absolute;border:3px solid #1F4BFF;border-radius:10px;box-shadow:0 0 0 6px rgba(31,75,255,.15);pointer-events:none;z-index:2147483646;opacity:0;transition:opacity .25s}
  #__band{position:fixed;left:0;right:0;top:0;height:100px;z-index:2147483645;background:linear-gradient(180deg,#F4F4F2 82%,rgba(244,244,242,0));display:flex;align-items:flex-end;justify-content:center;padding-bottom:22px;box-sizing:border-box}
  #__badge{background:#0C0C0B;color:#fff;font:600 15px/1 "Mona Sans",Inter,system-ui,sans-serif;padding:10px 16px;border-radius:999px;box-shadow:0 6px 20px rgba(0,0,0,.18)}
  #__badge b{color:#8EA6FF;font-weight:700}
  html{scroll-behavior:auto !important} body{padding-bottom:520px !important}
`});
await p.evaluate(() => {
  const c = document.createElement("div");
  c.id = "__cur";
  c.innerHTML = '<div class="ring"></div><svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2l15 11-6.5 1.2L16 21l-2.8 1.3-3.4-6.6L4 20z" fill="#fff" stroke="#0C0C0B" stroke-width="1.5" stroke-linejoin="round"/></svg>';
  document.body.appendChild(c);
  window.__setCur = (x, y) => { c.style.transform = `translate(${x - 3}px, ${y - 2}px)`; };
  addEventListener("mousemove", (e) => window.__setCur(e.clientX, e.clientY), true);
  addEventListener("mousedown", () => c.classList.add("down"), true);
  addEventListener("mouseup", () => setTimeout(() => c.classList.remove("down"), 180), true);
});
let mx = W - 140, my = H - 160;
await p.mouse.move(mx, my);
const badge = () => p.evaluate(() => { const band = document.createElement("div"); band.id = "__band"; const d = document.createElement("div"); d.id = "__badge"; d.innerHTML = "Backlink Gap demo · Example data: <b>made-up sites, not real</b>"; band.appendChild(d); document.body.appendChild(band); });

const sel = {
  kw: 'input[placeholder="e.g. commercial roof repair"]',
  country: "main select",
  find: 'main a:has-text("Find top 5 pages")',
  url: (r) => `input[aria-label="${r} URL"]`,
  dr: (r) => `input[aria-label="${r} DR"]`,
  cnt: (r, k) => `input[aria-label="${r} links DR ${k}"]`,
};
const ROWS = ["Competitor 1", "Competitor 2", "Competitor 3", "Competitor 4", "Competitor 5", "Your page"];
const BR = ["10–19", "20–29", "30–39", "40–49", "50–59", "60–100"];
const section = (i) => p.locator("main section").nth(i);
const docTop = (loc) => loc.evaluate((e) => e.getBoundingClientRect().top + scrollY);
const jumpTo = (y) => p.evaluate((y) => scrollTo(0, y), y);
const scrollTo = (y, ms) => p.evaluate(([y, ms]) => new Promise((res) => {
  const y0 = scrollY, t0 = performance.now();
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const step = (now) => { const k = Math.min(1, (now - t0) / ms); window.scrollTo(0, y0 + (y - y0) * ease(k)); k < 1 ? requestAnimationFrame(step) : res(); };
  requestAnimationFrame(step);
}), [y, ms]);
async function moveTo(x, y, ms = 500) {
  const n = Math.max(2, Math.round(ms / 16));
  const x0 = mx, y0 = my;
  for (let i = 1; i <= n; i++) {
    const t = i / n, k = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    await p.mouse.move(x0 + (x - x0) * k, y0 + (y - y0) * k);
    await p.waitForTimeout(ms / n);
  }
  mx = x; my = y;
}
const centre = async (loc, dx = 0) => { const bb = await loc.boundingBox(); return [bb.x + bb.width / 2 + dx, bb.y + bb.height / 2]; };
async function clickOn(loc, ms = 400) {
  const [x, y] = await centre(loc);
  await moveTo(x, y, ms);
  await p.mouse.down(); await p.mouse.up();
}
async function typeInto(loc, text, delay = 60, ms = 350) {
  await clickOn(loc, ms);
  await loc.evaluate((e) => e.select?.());
  await p.keyboard.press("Backspace");
  await p.keyboard.type(String(text), { delay });
}
async function pasteInto(loc, text, ms = 350) {
  await clickOn(loc, ms);
  await loc.fill("");
  await p.waitForTimeout(120);
  await loc.fill(String(text));
}
/** A highlight box around elements (union of their boxes), in document coordinates. */
let hlSeq = 0;
async function hl(locs, pad = 6) {
  const boxes = [];
  for (const l of [].concat(locs)) boxes.push(...(await l.evaluateAll((es) => es.map((e) => { const r = e.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, r: r.right + scrollX, b: r.bottom + scrollY }; }))));
  const u = boxes.reduce((a, c) => ({ x: Math.min(a.x, c.x), y: Math.min(a.y, c.y), r: Math.max(a.r, c.r), b: Math.max(a.b, c.b) }));
  const id = `__hl${++hlSeq}`;
  await p.evaluate(([u, pad, id]) => {
    const d = document.createElement("div"); d.className = "__hl"; d.id = id;
    Object.assign(d.style, { left: `${u.x - pad}px`, top: `${u.y - pad}px`, width: `${u.r - u.x + 2 * pad}px`, height: `${u.b - u.y + 2 * pad}px` });
    document.body.appendChild(d); requestAnimationFrame(() => (d.style.opacity = "1"));
  }, [u, pad, id]);
  return () => p.evaluate((id) => { const d = document.getElementById(id); if (d) { d.style.opacity = "0"; setTimeout(() => d.remove(), 300); } }, id);
}
const tdCol = (secIdx, col) => section(secIdx).locator(`tbody tr td:nth-child(${col})`);
const rowOf = (secIdx, text) => section(secIdx).locator("tbody tr", { hasText: text }).first();

// ── recording ──
const cdp = await ctx.newCDPSession(p);
const frames = [];
cdp.on("Page.screencastFrame", async (f) => {
  frames.push({ data: f.data, t: f.metadata.timestamp });
  cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
});
let T0;
const at = async (t) => { const wait = T0 + (PRE + t) * 1000 - Date.now(); if (wait > 0) await p.waitForTimeout(wait); };

// Each scenario: setup() runs before recording, run() is timed with at(t) in narration seconds.
const scenarios = {
  "rec-demo": {
    async setup() { await badge(); await jumpTo((await docTop(p.locator("#try-it"))) - 120); },
    async run() {
      await at(1.5); await moveTo(560, 300, 900);
      await at(4.4); const off1 = await hl(p.locator(sel.kw), 4);
      await at(6.3); await off1(); const off2 = await hl(p.locator("main p strong", { hasText: "made-up example numbers" }), 4);
      await at(9.0); await off2();
      await scrollTo((await docTop(section(3))) - 110, 1400);
      await at(10.2); const off3 = await hl(tdCol(3, 4), 4);
      await at(11.3); await off3();
      await scrollTo((await docTop(p.locator("main button", { hasText: "Clear numbers" }))) - 200, 1000);
      await at(12.3); await clickOn(p.locator("main button", { hasText: "Clear numbers" }), 600);
      await at(14.2); await moveTo(900, 420, 900);
    },
  },
  "rec-keyword": {
    async setup() { await badge(); await p.locator("main button", { hasText: "Clear numbers" }).click(); await jumpTo((await docTop(section(0))) - 140); },
    async run() {
      await at(0.6); await moveTo(500, 300, 900);
      await at(3.2); await typeInto(p.locator(sel.kw), "commercial roof repair", 85, 500);
      await at(7.0); const off = await hl(p.locator(sel.country), 4);
      await at(8.4); await off();
    },
  },
  "rec-urls": {
    async setup() {
      await badge();
      await p.locator("main button", { hasText: "Clear numbers" }).click();
      await p.locator(sel.kw).fill("commercial roof repair");
      await jumpTo((await docTop(section(0))) - 104);
    },
    async run() {
      await at(1.2); await moveTo(600, 420, 800);
      await at(5.1); const off = await hl(p.locator(sel.find), 4);
      const [fx, fy] = await centre(p.locator(sel.find)); await moveTo(fx, fy, 700);
      await at(8.5); await off();
      const urls = ["competitor-one.example/roof-repair", "competitor-two.example/commercial-roofing", "competitor-three.example/services/roof-repair", "competitor-four.example/roof-repair-near-me", "competitor-five.example/commercial-roof-repair"];
      for (let i = 0; i < 5; i++) { await at(8.7 + i * 0.6); await pasteInto(p.locator(sel.url(ROWS[i])), urls[i], 260); }
      await at(11.8); await pasteInto(p.locator(sel.url("Your page")), "your-site.example/commercial-roof-repair", 300);
    },
  },
  "rec-dr": {
    async setup() {
      await badge();
      for (const r of ROWS) await p.locator(sel.dr(r)).fill("");
      await jumpTo((await docTop(section(1))) - 120);
    },
    async run() {
      const row1 = rowOf(1, "Competitor 1");
      const icon = row1.locator("td").last();
      await at(0.0); const off = await hl(icon, 4); const [ix, iy] = await centre(icon); await moveTo(ix, iy, 600);
      await at(2.6); await off();
      const drs = [48, 41, 55, 37, 44, 33];
      for (let i = 0; i < 6; i++) { await at(4.0 + i * 0.6); await typeInto(p.locator(sel.dr(ROWS[i])), drs[i], 55, 260); }
      await at(10.0); let o = await hl(p.locator(sel.dr("Competitor 4")), 3);
      await at(11.0); await o(); o = await hl(p.locator(sel.dr("Competitor 3")), 3);
      await at(12.1); await o(); o = await hl(p.locator(sel.dr("Your page")), 3);
    },
  },
  "rec-counts": {
    async setup() {
      await badge();
      for (const r of ROWS) for (const k of BR) await p.locator(sel.cnt(r, k)).fill("");
      await jumpTo((await docTop(section(2))) - 110);
    },
    async run() {
      const cell = p.locator(sel.cnt("Competitor 1", "10–19"));
      const icon = cell.locator("xpath=following::a[1]");
      await at(0.4); const off = await hl(icon, 4); const [ix, iy] = await centre(icon); await moveTo(ix, iy, 700);
      await at(3.8); await off();
      await at(4.3); const off2 = await hl(section(2).locator("p").first(), 4);
      await at(7.2); await off2();
      const vals = [[14, 11, 7, 4, 2, 1], [9, 8, 6, 3, 1, 0], [17, 12, 9, 5, 3, 2], [6, 5, 3, 2, 0, 0], [11, 9, 5, 3, 2, 1], [5, 3, 2, 1, 0, 0]];
      let t = 7.5;
      for (let r = 0; r < 6; r++) for (let k = 0; k < 6; k++) {
        if (vals[r][k] === 0) continue; // a bracket with no links stays blank: the average ignores blanks and zeros
        await at(t); await typeInto(p.locator(sel.cnt(ROWS[r], BR[k])), vals[r][k], 45, 170);
        t += 0.46;
      }
      await at(Math.max(t, 20.0)); const off3 = await hl(rowOf(2, "Competitor 2").locator("td").last(), 3);
      await at(23.0); await off3();
    },
  },
  "rec-results": {
    async setup() { await badge(); await jumpTo((await docTop(section(3))) - 110); },
    async run() {
      await at(0.0); const off = await hl(tdCol(3, 4), 4);
      await at(3.2); const off2 = await hl(tdCol(3, 2), 4);
      await at(5.4); await off(); await off2();
      const off3 = await hl(tdCol(3, 5), 4);
    },
  },
  "rec-edit": {
    async setup() { await badge(); await jumpTo((await docTop(rowOf(2, "Your page"))) - 104); },
    async run() {
      const c = p.locator(sel.cnt("Your page", "10–19"));
      await at(0.0); const [x, y] = await centre(c); await moveTo(x, y, 700);
      await at(1.3); await typeInto(c, 12, 90, 200);
      const off = await hl(rowOf(3, "DR 10–19 links"), 3);
    },
  },
  "rec-results2": {
    async setup() { await badge(); await jumpTo((await docTop(section(3))) - 110); },
    async run() {
      await at(1.8); let o = await hl(rowOf(3, "DR 20–29 links"), 3);
      await at(8.0); await o(); o = await hl(rowOf(3, "DR 30–39 links"), 3);
      await at(12.6); await o(); o = await hl(rowOf(3, "DR 60–100 links"), 3);
      await at(18.4); await o(); o = await hl(rowOf(3, "Domain Rating"), 3);
    },
  },
  "rec-slider": {
    async setup() { await badge(); await jumpTo((await docTop(section(4))) - 230); },
    async run() {
      const slider = p.locator("main input[type=range]");
      await at(0.5); let o = await hl(slider.locator("xpath=.."), 6);
      const bb = await slider.boundingBox();
      await moveTo(bb.x + bb.width - 8, bb.y + bb.height / 2, 700);
      await at(2.9); await o(); o = await hl(section(4).locator("ol"), 6);
      await at(6.2); await o(); o = await hl(section(4).locator("ol > li").first(), 4);
      await at(16.6); await o();
      await p.mouse.down();
      const x0 = bb.x + bb.width - 8, x1 = bb.x + 8;
      for (let i = 1; i <= 40; i++) { const x = x0 + ((x1 - x0) * i) / 40; await p.mouse.move(x, bb.y + bb.height / 2); mx = x; await p.waitForTimeout(35); }
      await p.mouse.up();
      await at(19.4); o = await hl(section(4).locator("ol"), 6);
    },
  },
  "rec-checklist": {
    async setup() { await badge(); await jumpTo((await docTop(section(5))) - 130); },
    async run() {
      const boxes = section(5).locator("input[type=checkbox]");
      await at(0.6); await moveTo(420, 380, 800);
      const ts = [2.6, 4.0, 5.4, 6.8, 8.4];
      for (let i = 0; i < 5; i++) { await at(ts[i]); await clickOn(boxes.nth(i), 380); }
    },
  },
  "rec-signin": {
    async setup() {},
    async run() {
      await at(1.0); await moveTo(600, 300, 900);
      await at(4.5); await moveTo(600, 354, 600);
    },
  },
};

const sc = scenarios[name];
if (!sc) throw new Error(`no scenario ${name}`);
await sc.setup();
await p.evaluate(() => document.activeElement?.blur?.());
await p.waitForTimeout(400);
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: W * DPR, maxHeight: H * DPR, everyNthFrame: 1 });
T0 = Date.now();
await sc.run();
await at(D + POST);
await cdp.send("Page.stopScreencast");
await b.close();

// ── frames → constant-rate mp4 ──
const dir = path.join(outDir, `${name}-frames`);
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const total = PRE + D + POST;
const t0 = frames[0].t;
let list = "";
frames.forEach((f, i) => {
  const file = path.join(dir, `${String(i).padStart(5, "0")}.jpg`);
  writeFileSync(file, Buffer.from(f.data, "base64"));
  const end = i + 1 < frames.length ? frames[i + 1].t - t0 : total;
  const dur = Math.max(0.001, end - (f.t - t0));
  list += `file '${file}'\nduration ${dur.toFixed(4)}\n`;
  if (i + 1 === frames.length) list += `file '${file}'\n`;
});
writeFileSync(path.join(dir, "list.txt"), list);
const out = path.join(outDir, `${name}.mp4`);
execFileSync(path.join(FF, "ffmpeg"), ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", path.join(dir, "list.txt"), "-vf", "scale=1920:1080:flags=lanczos,format=yuv420p", "-fps_mode", "cfr", "-r", "30", "-t", total.toFixed(2), "-c:v", "libx264", "-crf", "16", "-preset", "medium", "-movflags", "+faststart", out], { cwd: FF });
rmSync(dir, { recursive: true, force: true });
console.log(`${name}: ${frames.length} frames → ${out} (${total.toFixed(1)} s)`);
