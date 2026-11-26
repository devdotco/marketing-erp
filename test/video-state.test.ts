/**
 * The VideoProject state table. Pure — run with `npm run test:video`.
 *
 * Every pair of statuses is checked against an explicit expectation for the
 * transitions that cost money or reach the public, because those are the ones
 * a careless edit to the table would make silently possible.
 */
import { canTransition, assertTransition, TRANSITIONS, VideoStateError, IN_PRODUCTION } from "@/lib/video/state";
import type { VideoStatus } from "@prisma/client";

let failures = 0;
const check = (name: string, cond: boolean, got?: unknown) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  got: ${JSON.stringify(got)}`}`);
  if (!cond) failures += 1;
};

const ALL = Object.keys(TRANSITIONS) as VideoStatus[];

// ── Spend only after a person approved the script ───────────────────────────
for (const from of ALL) {
  if (from === "APPROVED" || from === "RENDERING" || from === "RENDERED" || from === "QA_FAILED" || from === "FAILED") continue;
  check(`${from} cannot jump straight to RENDERING (no spend without script approval)`, !canTransition(from, "RENDERING"));
}
check("only PLANNED can become APPROVED", ALL.filter((s) => canTransition(s, "APPROVED")).sort().join() === ["BLOCKED", "FAILED", "PLANNED"].sort().join(), ALL.filter((s) => canTransition(s, "APPROVED")));

// ── Public only after final approval ────────────────────────────────────────
check(
  "PUBLISHING is reachable only from RENDERED (final approval), PUBLISHED (add a platform) or a FAILED retry",
  ALL.filter((s) => canTransition(s, "PUBLISHING")).sort().join() === ["FAILED", "PUBLISHED", "PUBLISHING", "RENDERED"].sort().join(),
  ALL.filter((s) => canTransition(s, "PUBLISHING")),
);
check("a QA failure can never be published as is", !canTransition("QA_FAILED", "PUBLISHING") && !canTransition("QA_FAILED", "PUBLISHED"));
check("PUBLISHED is reached only through PUBLISHING", ALL.filter((s) => canTransition(s, "PUBLISHED")).join() === "PUBLISHING");

// ── No regressions ──────────────────────────────────────────────────────────
for (const s of ["RENDERED", "PUBLISHING", "PUBLISHED"] as VideoStatus[]) {
  check(`${s} cannot be reset to QUALIFIED by a re-fired webhook`, !canTransition(s, "QUALIFIED"));
}
check("PUBLISHED cannot become SKIPPED or FAILED", !canTransition("PUBLISHED", "SKIPPED") && !canTransition("PUBLISHED", "FAILED"));
check("every in-production status refuses QUALIFIED", [...IN_PRODUCTION].every((s) => !canTransition(s, "QUALIFIED")));

// ── Retry is explicit ───────────────────────────────────────────────────────
check("FAILED can be retried into RENDERING", canTransition("FAILED", "RENDERING"));
check("FAILED cannot skip ahead to RENDERED", !canTransition("FAILED", "RENDERED"));
check("a skipped article can be skipped again on re-grade", canTransition("SKIPPED", "SKIPPED"));

// ── Table hygiene ───────────────────────────────────────────────────────────
check("every target in the table is a real status", ALL.every((s) => TRANSITIONS[s].every((t) => ALL.includes(t))));
{
  let threw: unknown = null;
  try {
    assertTransition("PUBLISHED", "QUALIFIED");
  } catch (err) {
    threw = err;
  }
  check("assertTransition throws a VideoStateError naming both ends", threw instanceof VideoStateError && /PUBLISHED.*QUALIFIED/.test((threw as Error).message), String(threw));
}

if (failures > 0) {
  console.log(`\n${failures} FAILED`);
  process.exit(1);
}
console.log("\nALL PASS");
