import React from "react";
import { AbsoluteFill, Easing, Img, interpolate, OffthreadVideo, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { FPS, r, theme } from "../theme";
import type { BrollClip, Placed, Props } from "../types";

const ease = Easing.bezier(0.22, 1, 0.36, 1);

/** 0→1 for the i-th of n items, revealed across the first `share` of the scene. */
function useStagger(i: number, n: number, frames: number, share = 0.55) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const start = Math.round(((frames * share) / Math.max(1, n)) * i) + 6;
  return spring({ frame: frame - start, fps, config: { damping: 18, stiffness: 120 } });
}

/** Light paper backdrop with a faint grid, for every graphic scene. */
export const Paper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <AbsoluteFill
    style={{
      backgroundColor: theme.surface,
      backgroundImage: `linear-gradient(${theme.line}55 1px, transparent 1px), linear-gradient(90deg, ${theme.line}55 1px, transparent 1px)`,
      backgroundSize: "48px 48px",
      fontFamily: theme.font,
      color: theme.ink,
    }}
  >
    {children}
  </AbsoluteFill>
);

const Title: React.FC<{ text: string; vertical: boolean }> = ({ text, vertical }) => {
  const frame = useCurrentFrame();
  const o = interpolate(frame, [0, 12], [0, 1], { extrapolateRight: "clamp", easing: ease });
  return text ? (
    <div
      style={{
        fontSize: vertical ? 64 : 56,
        fontWeight: 750,
        letterSpacing: "-0.02em",
        lineHeight: 1.1,
        opacity: o,
        transform: `translateY(${(1 - o) * 16}px)`,
        textAlign: vertical ? "center" : "left",
        maxWidth: vertical ? 900 : 1500,
      }}
    >
      {text}
    </div>
  ) : null;
};

const Source: React.FC<{ text: string }> = ({ text }) =>
  text ? <div style={{ fontSize: 24, color: theme.grey2, marginTop: 24, letterSpacing: "0.01em" }}>{text}</div> : null;

// ── B-roll ─────────────────────────────────────────────────────────────────
export const Broll: React.FC<{ clip: BrollClip; placed: Placed }> = ({ clip, placed }) => {
  const frame = useCurrentFrame();
  const sceneSec = placed.frames / FPS;
  // Skip the clip's first second (stock clips often open on a slate or a cut),
  // when there is room to.
  const lead = Math.max(0, Math.min(1, clip.durationSec - sceneSec - 0.3));
  const p = frame / Math.max(1, placed.frames);
  const scale = interpolate(p, [0, 1], [1.04, 1.13]);
  const dx = interpolate(p, [0, 1], [-14, 14]);
  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      <OffthreadVideo
        src={staticFile(clip.file)}
        muted
        startFrom={Math.round(lead * FPS)}
        style={{ width: "100%", height: "100%", objectFit: "cover", transform: `scale(${scale}) translateX(${dx}px)` }}
      />
      <AbsoluteFill style={{ background: "linear-gradient(180deg, rgba(0,0,0,0.25) 0%, rgba(0,0,0,0) 30%, rgba(0,0,0,0) 55%, rgba(0,0,0,0.55) 100%)" }} />
    </AbsoluteFill>
  );
};

