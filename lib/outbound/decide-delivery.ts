/**
 * One decision on one staged Outbound Email / LinkedIn delivery — the per-delivery counterpart to
 * approving a whole run (lib/runs/approve-run.ts). Used by SalesDeveloper's Outreach queue
 * (POST /api/salesdev/outreach/drafts/{id}/decision, lib/salesdev/outreach.ts).
 *
 * At most one vendor call per delivery, even under concurrent calls, without holding a row lock
 * across the network:
 *   1. CLAIM (transaction, AgentRun row locked): the run must still be AWAITING_APPROVAL and the
 *      delivery `staged`. Edits are applied, sendBlockReason is re-checked, and the delivery is
 *      marked `activating` with a fresh claimId (or `rejected` / `skipped` and done). A second
 *      caller blocks on the lock, then sees `activating` → already_decided.
 *   2. SEND (no transaction): the existing activate*() — the same call, body and prospect
 *      bookkeeping (instantlyLeadId + IN_SEQUENCE, or aimfoxLeadId) as the batch hook.
 *   3. RECORD (transaction, locked): the delivery with our claimId becomes `activated` — or, if the
 *      vendor call failed, back to `staged` with `error` so it can be decided again.
 * Whenever a decision leaves nothing staged or in flight, the run closes in the same transaction:
 * APPROVED (≥1 activated, approvedBy = the decider) or REJECTED (rejectedBy), and after commit the
 * approve route's post-approve chaining runs for an APPROVED close.
 *
 * Batch interplay: the batch approval claims the run (AWAITING_APPROVAL → APPROVED) under the
 * same row lock semantics, so once it has, step 1 here answers already_decided; a claim made here
 * first is `activating`, which the batch skips, and both final writes merge instead of overwrite.
 *
 * Free of Prisma and Next: the caller injects the db, the vendor-key lookup and the side effects.
 */
import { randomUUID } from "node:crypto";
import { activateOutboundEmailDelivery, type OutboundEmailDelivery } from "@/lib/agent-handlers/outbound-email-delivery";
import { activateOutboundLinkedinDelivery, type OutboundLinkedinDelivery } from "@/lib/agent-handlers/outbound-linkedin-delivery";
import type { addInstantlyLead } from "@/lib/integrations/instantly";
import type { addProfileToAimfoxCampaign } from "@/lib/agent-handlers/outbound-linkedin-delivery";
import { AgentInputError } from "@/lib/ai/errors";
import { lockRun, type LockingTx } from "@/lib/runs/run-lock";
import {
  applyEdits,
  CHANNEL_AGENT,
  closedRunStatus,
  readDeliveries,
  sendBlockReason,
  validateEdits,
  writeDeliveries,
  type AnyDelivery,
  type BlockReason,
  type OutreachChannel,
} from "./deliveries";

export type RunRow = {
  id: string;
  workspaceId: string;
  status: string;
  output: unknown;
  agentConfig: { agentSlug: string };
};

export type BlockRow = {
  status: string;
  excludedAt: Date | null;
  excludeUntil: Date | null;
  play: { enabled: boolean } | null;
};

export type DecideTx = LockingTx & {
  agentRun: {
    findUnique(args: { where: { id: string }; select: Record<string, unknown> }): Promise<unknown>;
    update(args: { where: { id: string }; data: Record<string, unknown> }): Promise<unknown>;
  };
  outboundProspect: {
    findFirst(args: { where: { id: string; workspaceId: string }; select: Record<string, unknown> }): Promise<unknown>;
  };
};

export type DecideDb = DecideTx & {
  $transaction<T>(fn: (tx: DecideTx) => Promise<T>): Promise<T>;
};

export type DecideDeps = {
  db: DecideDb;
  /** Decrypted vendor key, or undefined when the integration isn't connected. */
  getApiKey: (workspaceId: string, provider: "INSTANTLY" | "AIMFOX") => Promise<string | undefined>;
  /** The prospect-side bookkeeping after a send (best-effort; must not throw). */
  recordActivation: (workspaceId: string, channel: OutreachChannel, activated: AnyDelivery) => Promise<void>;
  /** Post-approve chaining for a run this decision closed as APPROVED (never throws). */
  postApprove: (runId: string) => Promise<void>;
  addLead?: typeof addInstantlyLead;
  addProfile?: typeof addProfileToAimfoxCampaign;
  now?: () => Date;
};

