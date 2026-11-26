/**
 * Which VideoProject status may follow which.
 *
 * One table, so "can this video go from X to Y" has exactly one answer, and so
 * every writer of `status` goes through `assertTransition` (directly or via
 * lib/video/transition.ts) instead of setting it freehand. The September
 * qualifier's upsert, for instance, would have reset a PUBLISHED video to
 * QUALIFIED if its article was qualified again — nothing said it could not.
 *
 * Pure: no Prisma. The database-side compare-and-set lives in transition.ts.
 */
import type { VideoStatus } from "@prisma/client";

const RETRYABLE_FROM_FAILED: VideoStatus[] = ["DISCOVERED", "QUALIFIED", "SKIPPED", "PLANNED", "APPROVED", "RENDERING", "PUBLISHING"];

export const TRANSITIONS: Record<VideoStatus, readonly VideoStatus[]> = {
  DISCOVERED: ["QUALIFIED", "SKIPPED", "FAILED"],
  // Re-qualifying a qualified article is allowed (the article changed); planning starts here.
  QUALIFIED: ["QUALIFIED", "PLANNED", "SKIPPED", "FAILED"],
  // PLANNED = script written, waiting for a person. Re-planning replaces the script.
  PLANNED: ["PLANNED", "APPROVED", "SKIPPED", "FAILED"],
  // Approved script: the producer either hands it to the renderer or blocks it before spend.
  APPROVED: ["RENDERING", "BLOCKED", "PLANNED", "FAILED"],
  // Blocked on a cap or a missing integration. Fixing that and asking again returns it to APPROVED.
  BLOCKED: ["APPROVED", "PLANNED", "SKIPPED"],
  RENDERING: ["RENDERING", "RENDERED", "QA_FAILED", "FAILED"],
  // RENDERED = QA passed, waiting for final approval. A re-render goes back through the worker.
  RENDERED: ["PUBLISHING", "RENDERING", "PLANNED", "SKIPPED"],
  QA_FAILED: ["RENDERING", "PLANNED", "SKIPPED"],
  PUBLISHING: ["PUBLISHING", "PUBLISHED", "FAILED"],
  // Published is terminal except for adding a platform later, which publishes again.
  PUBLISHED: ["PUBLISHING"],
  // A skipped article can be brought back deliberately, or skipped again on a re-grade.
  SKIPPED: ["SKIPPED", "DISCOVERED", "QUALIFIED"],
  // FAILED only ever leaves by an explicit retry to the stage it failed in.
  FAILED: RETRYABLE_FROM_FAILED,
};

export class VideoStateError extends Error {
  constructor(
    readonly from: VideoStatus,
    readonly to: VideoStatus,
  ) {
    super(`A video cannot go from ${from} to ${to}.`);
    this.name = "VideoStateError";
  }
}

export function canTransition(from: VideoStatus, to: VideoStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: VideoStatus, to: VideoStatus): void {
  if (!canTransition(from, to)) throw new VideoStateError(from, to);
}

/** Statuses at or past the point where re-qualifying an article must not touch the project. */
export const IN_PRODUCTION: ReadonlySet<VideoStatus> = new Set<VideoStatus>([
  "PLANNED",
  "APPROVED",
  "BLOCKED",
  "RENDERING",
  "RENDERED",
  "QA_FAILED",
  "PUBLISHING",
  "PUBLISHED",
]);

/** Statuses where money may be being spent right now. Nothing else may start a second spend. */
export const SPENDING: ReadonlySet<VideoStatus> = new Set<VideoStatus>(["RENDERING", "PUBLISHING"]);
