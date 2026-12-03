import React from "react";
import { useCurrentFrame } from "remotion";
import { FPS, r, theme } from "./theme";
import { chunkWords } from "./timing";
import type { Timeline } from "./types";

/**
 * Word-timed captions from the narration's own timestamps. The chunk on screen
 * is the one being spoken; the word being spoken is highlighted. `offsetMs`
 * maps the master clock onto a short's clock.
 */
export const Captions: React.FC<{
  words: Timeline["words"];
  offsetMs: number;
  bottom: number;
  side: number;
  size: number;
  maxWords: number;
}> = ({ words, offsetMs, bottom, side, size, maxWords }) => {
  const frame = useCurrentFrame();
  const nowMs = (frame / FPS) * 1000 + offsetMs;
  const chunks = React.useMemo(() => chunkWords(words, maxWords), [words, maxWords]);
  const chunk = chunks.find((c) => nowMs >= c.startMs - 80 && nowMs <= c.endMs + 250);
  if (!chunk) return null;
  return (
    <div style={{ position: "absolute", left: side, right: side, bottom, display: "flex", justifyContent: "center", fontFamily: theme.font }}>
      <div style={{ background: "rgba(8,9,11,0.78)", borderRadius: r(18), padding: `${size * 0.28}px ${size * 0.5}px`, textAlign: "center", lineHeight: 1.25, maxWidth: "100%", display: "flex", flexWrap: "wrap", justifyContent: "center" }}>
        {/* The words are spans with no whitespace between them, so wrap them as flex items or a long chunk runs off the frame. */}
        {chunk.words.map((w, i) => {
          const active = nowMs >= w.startMs - 40 && nowMs <= w.endMs + 60;
          return (
            <span key={i} style={{ fontSize: size, fontWeight: 750, color: active ? "#fff" : "#D6DCE8", background: active ? theme.blue : "transparent", borderRadius: r(8), padding: "0 6px", margin: "0 1px" }}>
              {w.text}
            </span>
          );
        })}
      </div>
    </div>
  );
};