export type DecideInput = {
  workspaceId: string;
  runId: string;
  prospectId: string;
  channel: OutreachChannel;
  decision: "approve" | "reject";
  edits?: Record<string, string>;
  reason?: string;
  /** Recorded as decidedBy / approvedBy / rejectedBy — e.g. `salesdev:ann@acme.io`. */
  actor: string;
};

export type DecideResult =
  | { status: "not_found" }
  | { status: "invalid"; error: string }
  | { status: "sent"; edited: boolean; sentAt: string }
  | { status: "rejected"; edited: false }
  | { status: "blocked"; error: BlockReason; edited: boolean }
  | { status: "failed"; error: string; edited: boolean }
  | { status: "already_decided"; edited: boolean };

const RUN_SELECT = { id: true, workspaceId: true, status: true, output: true, agentConfig: { select: { agentSlug: true } } } as const;
const BLOCK_SELECT = { status: true, excludedAt: true, excludeUntil: true, play: { select: { enabled: true } } } as const;

type Claimed = { delivery: AnyDelivery; claimId: string; edited: boolean; decidedAt: string };
type Phase1 = { done: DecideResult; closed: "APPROVED" | "REJECTED" | null } | { claimed: Claimed };

function closeData(status: "APPROVED" | "REJECTED" | null, actor: string): Record<string, unknown> {
  if (status === "APPROVED") return { status, approvedBy: actor };
  if (status === "REJECTED") return { status, rejectedBy: actor };
  return {};
}

