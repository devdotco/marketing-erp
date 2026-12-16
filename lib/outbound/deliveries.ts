/**
 * Outbound Email / LinkedIn staged deliveries: the rules every send path shares.
 *
 * Two paths send a staged delivery to Instantly / Aimfox:
 *  - the batch: a workspace admin approves the whole run in Marketing
 *    (app/api/runs/[runId]/approve → lib/runs/approve-run.ts → on-approve.ts's hooks);
 *  - one at a time: a person (or, once enabled, SalesDeveloper itself) decides a single
 *    delivery from SalesDeveloper's Outreach queue (lib/outbound/decide-delivery.ts).
 *
 * Both go through `sendBlockReason` right before sending, and both only ever send a delivery
 * whose status is `staged`. Statuses:
 *   staged      — waiting for a decision (the only one either path will send)
 *   activating  — claimed by a per-delivery approval whose vendor call is in flight
 *   activated   — added to the vendor campaign (activatedAt set)
 *   rejected    — a person said no (rejectionReason)
 *   skipped     — not sent because the prospect/play blocks it (blockedReason)
 *
 * Pure: no Prisma, no network. Imported by tests directly.
 */
import type { OutboundEmailDelivery } from "@/lib/agent-handlers/outbound-email-delivery";
import type { OutboundLinkedinDelivery } from "@/lib/agent-handlers/outbound-linkedin-delivery";

export type OutreachChannel = "email" | "linkedin";
export type AnyDelivery = OutboundEmailDelivery | OutboundLinkedinDelivery;

export const CHANNEL_AGENT: Record<OutreachChannel, "outbound-email" | "outbound-linkedin"> = {
  email: "outbound-email",
  linkedin: "outbound-linkedin",
};
export const PER_DELIVERY_AGENTS = new Set<string>(Object.values(CHANNEL_AGENT));

// ── Suppression ──────────────────────────────────────────────────────────────

export type BlockReason = "suppressed" | "not_interested" | "excluded" | "play_disabled" | "no_campaign";

export type BlockProspect = {
  status: string;
  excludedAt: Date | string | null;
  excludeUntil: Date | string | null;
};
export type BlockPlay = { enabled: boolean };

const toTime = (v: Date | string | null | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const t = v instanceof Date ? v.getTime() : new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
};

/**
 * Why this prospect must not be sent to right now, or null when it may.
 *
 *  - suppressed      status SUPPRESSED (bounced / unsubscribed — lib/webhooks/outbound-events.ts)
 *  - not_interested  status NOT_INTERESTED
 *  - excluded        excludedAt set with no end date, or excludeUntil still in the future. One
 *                    exception: an excludeUntil with NO excludedAt is the LinkedIn-only 90-day
 *                    cool-off a declined connection request sets ("the email sequence continues
 *                    unaffected"), so it blocks LinkedIn but not email. A prospect that no longer
 *                    exists in the workspace is also "excluded".
 *  - play_disabled   the prospect's play is switched off (or gone)
 *  - no_campaign     the staged delivery has no vendor campaign to add the lead to
 */
export function sendBlockReason(
  prospect: BlockProspect | null | undefined,
  play: BlockPlay | null | undefined,
  now: Date,
  opts: { channel?: OutreachChannel; campaignId?: string | null } = {},
): BlockReason | null {
  if (!prospect) return "excluded";
  if (prospect.status === "SUPPRESSED") return "suppressed";
  if (prospect.status === "NOT_INTERESTED") return "not_interested";
  const excludedAt = toTime(prospect.excludedAt);
  const until = toTime(prospect.excludeUntil);
  if (excludedAt !== null && until === null) return "excluded";
  if (until !== null && until > now.getTime()) {
    const linkedinOnlyCoolOff = excludedAt === null;
    if (!linkedinOnlyCoolOff || opts.channel !== "email") return "excluded";
  }
  if (!play || !play.enabled) return "play_disabled";
  if ("campaignId" in opts && !(opts.campaignId ?? "").trim()) return "no_campaign";
  return null;
}

