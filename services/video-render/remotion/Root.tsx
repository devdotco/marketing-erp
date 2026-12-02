import React from "react";
import { Composition } from "remotion";
import { END_HOLD_MS, Master } from "./Master";
import { END_CARD_SEC, Short } from "./Short";
import { FPS } from "./theme";
import { Thumbnail, type ThumbProps } from "./Thumbnail";
import { msToFrames } from "./timing";
import type { Props } from "./types";

const thumbEmpty = { brand: { name: "" }, thumb: { kicker: "", figure: "", line: "" }, face: "" } as unknown as Record<string, unknown>;

const empty ={ manifest: { segments: [], scenes: [], shorts: [], cta: { text: "", url: "" } }, timeline: { durationMs: 1000, segments: [], words: [] }, broll: {}, avatarClips: {}, brand: { name: "" } } as unknown as Props;

export const Root: React.FC = () => (
  <>
    <Composition
      id="Master"
      component={Master as unknown as React.FC<Record<string, unknown>>}
      width={1920}
      height={1080}
      fps={FPS}
      durationInFrames={30}
      defaultProps={empty as unknown as Record<string, unknown>}
      calculateMetadata={({ props }) => ({ durationInFrames: msToFrames((props as unknown as Props).timeline.durationMs + END_HOLD_MS) })}
    />
    <Composition
      id="Short"
      component={Short as unknown as React.FC<Record<string, unknown>>}
      width={1080}
      height={1920}
      fps={FPS}
      durationInFrames={30}
      defaultProps={empty as unknown as Record<string, unknown>}
      calculateMetadata={({ props }) => {
        const p = props as unknown as Props;
        const short = p.manifest.shorts.find((s) => s.id === p.shortId)!;
        const first = p.timeline.segments.find((s) => s.id === short.segmentIds[0])!;
        const last = p.timeline.segments.find((s) => s.id === short.segmentIds[short.segmentIds.length - 1])!;
        return { durationInFrames: msToFrames(last.startMs + last.durationMs - first.startMs) + Math.round(END_CARD_SEC * FPS) };
      }}
    />
    {/* YouTube thumbnails: stills only (local-run --stage thumbnails). */}
    <Composition id="Thumbnail" component={Thumbnail as unknown as React.FC<Record<string, unknown>>} width={1280} height={720} fps={FPS} durationInFrames={1} defaultProps={thumbEmpty} />
    <Composition id="ThumbnailShort" component={((p: ThumbProps) => <Thumbnail {...p} vertical />) as unknown as React.FC<Record<string, unknown>>} width={1080} height={1920} fps={FPS} durationInFrames={1} defaultProps={thumbEmpty} />
  </>
);