export async function decideDelivery(input: DecideInput, deps: DecideDeps): Promise<DecideResult> {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const { workspaceId, runId, prospectId, channel, actor } = input;

  let edits: Record<string, string> = {};
  if (input.decision === "approve") {
    const v = validateEdits(channel, input.edits);
    if (!v.ok) return { status: "invalid", error: v.error };
    edits = v.edits;
  }

  // ── 1. Claim ──────────────────────────────────────────────────────────────
  const phase1 = await db.$transaction(async (tx): Promise<Phase1> => {
    await lockRun(tx, runId);
    const run = (await tx.agentRun.findUnique({ where: { id: runId }, select: RUN_SELECT })) as RunRow | null;
    if (!run || run.workspaceId !== workspaceId || run.agentConfig.agentSlug !== CHANNEL_AGENT[channel]) {
      return { done: { status: "not_found" }, closed: null };
    }
    const deliveries = readDeliveries<AnyDelivery>(run.output);
    const idx = deliveries.findIndex((d) => d.prospectId === prospectId);
    if (idx < 0) return { done: { status: "not_found" }, closed: null };
    const current = deliveries[idx];
    if (run.status !== "AWAITING_APPROVAL" || current.status !== "staged") {
      return { done: { status: "already_decided", edited: current.edited ?? false }, closed: null };
    }

    const decidedAt = now().toISOString();
    const write = async (next: AnyDelivery, result: DecideResult) => {
      const list = deliveries.map((d, i) => (i === idx ? next : d));
      const closed = closedRunStatus(list);
      await tx.agentRun.update({ where: { id: runId }, data: { output: writeDeliveries(run.output, list), ...closeData(closed, actor) } });
      return { done: result, closed };
    };

    if (input.decision === "reject") {
      const rejected = { ...current, status: "rejected", decidedBy: actor, decidedAt, edited: false, rejectionReason: input.reason?.trim() || null } as AnyDelivery;
      delete rejected.claimId;
      return write(rejected, { status: "rejected", edited: false });
    }

    const { delivery: edited, edited: wasEdited } = applyEdits(channel, current, edits);
    const prospect = (await tx.outboundProspect.findFirst({ where: { id: prospectId, workspaceId }, select: BLOCK_SELECT })) as BlockRow | null;
    const blocked = sendBlockReason(prospect, prospect?.play, now(), { channel, campaignId: current.campaignId });
    if (blocked) {
      return write(
        { ...edited, status: "skipped", blockedReason: blocked, decidedBy: actor, decidedAt, edited: wasEdited } as AnyDelivery,
        { status: "blocked", error: blocked, edited: wasEdited },
      );
    }

    const claimId = randomUUID();
    await write({ ...edited, status: "activating", claimId, decidedBy: actor, decidedAt, edited: wasEdited } as AnyDelivery, { status: "already_decided", edited: wasEdited });
    return { claimed: { delivery: { ...edited, status: "staged" } as AnyDelivery, claimId, edited: wasEdited, decidedAt } };
  });

  if ("done" in phase1) {
    if (phase1.closed === "APPROVED") await deps.postApprove(runId);
    return phase1.done;
  }

  // ── 2. Send (outside any transaction) ─────────────────────────────────────
  const { delivery, claimId, edited, decidedAt } = phase1.claimed;
  let activated: AnyDelivery | undefined;
  let failure: string | undefined;
  try {
    const apiKey = delivery.connected ? await deps.getApiKey(workspaceId, channel === "email" ? "INSTANTLY" : "AIMFOX") : undefined;
    activated =
      channel === "email"
        ? await activateOutboundEmailDelivery(delivery as OutboundEmailDelivery, { apiKey, addLead: deps.addLead })
        : await activateOutboundLinkedinDelivery(delivery as OutboundLinkedinDelivery, { apiKey, addProfile: deps.addProfile });
  } catch (err) {
    failure = err instanceof AgentInputError && err.hint ? `${err.message} ${err.hint}` : err instanceof Error ? err.message : String(err);
  }
  if (activated) await deps.recordActivation(workspaceId, channel, activated);

  // ── 3. Record ─────────────────────────────────────────────────────────────
  const record = (tx: DecideTx) => async () => {
    await lockRun(tx, runId);
    const run = (await tx.agentRun.findUnique({ where: { id: runId }, select: RUN_SELECT })) as RunRow | null;
    if (!run) return null;
    const deliveries = readDeliveries<AnyDelivery>(run.output);
    const idx = deliveries.findIndex((d) => d.prospectId === prospectId && d.status === "activating" && d.claimId === claimId);
    if (idx < 0) return null;
    let next: AnyDelivery;
    if (activated) {
      next = { ...activated, status: "activated", decidedBy: actor, decidedAt, edited } as AnyDelivery;
      delete next.claimId;
      delete next.error;
    } else {
      // Not sent: back to staged (edits kept) so it can be decided again.
      next = { ...delivery, status: "staged", error: failure, edited } as AnyDelivery;
      delete next.claimId;
      delete next.decidedBy;
      delete next.decidedAt;
    }
    const list = deliveries.map((d, i) => (i === idx ? next : d));
    const closed = run.status === "AWAITING_APPROVAL" ? closedRunStatus(list) : null;
    await tx.agentRun.update({ where: { id: runId }, data: { output: writeDeliveries(run.output, list), ...closeData(closed, actor) } });
    return closed;
  };

  let closed: "APPROVED" | "REJECTED" | null = null;
  let recorded = false;
  let lastErr: unknown;
  for (let attempt = 0; attempt < 4 && !recorded; attempt++) {
    try {
      closed = await db.$transaction((tx) => record(tx)());
      recorded = true;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
    }
  }
  if (!recorded) {
    // Left `activating`: it can never be sent again, which is the safe side. Log enough to reconcile.
    console.error(`[decide-delivery] run ${runId} prospect ${prospectId}: result not saved:`, lastErr, JSON.stringify(activated ?? { failure }));
  }
  if (closed === "APPROVED") await deps.postApprove(runId);

  if (activated) return { status: "sent", edited, sentAt: activated.activatedAt ?? decidedAt };
  return { status: "failed", error: failure ?? "send failed", edited };
}
