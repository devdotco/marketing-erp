/**
 * Approving / rejecting a whole AWAITING_APPROVAL run — the logic app/api/runs/[runId]/approve
 * and /reject used to hold inline, moved here so per-delivery decisions
 * (lib/outbound/decide-delivery.ts) share the same claim → hook → persist → chaining steps.
 *
 * The approve route still does its own session auth, workspace-access check, status check and
 * integrity check, then calls approveRun() and maps its outcome to exactly the responses it
 * returned before. See the route for the full rationale of the claim / release / retry rules.
 *
 * One addition for the Outbound Email / LinkedIn agents only (PER_DELIVERY_AGENTS): their output
 * can also be written by a per-delivery decision, so for them the hook reads the run as it is
 * right AFTER the claim (not the copy read before it), and the release / persist writes lock the
 * row and merge (mergeDeliveryOutputs) instead of overwriting — a send recorded by the other path
 * is never erased. Every other agent goes through the exact same writes as before.
 */
import type { AgentRun, AgentConfig } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getOnApprove } from "@/lib/agent-handlers/on-approve";
import { runOutboundChaining } from "@/lib/agent-handlers/chaining";
import { runVideoChaining, VIDEO_POST_APPROVE_CHAIN } from "@/lib/agent-handlers/video-chaining";
import { mergeDeliveryOutputs, readDeliveries, writeDeliveries, PER_DELIVERY_AGENTS } from "@/lib/outbound/deliveries";
import { lockRun } from "./run-lock";

type RunWithConfig = AgentRun & { agentConfig: AgentConfig };

/** Agents that need pipeline chaining evaluated right after approval, not just on completion —
 * currently only Outbound Scout: it has no on-approve.ts hook of its own (approving it has no
 * external side effect, only "let the Strategist see these prospects"), so nothing else in the
 * approve path would otherwise run for it. See lib/agent-handlers/chaining.ts. */
const POST_APPROVE_CHAIN = new Set(["outbound-scout"]);

/**
 * The post-approve chaining the approve route runs for a hook-less agent. Never throws: a
 * chaining failure must not undo an approval that did succeed. For outbound-email /
 * outbound-linkedin this is a no-op today (neither is in either set) — it is called when a run
 * closes through per-delivery decisions so that path stays identical to the route if that changes.
 */
export async function runPostApproveChaining(run: RunWithConfig): Promise<void> {
  const slug = run.agentConfig.agentSlug;
  if (POST_APPROVE_CHAIN.has(slug)) {
    // Scout mutates nothing external on approval — this only enqueues the Strategist run, and is
    // safe to attempt even if it's somehow called twice (see chaining.ts's unique-constraint
    // idempotency).
    await runOutboundChaining({ ...run, status: "APPROVED" }).catch((err) =>
      console.error(`[approve] run ${run.id}: outbound chaining failed:`, err),
    );
  }
  if (VIDEO_POST_APPROVE_CHAIN.has(slug)) {
    // Approving a scene plan is what starts the render. Nothing external is touched here either —
    // it only stages the Producer run.
    await runVideoChaining({ ...run, status: "APPROVED" }).catch((err) =>
      console.error(`[approve] run ${run.id}: video chaining failed:`, err),
    );
  }
}

export type ApproveOutcome =
  | { kind: "approved"; run: AgentRun | null }
  | { kind: "conflict" }
  | { kind: "hook_failed"; error: unknown; message: string }
  | { kind: "persist_failed" };

/**
 * Claim → hook → persist. `run` must already have passed the caller's AWAITING_APPROVAL and
 * integrity checks.
 */