// ── Avatar ─────────────────────────────────────────────────────────────────
export const Avatar: React.FC<{ file: string; placed: Placed; label: string; vertical: boolean }> = ({ file, placed, label, vertical }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  // Each clip is rendered from exactly its scene's audio, so it starts at 0.
  const offsetSec = 0;
  // Vertical: the lower third waits for a short's hook banner to clear the same band.
  const delay = vertical ? 4 * fps : 0;
  const lt = spring({ frame: frame - 15 - delay, fps, config: { damping: 20 } });
  const ltOut = interpolate(frame - delay, [5.5 * fps, 6.2 * fps], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const [name, org] = label.split("·").map((s) => s.trim());
  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      <OffthreadVideo src={staticFile(file)} muted startFrom={Math.round(offsetSec * FPS)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      {label ? (
        <div
          style={{
            position: "absolute",
            left: vertical ? 60 : 96,
            bottom: vertical ? 760 : 200,
            opacity: lt * ltOut,
            transform: `translateX(${(1 - lt) * -40}px)`,
            fontFamily: theme.font,
            display: "flex",
            alignItems: "stretch",
          }}
        >
          <div style={{ width: 8, backgroundColor: theme.blue, borderRadius: r(4), marginRight: 20 }} />
          <div>
            <div style={{ fontSize: 46, fontWeight: 750, color: "#fff", textShadow: "0 2px 12px rgba(0,0,0,.5)" }}>{name}</div>
            {org ? <div style={{ fontSize: 30, fontWeight: 500, color: "#E6ECFF", textShadow: "0 2px 12px rgba(0,0,0,.5)" }}>{org}</div> : null}
          </div>
        </div>
      ) : null}
    </AbsoluteFill>
  );
};

// ── Diagrams ───────────────────────────────────────────────────────────────
const Node: React.FC<{ text: string; p: number; accent?: boolean; size?: number; wide?: boolean }> = ({ text, p, accent, size = 34, wide }) => (
  <div
    style={{
      opacity: p,
      transform: `translateY(${(1 - p) * 24}px) scale(${0.96 + p * 0.04})`,
      background: accent ? theme.blue : theme.paper,
      color: accent ? "#fff" : theme.ink,
      border: `2px solid ${accent ? theme.blue : theme.blueLine}`,
      borderRadius: r(18),
      padding: "22px 28px",
      fontSize: size,
      fontWeight: 650,
      boxShadow: `0 10px 30px rgba(${theme.blueRgb}, 0.10)`,
      textAlign: "center",
      minWidth: wide ? 420 : 0,
      lineHeight: 1.2,
    }}
  >
    {text}
  </div>
);

const Arrow: React.FC<{ p: number; vertical: boolean }> = ({ p, vertical }) => (
  <div style={{ opacity: p, color: theme.blue, fontSize: 44, fontWeight: 700, margin: vertical ? "4px 0" : "0 10px", transform: vertical ? "rotate(90deg)" : undefined }}>→</div>
);

const Flow: React.FC<{ placed: Placed; vertical: boolean }> = ({ placed, vertical }) => {
  const v = placed.scene.visual;
  const n = v.nodes.length;
  const p = v.nodes.map((_, i) => useStagger(i, n + v.edges.length, placed.frames));
  const branch = v.edges[0];
  const pb = useStagger(n, n + 1, placed.frames);
  const twoRows = !vertical && n > 4;
  const size = vertical ? 40 : n > 4 ? 30 : 36;
  const row = (items: string[], offset: number) => (
    <div style={{ display: "flex", flexDirection: vertical ? "column" : "row", alignItems: "center", justifyContent: "center" }}>
      {items.map((t, k) => (
        <React.Fragment key={t}>
          {k > 0 || offset > 0 ? <Arrow p={p[offset + k]} vertical={vertical} /> : null}
          <Node text={t} p={p[offset + k]} accent={offset + k === n - 1} size={size} wide={vertical} />
        </React.Fragment>
      ))}
    </div>
  );
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: twoRows ? 36 : 0, alignItems: "center" }}>
      {twoRows ? (
        <>
          {row(v.nodes.slice(0, Math.ceil(n / 2)), 0)}
          {row(v.nodes.slice(Math.ceil(n / 2)), Math.ceil(n / 2))}
        </>
      ) : (
        row(v.nodes, 0)
      )}
      {branch ? (
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", marginTop: 26, opacity: pb }}>
          <div style={{ fontSize: 26, color: theme.grey2, fontWeight: 600 }}>{branch.from} ↓ {branch.label}</div>
          <div style={{ marginTop: 14 }}>
            <Node text={branch.to} p={pb} size={size} />
          </div>
        </div>
      ) : null}
    </div>
  );
};

