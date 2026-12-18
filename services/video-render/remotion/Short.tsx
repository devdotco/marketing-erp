import React from "react";
import { AbsoluteFill, Audio, interpolate, Sequence, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { Captions } from "./Captions";
import { BrandBug, SceneTrack } from "./Master";
import { LogoTile, Paper } from "./scenes/Visuals";
import { FPS, r, theme, useBrandTheme } from "./theme";
import { msToFrames, placeScenes } from "./timing";
import type { Platform, Props } from "./types";

/**
 * Where text is safe on each platform's vertical player (1080×1920), clear of
 * its own caption, profile and action-button overlays. Bottoms are deliberately
 * generous: TikTok's caption block and right-hand rail cover the most.
 */
export const SAFE: Record<Platform, { top: number; bottom: number; side: number; right: number; endLine: string }> = {
  tiktok: { top: 160, bottom: 470, side: 70, right: 150, endLine: "Link in bio" },
  instagram: { top: 220, bottom: 420, side: 70, right: 130, endLine: "Link in bio" },
  facebook: { top: 200, bottom: 400, side: 70, right: 130, endLine: "Learn more at {host}" },
  youtube: { top: 200, bottom: 380, side: 70, right: 130, endLine: "Full video on the channel" },
};

export const END_CARD_SEC = 2.5;

/**
 * In a 9:16 crop of the avatar, the face sits in roughly the top 15–55% of the
 * frame. No text may cover it: while an avatar scene is on screen, overlays move
 * to the lower band, under the chin and above the captions.
 */
const HOOK_SEC = 3.8;

const Hook: React.FC<{ text: string; top?: number; bottom?: number }> = ({ text, top, bottom }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const s = spring({ frame, fps, config: { damping: 16 } });
  const out = interpolate(frame, [(HOOK_SEC - 0.6) * fps, HOOK_SEC * fps], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <div style={{ position: "absolute", top, bottom, left: 60, right: 60, display: "flex", justifyContent: "center", opacity: s * out, transform: `translateY(${(1 - s) * -30}px)` }}>
      <div style={{ background: theme.blue, color: "#fff", fontFamily: theme.font, fontSize: 62, fontWeight: 850, letterSpacing: "-0.02em", lineHeight: 1.1, padding: "26px 34px", borderRadius: r(24), textAlign: "center", boxShadow: `0 18px 50px rgba(${theme.blueRgb}, .35)` }}>{text}</div>
    </div>
  );
};

const host = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

const EndCard: React.FC<{ line: string; url: string }> = ({ line, url }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const s = spring({ frame, fps, config: { damping: 16 } });
  return (
    <Paper>
      <AbsoluteFill style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 36, opacity: s, transform: `scale(${0.94 + s * 0.06})`, paddingBottom: 300 }}>
        <LogoTile size={190} />
        {/* A deep link ("account.digital.marketing/p/guides/…") is too long for one line at 96 px: wrap it smaller. */}
        <div style={{ fontSize: host(url).length > 22 ? 64 : 96, fontWeight: 850, letterSpacing: "-0.03em", maxWidth: 940, textAlign: "center", overflowWrap: "anywhere", lineHeight: 1.1 }}>{host(url).replace(/\//g, "/\u200B")}</div>
        <div style={{ fontSize: 50, fontWeight: 650, color: theme.grey1 }}>{line}</div>
      </AbsoluteFill>
    </Paper>
  );
};

export const Short: React.FC<Props> = (props) => {
  useBrandTheme(props.brand);
  const short = props.manifest.shorts.find((s) => s.id === props.shortId)!;
  const platform = props.platform ?? "tiktok";
  const safe = SAFE[platform];
  const first = props.timeline.segments.find((s) => s.id === short.segmentIds[0])!;
  const last = props.timeline.segments.find((s) => s.id === short.segmentIds[short.segmentIds.length - 1])!;
  const offsetMs = first.startMs;
  const speechMs = last.startMs + last.durationMs - offsetMs;
  const placed = placeScenes(props.manifest, props.timeline, short.segmentIds, offsetMs).map((p) =>
    // The short ends with its own end card, so its last scene stops at the last word.
    p.from + p.frames > msToFrames(speechMs) ? { ...p, frames: Math.max(1, msToFrames(speechMs) - p.from) } : p,
  );
  const words = props.timeline.words.filter((w) => short.segmentIds.includes(w.segmentId));
  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      <SceneTrack placed={placed} props={props} vertical />
      <BrandBug placed={placed} vertical top={safe.top - 90} left={safe.side} />
      {placed.some((p) => p.scene.visual.type === "avatar" && p.from < HOOK_SEC * FPS) ? (
        <Hook text={short.hook} bottom={safe.bottom + 190} />
      ) : (
        <Hook text={short.hook} top={safe.top + 40} />
      )}
      <Captions words={words} offsetMs={offsetMs} bottom={safe.bottom} side={safe.side} size={52} maxWords={5} />
      <Sequence from={msToFrames(speechMs)} durationInFrames={Math.round(END_CARD_SEC * FPS)}>
        <EndCard line={safe.endLine.replace("{host}", props.manifest.cta.url.replace(/^https?:\/\//, "").replace(/\/$/, ""))} url={props.manifest.cta.url} />
      </Sequence>
      <Audio src={staticFile("narration.wav")} startFrom={msToFrames(offsetMs)} endAt={msToFrames(offsetMs + speechMs)} />
    </AbsoluteFill>
  );
};
