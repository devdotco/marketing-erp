/**
 * Opportunity Radar went quiet for a week in December 2026 (Serper credits ran
 * out) and nobody noticed, because a failed run sends nothing. This emails when
 * runs keep failing: once the streak reaches FIRST_ALERT_AT, then once a day
 * (every REPEAT_EVERY failures at the 3-hourly schedule) while it lasts.
 */
export const FIRST_ALERT_AT = 3;
export const REPEAT_EVERY = 8;

/** Whether a streak of this many consecutive failures should send an email. */
export function shouldAlert(streak: number): boolean {
  if (streak < FIRST_ALERT_AT) return false;
  return (streak - FIRST_ALERT_AT) % REPEAT_EVERY === 0;
}

/** Count FAILED runs from the newest back to the first non-failed one. */
export function failureStreak(statuses: string[]): number {
  let n = 0;
  for (const s of statuses) {
    if (s === "FAILED") n++;
    else if (s === "COMPLETED" || s === "AWAITING_APPROVAL") break;
    // QUEUED / RUNNING runs neither extend nor break the streak.
  }
  return n;
}