export async function approveRun(run: RunWithConfig, approvedBy: string | null): Promise<ApproveOutcome> {
  const runId = run.id;
  const slug = run.agentConfig.agentSlug;
  const onApprove = getOnApprove(slug);
  const perDelivery = PER_DELIVERY_AGENTS.has(slug);

  // The claim. Nothing below runs unless this request is the one that moved the run.
  const claimed = await prisma.agentRun.updateMany({
    where: { id: runId, status: "AWAITING_APPROVAL" },
    data: { status: "APPROVED", approvedBy },
  });
  if (claimed.count !== 1) return { kind: "conflict" };

  if (!onApprove) {
    await runPostApproveChaining(run);
    return { kind: "approved", run: await prisma.agentRun.findUnique({ where: { id: runId } }) };
  }

  // Per-delivery agents: decide from the output as of the claim — a delivery decided one at a time
  // between the caller's read and the claim must not be sent again here.
  const subject: RunWithConfig = perDelivery
    ? ((await prisma.agentRun.findUnique({ where: { id: runId }, include: { agentConfig: true } })) ?? run)
    : run;

  let activatedOutput: Record<string, unknown> | undefined;
  try {
    activatedOutput = await onApprove(subject);
  } catch (err) {
    // Release the claim so approval can be retried once the cause is fixed.
    const message = err instanceof Error ? err.message : "Approval failed";
    const approvalError = { message, at: new Date().toISOString() };
    const release = perDelivery
      ? prisma.$transaction(async (tx) => {
          await lockRun(tx, runId);
          const cur = await tx.agentRun.findUnique({ where: { id: runId }, select: { output: true } });
          const output = { ...((cur?.output ?? {}) as Record<string, unknown>), approvalError };
          await tx.agentRun.updateMany({ where: { id: runId, status: "APPROVED" }, data: { status: "AWAITING_APPROVAL", approvedBy: null, output } });
        })
      : prisma.agentRun.updateMany({
          where: { id: runId, status: "APPROVED" },
          data: { status: "AWAITING_APPROVAL", approvedBy: null, output: { ...((run.output ?? {}) as Record<string, unknown>), approvalError } },
        });
    await Promise.resolve(release).catch((releaseErr) => console.error(`[approve] could not release claim on ${runId}:`, releaseErr));
    return { kind: "hook_failed", error: err, message };
  }

  if (activatedOutput) {
    const output = activatedOutput;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const updated = perDelivery
          ? await prisma.$transaction(async (tx) => {
              await lockRun(tx, runId);
              const cur = await tx.agentRun.findUnique({ where: { id: runId }, select: { output: true } });
              return tx.agentRun.update({ where: { id: runId }, data: { output: mergeDeliveryOutputs(cur?.output, output) as object } });
            })
          : await prisma.agentRun.update({ where: { id: runId }, data: { output: output as object } });
        return { kind: "approved", run: updated };
      } catch (err) {
        lastErr = err;
        await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
      }
    }
    // The send happened; only the record of it failed. The run is APPROVED, so it cannot be
    // approved (and sent) again. Log everything needed to reconcile by hand.
    console.error(`[approve] run ${runId} activated but output write failed:`, lastErr, JSON.stringify(activatedOutput));
    return { kind: "persist_failed" };
  }

  return { kind: "approved", run: await prisma.agentRun.findUnique({ where: { id: runId } }) };
}

/**
 * Rejecting a whole run. For every agent this is what the reject route always did — status
 * REJECTED, output replaced by `{ rejectionReason }` when a reason is given — EXCEPT an Outbound
 * Email / LinkedIn run that already has deliveries decided one at a time from SalesDeveloper:
 * wiping its output would erase the record of what was sent. For that run the remaining staged
 * deliveries become `rejected` and the output is kept; the run ends APPROVED if anything was (or
 * is being) sent, else REJECTED. Returns null when the run is no longer AWAITING_APPROVAL.
 */
export async function rejectRun(runId: string, reason: string | undefined, rejectedBy: string | null): Promise<AgentRun | null> {
  const run = await prisma.agentRun.findUnique({ where: { id: runId }, include: { agentConfig: true } });
  if (!run) return null;
  if (!PER_DELIVERY_AGENTS.has(run.agentConfig.agentSlug)) {
    return prisma.agentRun.update({
      where: { id: runId },
      data: { status: "REJECTED", output: reason ? { rejectionReason: reason } : undefined },
    });
  }
  return prisma.$transaction(async (tx) => {
    await lockRun(tx, runId);
    const cur = await tx.agentRun.findUnique({ where: { id: runId } });
    if (!cur || cur.status !== "AWAITING_APPROVAL") return null;
    const deliveries = readDeliveries<{ prospectId: string; status: string }>(cur.output);
    const partlyDecided = deliveries.some((d) => d.status !== "staged");
    if (!partlyDecided) {
      return tx.agentRun.update({
        where: { id: runId },
        data: { status: "REJECTED", output: reason ? { rejectionReason: reason } : undefined },
      });
    }
    const at = new Date().toISOString();
    const next = deliveries.map((d) =>
      d.status === "staged" ? { ...d, status: "rejected", decidedBy: rejectedBy ?? "marketing", decidedAt: at, edited: false, rejectionReason: reason ?? null } : d,
    );
    const anySent = next.some((d) => d.status === "activated" || d.status === "activating");
    return tx.agentRun.update({
      where: { id: runId },
      data: {
        status: anySent ? "APPROVED" : "REJECTED",
        ...(anySent ? {} : { rejectedBy }),
        output: { ...writeDeliveries(cur.output, next), ...(reason ? { rejectionReason: reason } : {}) } as object,
      },
    });
  });
}