// ── Reading / writing a run's deliveries ─────────────────────────────────────

/** `output.deliveries`, falling back to the pre-batch singular `output.delivery`. */
export function readDeliveries<D = AnyDelivery>(output: unknown): D[] {
  const o = (output && typeof output === "object" && !Array.isArray(output) ? output : {}) as Record<string, unknown>;
  if (Array.isArray(o.deliveries)) return o.deliveries as D[];
  if (o.delivery && typeof o.delivery === "object") return [o.delivery as D];
  return [];
}

/** Writes deliveries back the way on-approve.ts's hooks always have: `deliveries` plus the
 * back-compat `delivery` = deliveries[0]. */
export function writeDeliveries(output: unknown, deliveries: unknown[]): Record<string, unknown> {
  const o = (output && typeof output === "object" && !Array.isArray(output) ? output : {}) as Record<string, unknown>;
  return { ...o, deliveries, delivery: deliveries[0] };
}

/** What a run whose deliveries look like this should become: null while anything is still
 * staged or in flight; otherwise APPROVED if at least one was sent, else REJECTED. */
export function closedRunStatus(deliveries: Array<{ status: string }>): "APPROVED" | "REJECTED" | null {
  if (deliveries.length === 0) return null;
  if (deliveries.some((d) => d.status === "staged" || d.status === "activating")) return null;
  return deliveries.some((d) => d.status === "activated") ? "APPROVED" : "REJECTED";
}

const RANK: Record<string, number> = { staged: 0, activating: 1, rejected: 2, skipped: 2, activated: 3 };

/**
 * Merges a batch approval's result into the run's output as it is NOW. A per-delivery approval
 * that was already in flight when the batch claimed the run (the batch skips `activating`) may
 * have finished meanwhile; whichever record of a delivery is further along wins, so neither
 * write erases the other's record of a send.
 */
export function mergeDeliveryOutputs(current: unknown, result: Record<string, unknown>): Record<string, unknown> {
  const now = readDeliveries<{ prospectId: string; status: string }>(current);
  const next = readDeliveries<{ prospectId: string; status: string }>(result);
  if (next.length === 0) return result;
  const merged = next.map((d) => {
    const cur = now.find((c) => c.prospectId === d.prospectId);
    if (cur && (RANK[cur.status] ?? 0) > (RANK[d.status] ?? 0)) return cur;
    return d;
  });
  return writeDeliveries(result, merged);
}

// ── Batch activation (Marketing's Approve button) ────────────────────────────

/**
 * The batch loop on-approve.ts's outbound-email / outbound-linkedin hooks run, with the
 * suppression check added. Same abort-vs-continue rule as before: if nothing has been sent this
 * call, a failure throws (the run reverts to AWAITING_APPROVAL for a clean retry); after the first
 * real send, a failure is recorded on that delivery and the rest continue.
 *
 * Only `staged` deliveries are considered; every other status (activated, rejected, skipped, and
 * `activating` — another request's send in flight) passes through untouched. A blocked staged
 * delivery is never sent: it becomes `skipped` with `blockedReason`.
 */
export async function activateOutboundBatch<D extends AnyDelivery>(args: {
  deliveries: D[];
  blockFor: (d: D) => BlockReason | null;
  activate: (d: D) => Promise<D>;
  afterActivate: (d: D) => Promise<void>;
  decidedBy: string;
  now?: Date;
  label: string;
}): Promise<D[]> {
  const at = (args.now ?? new Date()).toISOString();
  const results: D[] = [];
  let anyActivatedThisCall = false;
  for (const delivery of args.deliveries) {
    if (delivery.status !== "staged") {
      results.push(delivery);
      continue;
    }
    const blocked = args.blockFor(delivery);
    if (blocked) {
      results.push({ ...delivery, status: "skipped", blockedReason: blocked, decidedBy: args.decidedBy, decidedAt: at });
      continue;
    }
    try {
      const activated = await args.activate(delivery);
      const record = { ...activated, decidedBy: args.decidedBy, decidedAt: at, edited: activated.edited ?? false } as D;
      delete (record as { error?: string }).error;
      results.push(record);
      anyActivatedThisCall = true;
      await args.afterActivate(activated);
    } catch (err) {
      if (!anyActivatedThisCall) throw err;
      results.push({ ...delivery, error: err instanceof Error ? err.message : String(err) });
      console.error(`[on-approve] ${args.label}: prospect ${delivery.prospectId} failed after other deliveries in this batch already sent:`, err);
    }
  }
  return results;
}