const Architecture: React.FC<{ placed: Placed; vertical: boolean }> = ({ placed, vertical }) => {
  const v = placed.scene.visual;
  const [hub, ...spokes] = v.nodes;
  const ph = useStagger(0, spokes.length + 1, placed.frames);
  const ps = spokes.map((_, i) => useStagger(i + 1, spokes.length + 1, placed.frames));
  const W = vertical ? 960 : 1500;
  const H = vertical ? 1000 : 640;
  const rx = vertical ? 330 : 600;
  const ry = vertical ? 400 : 240;
  return (
    <div style={{ position: "relative", width: W, height: H }}>
      <svg width={W} height={H} style={{ position: "absolute", inset: 0 }}>
        {spokes.map((_, i) => {
          const a = (i / spokes.length) * Math.PI * 2 - Math.PI / 2;
          const x = W / 2 + Math.cos(a) * rx;
          const y = H / 2 + Math.sin(a) * ry;
          return <line key={i} x1={W / 2} y1={H / 2} x2={W / 2 + (x - W / 2) * ps[i]} y2={H / 2 + (y - H / 2) * ps[i]} stroke={theme.blueLine} strokeWidth={4} strokeDasharray="10 10" />;
        })}
      </svg>
      <div style={{ position: "absolute", left: W / 2, top: H / 2, transform: "translate(-50%,-50%)" }}>
        <Node text={hub} p={ph} accent size={vertical ? 40 : 38} />
      </div>
      {spokes.map((t, i) => {
        const a = (i / spokes.length) * Math.PI * 2 - Math.PI / 2;
        return (
          <div key={t} style={{ position: "absolute", left: W / 2 + Math.cos(a) * rx, top: H / 2 + Math.sin(a) * ry, transform: "translate(-50%,-50%)" }}>
            <Node text={t} p={ps[i]} size={vertical ? 34 : 30} />
          </div>
        );
      })}
    </div>
  );
};

