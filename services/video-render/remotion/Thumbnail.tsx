import React from "react";
import { AbsoluteFill, Img, staticFile } from "remotion";
import { LogoTile, Wordmark } from "./scenes/Visuals";
import { r, theme, useBrandTheme } from "./theme";

/**
 * A YouTube thumbnail: one huge figure, a 3–5 word line, the presenter's face.
 * 1280×720 for the master, 1080×1920 for a Short (the cover people see in the
 * Shorts feed). Every figure must come from the source page, like the video.
 */
export interface ThumbSpec {
  /** Small chip above the figure: what the number measures. */
  kicker: string;
  /** Optional "before" value, shown struck through ahead of the figure. */
  from?: string;
  figure: string;
  /** The 3–5 words people read in the feed. */
  line: string;
  /** Tiny source line; keeps a bare number honest. */
  note?: string;
  /** Optional red deficit chips under the line, styled like a results table's red cells (e.g. ["-6.4", "-6"]). */
  chips?: string[];
}
export interface ThumbProps {
  brand: { name: string; theme?: string };
  thumb: ThumbSpec;
  /** The presenter frame in the render's public dir, or "" for none. */
  face: string;
}

/** Shrinks a figure so long ones ("26.06%", "#3 > #1") still fit one line. */
const figSize = (s: string, base: number) => Math.round(base * Math.min(1, 4.6 / Math.max(s.length, 1)));

export const Thumbnail: React.FC<ThumbProps & { vertical?: boolean }> = ({ brand, thumb, face, vertical = false }) => {
  useBrandTheme(brand);
  const W = vertical ? 1080 : 1280;
  const ink = theme.ink;
  const inkRgb = [1, 3, 5].map((i) => parseInt(ink.slice(i, i + 2), 16)).join(",");
  const glow = `rgba(${theme.blueRgb}, 0.55)`;
  const fig = figSize(thumb.figure, vertical ? 320 : 250);
  return (
    <AbsoluteFill style={{ backgroundColor: ink, fontFamily: theme.font, color: "#fff", overflow: "hidden" }}>
      {/* Blue light behind the figure. */}
      <AbsoluteFill style={{ background: vertical
        ? `radial-gradient(120% 60% at 50% 78%, ${glow} 0%, rgba(0,0,0,0) 60%)`
        : `radial-gradient(70% 90% at 22% 60%, ${glow} 0%, rgba(0,0,0,0) 62%)` }} />
      {/* Fine grid, as on the brand's paper. */}
      <AbsoluteFill style={{ backgroundImage: "linear-gradient(rgba(255,255,255,.05) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.05) 1px, transparent 1px)", backgroundSize: vertical ? "60px 60px" : "48px 48px" }} />

      {face ? (
        <div style={vertical
          ? { position: "absolute", left: 0, right: 0, top: 0, height: 1060 }
          : { position: "absolute", right: 0, top: 0, bottom: 0, width: 620 }}>
          <Img src={staticFile(face)} style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: vertical ? "50% 20%" : "50% 30%" }} />
          {/* Fade the photo into the ink so the text side stays clean. */}
          <AbsoluteFill style={{ background: vertical
            ? `linear-gradient(180deg, rgba(${inkRgb},0) 55%, ${ink} 100%)`
            : `linear-gradient(90deg, ${ink} 0%, rgba(${inkRgb},0.6) 22%, rgba(${inkRgb},0) 48%)` }} />
        </div>
      ) : null}

      <div style={vertical
        ? { position: "absolute", left: 70, right: 70, top: 960, display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center" }
        : { position: "absolute", left: 64, top: 110, bottom: 30, width: face ? 740 : W - 128, display: "flex", flexDirection: "column", justifyContent: "center" }}>
        <div style={{ alignSelf: vertical ? "center" : "flex-start", background: theme.blue, color: "#fff", fontWeight: 800, fontSize: vertical ? 50 : 34, letterSpacing: "0.02em", textTransform: "uppercase", padding: vertical ? "14px 30px" : "10px 22px", borderRadius: r(14) }}>{thumb.kicker}</div>
        {thumb.from ? (
          <div style={{ marginTop: vertical ? 30 : 18, fontSize: vertical ? 120 : 92, fontWeight: 800, color: "rgba(255,255,255,.45)", lineHeight: 1, textDecoration: "line-through", textDecorationColor: theme.blueHi, textDecorationThickness: vertical ? 12 : 9, letterSpacing: "-0.03em" }}>{thumb.from}</div>
        ) : null}
        <div style={{ marginTop: thumb.from ? 0 : vertical ? 30 : 16, fontSize: fig, fontWeight: 900, lineHeight: 0.92, letterSpacing: "-0.045em", fontStretch: "88%", color: "#fff", textShadow: `0 10px 60px ${glow}`, whiteSpace: "nowrap" }}>{thumb.figure}</div>
        <div style={{ marginTop: vertical ? 26 : 14, fontSize: vertical ? 92 : 58, fontWeight: 850, lineHeight: 1.02, letterSpacing: "-0.03em", color: theme.blueHi, maxWidth: vertical ? 940 : 740 }}>{thumb.line}</div>
        {thumb.chips?.length ? (
          <div style={{ display: "flex", flexWrap: "wrap", justifyContent: vertical ? "center" : "flex-start", gap: vertical ? 14 : 10, marginTop: vertical ? 30 : 20 }}>
            {thumb.chips.map((c, i) => (
              <div key={i} style={{ background: "#FEE2E2", color: "#DC2626", fontWeight: 850, fontSize: vertical ? 56 : 38, lineHeight: 1, padding: vertical ? "12px 20px" : "8px 14px", borderRadius: r(12), fontVariantNumeric: "tabular-nums" }}>{c}</div>
            ))}
          </div>
        ) : null}
        {thumb.note ? <div style={{ marginTop: vertical ? 22 : 14, fontSize: vertical ? 34 : 24, fontWeight: 500, color: "rgba(255,255,255,.62)" }}>{thumb.note}</div> : null}
      </div>

      {/* Brand bug. */}
      <div style={{ position: "absolute", left: vertical ? 70 : 64, top: vertical ? 70 : 40, display: "flex", alignItems: "center", gap: 14 }}>
        <LogoTile size={vertical ? 70 : 52} />
        <Wordmark size={vertical ? 40 : 30} color="#fff" quiet="rgba(255,255,255,.7)" shadow="0 2px 12px rgba(0,0,0,.5)" />
      </div>
    </AbsoluteFill>
  );
};
