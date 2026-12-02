import React from "react";
import { AbsoluteFill, Audio, interpolate, Sequence, staticFile, useCurrentFrame } from "remotion";
import { Captions } from "./Captions";
import { LogoTile, Visual, Wordmark } from "./scenes/Visuals";
import { theme, useBrandTheme } from "./theme";
import { msToFrames, placeScenes } from "./timing";
import type { Placed, Props } from "./types";

/** Each scene fades in over its first frames, so cuts are soft without overlapping sequences. */
const FadeIn: React.FC<{ children: React.ReactNode; first: boolean }> = ({ children, first }) => {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{ opacity: first ? 1 : interpolate(frame, [0, 8], [0, 1], { extrapolateRight: "clamp" }) }}>{children}</AbsoluteFill>;
};

export const SceneTrack: React.FC<{ placed: Placed[]; props: Props; vertical: boolean }> = ({ placed, props, vertical }) => (
  <>
    {placed.map((p, i) => (
      <Sequence key={p.scene.id} from={p.from} durationInFrames={p.frames} premountFor={30}>
        <FadeIn first={i === 0}>
          <Visual placed={p} props={props} vertical={vertical} />
        </FadeIn>
      </Sequence>
    ))}
  </>
);

/** A quiet brand mark, top left, everywhere but the avatar. */
export const BrandBug: React.FC<{ placed: Placed[]; vertical: boolean; top: number; left: number }> = ({ placed, vertical, top, left }) => {
  const frame = useCurrentFrame();
  const current = placed.find((p) => frame >= p.from && frame < p.from + p.frames);
  if (!current || current.scene.visual.type === "avatar" || current.scene.visual.type === "cta") return null;
  const onPaper = current.scene.visual.type !== "broll";
  return (
    <div style={{ position: "absolute", top, left, display: "flex", alignItems: "center", gap: 12, fontFamily: theme.font, opacity: 0.92 }}>
      <LogoTile size={vertical ? 52 : 46} />
      <Wordmark size={vertical ? 34 : 30} color={onPaper ? theme.ink : "#fff"} quiet={onPaper ? theme.grey2 : "rgba(255,255,255,.8)"} shadow={onPaper ? "none" : "0 2px 10px rgba(0,0,0,.5)"} />
    </div>
  );
};

/** The end card holds after the last word, so the CTA can be read. */
export const END_HOLD_MS = 3000;

export const Master: React.FC<Props> = (props) => {
  useBrandTheme(props.brand);
  const placed = placeScenes(props.manifest, props.timeline, props.timeline.segments.map((s) => s.id));
  const last = placed[placed.length - 1];
  if (last) last.frames = msToFrames(props.timeline.durationMs + END_HOLD_MS) - last.from;
  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      <SceneTrack placed={placed} props={props} vertical={false} />
      <BrandBug placed={placed} vertical={false} top={48} left={64} />
      <Captions words={props.timeline.words} offsetMs={0} bottom={64} side={200} size={44} maxWords={8} />
      <Audio src={staticFile("narration.wav")} />
    </AbsoluteFill>
  );
};