// ── Editable fields ──────────────────────────────────────────────────────────

export type FieldSpec = { key: string; label: string; maxLength: number; multiline: boolean };

export const EMAIL_FIELDS: FieldSpec[] = [
  { key: "pain_signal", label: "Pain signal", maxLength: 500, multiline: true },
  { key: "trigger", label: "Trigger", maxLength: 500, multiline: true },
  { key: "offer_angle", label: "Offer angle", maxLength: 500, multiline: true },
  { key: "company_context", label: "Company context", maxLength: 500, multiline: true },
  { key: "proof_point", label: "Proof point", maxLength: 500, multiline: true },
];

export const LINKEDIN_FIELDS: FieldSpec[] = [
  { key: "connectionNote", label: "Connection note", maxLength: 300, multiline: true },
  { key: "message1", label: "Message 1", maxLength: 1000, multiline: true },
  { key: "message2", label: "Message 2", maxLength: 1000, multiline: true },
];

export const fieldsFor = (channel: OutreachChannel) => (channel === "email" ? EMAIL_FIELDS : LINKEDIN_FIELDS);

/** Current value of each editable field on a delivery. */
export function deliveryFieldValues(channel: OutreachChannel, d: AnyDelivery): Record<string, string> {
  if (channel === "email") {
    const p = (d as OutboundEmailDelivery).personalization ?? {};
    return Object.fromEntries(EMAIL_FIELDS.map((f) => [f.key, typeof p[f.key] === "string" ? p[f.key] : ""]));
  }
  const l = d as OutboundLinkedinDelivery;
  return { connectionNote: l.connectionNote ?? "", message1: l.message1 ?? "", message2: l.message2 ?? "" };
}

/** Validates edits for a channel: known keys only, each trimmed and within its limit. */
export function validateEdits(
  channel: OutreachChannel,
  edits: Record<string, string> | undefined,
): { ok: true; edits: Record<string, string> } | { ok: false; error: string } {
  const out: Record<string, string> = {};
  if (!edits) return { ok: true, edits: out };
  const specs = fieldsFor(channel);
  for (const [key, raw] of Object.entries(edits)) {
    const spec = specs.find((s) => s.key === key);
    if (!spec) return { ok: false, error: `unknown field "${key}" for ${channel}` };
    if (typeof raw !== "string") return { ok: false, error: `field "${key}" must be a string` };
    const value = raw.trim();
    if (value.length > spec.maxLength) return { ok: false, error: `field "${key}" is over ${spec.maxLength} characters` };
    out[key] = value;
  }
  return { ok: true, edits: out };
}

/** Applies validated edits; `edited` is true only when a value actually changed. */
export function applyEdits<D extends AnyDelivery>(channel: OutreachChannel, d: D, edits: Record<string, string>): { delivery: D; edited: boolean } {
  const before = deliveryFieldValues(channel, d);
  const changed = Object.entries(edits).filter(([k, v]) => before[k] !== v);
  if (changed.length === 0) return { delivery: d, edited: false };
  if (channel === "email") {
    const e = d as OutboundEmailDelivery;
    return { delivery: { ...e, personalization: { ...e.personalization, ...Object.fromEntries(changed) } } as D, edited: true };
  }
  return { delivery: { ...d, ...Object.fromEntries(changed) } as D, edited: true };
}
