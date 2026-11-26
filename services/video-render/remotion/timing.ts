import { FPS } from "./theme";
import type { Manifest, Placed, Timeline } from "./types";

export const msToFrames = (ms: number) => Math.round((ms / 1000) * FPS);

/**
 * Every scene of the given segments on one clock. `offsetMs` is where the first
 * of those segments starts in the master narration, so a short can reuse the
 * master's timings unchanged. A segment's last scene runs on through the breath
 * after it, so there is never a frame with nothing on screen.
 */
export function placeScenes(manifest: Manifest, timeline: Timeline, segmentIds: string[], offsetMs = 0): Placed[] {
  const placed: Placed[] = [];
  for (let i = 0; i < segmentIds.length; i++) {
    const seg = timeline.segments.find((s) => s.id === segmentIds[i])!;
    const next = timeline.segments.find((s) => s.id === segmentIds[i + 1]);
    const segEnd = next ? next.startMs : seg.startMs + seg.durationMs;
    const scenes = manifest.scenes.filter((s) => s.segmentId === seg.id).sort((a, b) => a.from - b.from);
    for (const scene of scenes) {
      const startMs = seg.startMs + scene.from * seg.durationMs;
      const endMs = scene.to >= 0.999 ? segEnd : seg.startMs + scene.to * seg.durationMs;
      const from = msToFrames(startMs - offsetMs);
      placed.push({ scene, from, frames: Math.max(1, msToFrames(endMs - offsetMs) - from), segStartMs: seg.startMs, startMs, endMs });
    }
  }
  return placed;
}

/** Caption chunks: at most `max` words, broken early at a sentence end or a pause. */
export function chunkWords(words: Timeline["words"], max: number) {
  const chunks: { words: Timeline["words"]; startMs: number; endMs: number }[] = [];
  let cur: Timeline["words"] = [];
  const flush = () => {
    if (cur.length) chunks.push({ words: cur, startMs: cur[0].startMs, endMs: cur[cur.length - 1].endMs });
    cur = [];
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (cur.length && w.startMs - cur[cur.length - 1].endMs > 350) flush();
    cur.push(w);
    if (cur.length >= max || /[.!?:]$/.test(w.text)) flush();
  }
  flush();
  return chunks;
}