const Checklist: React.FC<{ placed: Placed; vertical: boolean }> = ({ placed, vertical }) => {
  const v = placed.scene.visual;
  const n = v.nodes.length;
  const p = v.nodes.map((_, i) => useStagger(i, n, placed.frames, 0.6));
  const cols = vertical ? (n > 6 ? 2 : 1) : n > 8 ? 4 : n > 4 ? 3 : 2;
  const long = v.nodes.some((t) => t.length > 22);
  return (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(${long ? Math.min(cols, vertical ? 1 : 2) : cols}, minmax(0, 1fr))`, gap: 22, width: vertical ? 920 : 1500 }}>
      {v.nodes.map((t, i) => {
        const [lhs, rhs] = t.split("→").map((s) => s.trim());
        return (
          <div key={t} style={{ opacity: p[i], transform: `translateX(${(1 - p[i]) * -30}px)`, display: "flex", alignItems: "center", gap: 18, background: theme.paper, border: `2px solid ${theme.line}`, borderRadius: r(16), padding: "20px 24px" }}>
            <div style={{ flex: "0 0 44px", height: 44, borderRadius: r(22), background: theme.blue, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 26, fontWeight: 800 }}>✓</div>
            <div style={{ fontSize: vertical ? 36 : 32, fontWeight: 600, lineHeight: 1.2 }}>
              {lhs}
              {rhs ? <span style={{ color: theme.blue, fontWeight: 750 }}> → {rhs}</span> : null}
            </div>
          </div>
        );
      })}
    </div>
  );
};

const Timeline: React.FC<{ placed: Placed; vertical: boolean }> = ({ placed, vertical }) => {
  const v = placed.scene.visual;
  const n = v.nodes.length;
  const p = v.nodes.map((_, i) => useStagger(i, n, placed.frames, 0.65));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18, width: vertical ? 920 : 1200 }}>
      {v.nodes.map((t, i) => {
        const [num, ...rest] = t.split("·").map((s) => s.trim());
        return (
          <div key={t} style={{ opacity: p[i], transform: `translateX(${(1 - p[i]) * -40}px)`, display: "flex", alignItems: "center", gap: 24 }}>
            <div style={{ flex: "0 0 auto", width: 84, height: 84, borderRadius: r(20), background: i === n - 1 ? theme.ink : theme.blue, color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 42, fontWeight: 800 }}>{num}</div>
            <div style={{ flex: 1, background: theme.paper, border: `2px solid ${theme.line}`, borderRadius: r(16), padding: "20px 28px", fontSize: vertical ? 38 : 36, fontWeight: 650 }}>{rest.join(" · ")}</div>
          </div>
        );
      })}
    </div>
  );
};

const Comparison: React.FC<{ placed: Placed; vertical: boolean }> = ({ placed, vertical }) => {
  const v = placed.scene.visual;
  const n = v.nodes.length;
  const p = v.nodes.map((_, i) => useStagger(i, n, placed.frames, 0.5));
  const cols = vertical ? (n > 2 ? 2 : 1) : n;
  return (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: 24, width: vertical ? 960 : n > 2 ? 1640 : 1300 }}>
      {v.nodes.map((t, i) => {
        const [head, big, sub] = t.split("—").map((s) => s.trim());
        const accent = n > 2 ? i === 1 : i === n - 1;
        return (
          <div key={t} style={{ opacity: p[i], transform: `translateY(${(1 - p[i]) * 30}px)`, background: accent ? theme.blue : theme.paper, color: accent ? "#fff" : theme.ink, border: `2px solid ${accent ? theme.blue : theme.line}`, borderRadius: r(22), padding: vertical ? "30px 28px" : "36px 32px", boxShadow: "0 14px 40px rgba(8,9,11,0.08)" }}>
            <div style={{ fontSize: vertical ? 32 : 30, fontWeight: 700, opacity: 0.85 }}>{head}</div>
            {big ? <div style={{ fontSize: vertical ? 50 : (n > 2 ? 48 : 56), fontWeight: 800, letterSpacing: "-0.02em", marginTop: 12, fontFamily: big.match(/\d/) ? theme.font : theme.font }}>{big}</div> : null}
            {sub ? <div style={{ fontSize: vertical ? 28 : 26, marginTop: 12, opacity: 0.8, lineHeight: 1.3 }}>{sub}</div> : null}
          </div>
        );
      })}
    </div>
  );
};

// ── Charts ─────────────────────────────────────────────────────────────────
/** A value as the source printed it: same decimals (25.59 stays 25.59), thousands separated. */
const figure = (value: number, target: number) => {
  const decimals = (String(target).split(".")[1] ?? "").length;
  return value.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
};

const Stat: React.FC<{ placed: Placed; vertical: boolean }> = ({ placed, vertical }) => {
  const frame = useCurrentFrame();
  const v = placed.scene.visual;
  const target = v.series[0]?.value ?? 0;
  // The figure arrives whole: a count-up would put numbers on screen the source never printed.
  const k = interpolate(frame, [4, 20], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: ease });
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center" }}>
      <div style={{ fontSize: vertical ? 260 : 280, fontWeight: 850, color: theme.blue, letterSpacing: "-0.03em", lineHeight: 1, opacity: k, transform: `scale(${0.92 + 0.08 * k})` }}>
        {figure(target, target)}
        <span style={{ fontSize: vertical ? 140 : 150 }}>{v.unit}</span>
      </div>
      <div style={{ fontSize: vertical ? 48 : 52, fontWeight: 650, marginTop: 24, maxWidth: vertical ? 900 : 1300, lineHeight: 1.2, opacity: interpolate(frame, [10, 24], [0, 1], { extrapolateRight: "clamp" }) }}>{v.title}</div>
      <Source text={v.attribution} />
    </div>
  );
};

const Bars: React.FC<{ placed: Placed; vertical: boolean }> = ({ placed, vertical }) => {
  const v = placed.scene.visual;
  const max = Math.max(...v.series.map((s) => s.value), 1);
  const p = v.series.map((_, i) => useStagger(i, v.series.length, placed.frames, 0.5));
  const W = vertical ? 600 : 1100;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24, width: vertical ? 940 : 1500 }}>
      <Title text={v.title} vertical={vertical} />
      <div style={{ display: "flex", flexDirection: "column", gap: 22, marginTop: 16 }}>
        {v.series.map((s, i) => (
          <div key={s.label} style={{ display: "flex", alignItems: "center", gap: 24 }}>
            <div style={{ width: vertical ? 250 : 260, fontSize: vertical ? 36 : 34, fontWeight: 650, textAlign: "right" }}>{s.label}</div>
            <div style={{ height: vertical ? 70 : 64, width: (W * s.value * p[i]) / max, background: s.value === max ? theme.ink : theme.blue, borderRadius: r(12) }} />
            <div style={{ fontSize: vertical ? 40 : 40, fontWeight: 800, color: theme.blue, opacity: p[i], fontVariantNumeric: "tabular-nums" }}>{figure(s.value, s.value)}{v.unit}</div>
          </div>
        ))}
      </div>
      <Source text={v.attribution} />
    </div>
  );
};

// ── The source's own graphics ──────────────────────────────────────────────
/**
 * A screenshot of a chart from the source page, captured by the `images` stage
 * at a desktop width (16:9) and a phone width (9:16), shown whole on paper with
 * a slow push-in so it never sits still.
 */
const SourceImage: React.FC<{ placed: Placed; vertical: boolean }> = ({ placed, vertical }) => {
  const frame = useCurrentFrame();
  const o = interpolate(frame, [0, 14], [0, 1], { extrapolateRight: "clamp", easing: ease });
  const zoom = interpolate(frame, [0, placed.frames], [1, 1.045]);
  const v = placed.scene.visual;
  return (
    <AbsoluteFill style={{ padding: vertical ? "210px 50px 560px" : "112px 120px 150px", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 20 }}>
      <Img
        src={staticFile(`img-${placed.scene.id}-${vertical ? "tall" : "wide"}.png`)}
        style={{ maxWidth: "100%", maxHeight: "100%", minHeight: 0, objectFit: "contain", opacity: o, transform: `scale(${zoom})`, borderRadius: r(18), boxShadow: `0 24px 60px rgba(${theme.blueRgb}, 0.12), 0 2px 8px rgba(8,9,11,0.08)` }}
      />
      {v.attribution ? <div style={{ flex: "0 0 auto", fontSize: vertical ? 28 : 24, color: theme.grey2, opacity: o }}>{v.attribution}</div> : null}
    </AbsoluteFill>
  );
};

// ── Text cards ─────────────────────────────────────────────────────────────
const Quote: React.FC<{ placed: Placed; vertical: boolean }> = ({ placed, vertical }) => {
  const frame = useCurrentFrame();
  const o = interpolate(frame, [0, 16], [0, 1], { extrapolateRight: "clamp", easing: ease });
  const v = placed.scene.visual;
  return (
    <div style={{ maxWidth: vertical ? 920 : 1400, opacity: o, transform: `translateY(${(1 - o) * 20}px)` }}>
      <div style={{ fontSize: 140, color: theme.blue, lineHeight: 0.6, fontWeight: 800 }}>“</div>
      <div style={{ fontSize: vertical ? 70 : 76, fontWeight: 750, letterSpacing: "-0.02em", lineHeight: 1.12 }}>{v.text}</div>
      {v.attribution ? <div style={{ fontSize: vertical ? 34 : 34, color: theme.grey1, marginTop: 30 }}>{v.attribution}</div> : null}
    </div>
  );
};

export const LogoTile: React.FC<{ size: number }> = ({ size }) => {
  const m = theme.mark;
  // A mark of several glyphs ("</>") sets smaller than a single letter ("E.").
  const k = m.text.length > 2 ? 0.34 : 0.56;
  return (
    <div style={{ width: size, height: size, borderRadius: size * 0.2 * theme.radius, background: m.bg, color: m.fg, display: "flex", alignItems: "center", justifyContent: "center", fontSize: size * k, fontWeight: 800, fontStyle: m.italic ? "italic" : "normal", letterSpacing: "-0.04em", fontFamily: m.font || theme.font }}>
      {m.image ? <Img src={staticFile(m.image)} style={{ width: size * 0.7, height: "auto" }} /> : m.text}
    </div>
  );
};

/** The brand's name as its site sets it: "DEV" bold, ".co" quieter. */
export const Wordmark: React.FC<{ size: number; color: string; quiet: string; shadow?: string }> = ({ size, color, quiet, shadow }) => (
  <div style={{ fontSize: size, fontFamily: theme.wordmark.font || theme.font, color, textShadow: shadow, letterSpacing: "-0.02em", whiteSpace: "nowrap" }}>
    <span style={{ fontWeight: 750 }}>{theme.wordmark.bold}</span>
    {theme.wordmark.rest ? <span style={{ fontWeight: 400, color: quiet }}>{theme.wordmark.rest}</span> : null}
  </div>
);

const Cta: React.FC<{ placed: Placed; vertical: boolean; url: string }> = ({ placed, vertical, url }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const s = spring({ frame, fps, config: { damping: 16 } });
  const v = placed.scene.visual;
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", transform: `scale(${0.94 + s * 0.06})`, opacity: s }}>
      <LogoTile size={vertical ? 170 : 150} />
      <div style={{ fontSize: vertical ? 74 : 80, fontWeight: 800, letterSpacing: "-0.02em", marginTop: 40, maxWidth: vertical ? 920 : 1400, lineHeight: 1.1 }}>{v.text}</div>
      {v.attribution ? <div style={{ fontSize: vertical ? 38 : 38, color: theme.grey1, marginTop: 18 }}>{v.attribution}</div> : null}
      <div style={{ marginTop: 40, fontSize: vertical ? 52 : 54, fontWeight: 750, color: "#fff", background: theme.blue, borderRadius: theme.radius < 1 ? r(12) : 999, padding: "18px 48px" }}>{url.replace(/^https?:\/\//, "").replace(/\/$/, "")}</div>
    </div>
  );
};

// ── Dispatcher ─────────────────────────────────────────────────────────────
export const Visual: React.FC<{ placed: Placed; props: Props; vertical: boolean }> = ({ placed, props, vertical }) => {
  const v = placed.scene.visual;
  if (v.type === "broll") {
    const clip = props.broll[placed.scene.id];
    if (clip) return <Broll clip={clip} placed={placed} />;
  }
  if (v.type === "avatar") {
    const clip = props.avatarClips[placed.scene.id];
    if (clip) return <Avatar file={clip.file} placed={placed} label={v.text} vertical={vertical} />;
  }
  if (v.type === "source_image") return <Paper><SourceImage placed={placed} vertical={vertical} /></Paper>;
  const pad = vertical ? "300px 60px 640px" : "90px 140px 170px";
  const body = (() => {
    if (v.type === "diagram" && v.template === "flow") return <Flow placed={placed} vertical={vertical} />;
    if (v.type === "diagram" && v.template === "architecture") return <Architecture placed={placed} vertical={vertical} />;
    if (v.type === "diagram" && v.template === "checklist") return <Checklist placed={placed} vertical={vertical} />;
    if (v.type === "diagram" && v.template === "timeline") return <Timeline placed={placed} vertical={vertical} />;
    if (v.type === "diagram" && v.template === "comparison") return <Comparison placed={placed} vertical={vertical} />;
    if (v.type === "chart" && v.template === "stat") return <Stat placed={placed} vertical={vertical} />;
    if (v.type === "chart") return <Bars placed={placed} vertical={vertical} />;
    if (v.type === "quote") return <Quote placed={placed} vertical={vertical} />;
    if (v.type === "cta") return <Cta placed={placed} vertical={vertical} url={props.manifest.cta.url} />;
    return <Title text={v.text || v.title} vertical={vertical} />;
  })();
  const showTitle = v.type === "diagram" && v.title;
  return (
    <Paper>
      <AbsoluteFill style={{ padding: pad, display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "center", gap: vertical ? 60 : 56 }}>
        {showTitle ? <Title text={v.title} vertical={vertical} /> : null}
        {body}
        {showTitle && v.attribution ? <Source text={v.attribution} /> : null}
      </AbsoluteFill>
    </Paper>
  );
};
