import type { KeyObject, CryptoKey } from "jose";
import { z } from "zod";
import { appUrl } from "@/lib/base-path";
import { AssertionError, spendJti } from "@/lib/auth/brigham-assertion";
import { salesdevServiceKey, verifySalesdevAssertion, type VerifiedSalesdevAssertion } from "@/lib/auth/salesdev-assertion";
import type { OutboundEmailDelivery } from "@/lib/agent-handlers/outbound-email-delivery";
import type { OutboundLinkedinDelivery } from "@/lib/agent-handlers/outbound-linkedin-delivery";
import { decideDelivery, type DecideDb, type DecideDeps } from "@/lib/outbound/decide-delivery";
import {
  CHANNEL_AGENT,
  deliveryFieldValues,
  fieldsFor,
  readDeliveries,
  sendBlockReason,
  type AnyDelivery,
  type BlockReason,
  type OutreachChannel,
} from "@/lib/outbound/deliveries";
import { recipientDomain, sourceSignalLabel, SIMULATION_RETIRED_AT } from "./signals";

/**
 * Marketing ↔ SalesDeveloper (app.erp.io/sdr): the Outreach review queue.
 *
 * Owner decision 2026-12-16: every outbound message is reviewed by a person before it goes out.
 * SalesDeveloper lists Marketing's staged Outbound Email / LinkedIn deliveries as drafts and sends
 * back one decision per draft; autonomous decisions (mode "autonomous") are accepted by this API
 * but it is SalesDeveloper that decides when to enable them, after a supervised review period.
 *
 *   GET  /marketing/api/salesdev/outreach/drafts?limit=<1..100, default 50>
 *        → { drafts: Draft[] }   every staged delivery, oldest run first
 *   POST /marketing/api/salesdev/outreach/drafts/{runId:prospectId:channel}/decision
 *        { decision: "approve"|"reject", fields?: {key: value}, reason?: ≤500, mode: "human"|"autonomous" }
 *        → { status: "sent"|"rejected"|"failed"|"blocked"|"already_decided", error?, edited, sentAt? }
 *   Authorization: ErpService <assertion>   (lib/auth/salesdev-assertion.ts; POST binds the body)
 *
 * Scoped to the workspace mirroring the assertion's `sub`; nothing in the request widens that.
 * Human decisions need the assertion's `act.email` and are recorded as `salesdev:<email>`;
 * autonomous ones as `salesdev:autonomous` and may not edit fields. "sent" means added to the
 * Instantly / Aimfox campaign (the vendor sends on its own schedule). Like signals, runs created
 * before SIMULATION_RETIRED_AT are never listed.
 */

export const DRAFTS_PATH = "/api/salesdev/outreach/drafts";
export const DEFAULT_DRAFTS_LIMIT = 50;
export const MAX_DRAFTS_LIMIT = 100;
const RUN_PAGE = 50;
const MAX_RUN_PAGES = 20;

export type DraftField = { key: string; label: string; value: string; maxLength: number; multiline: boolean };
export type Draft = {
  id: string;
  source: "marketing";
  kind: "prospect_email" | "prospect_linkedin";
  channel: OutreachChannel;
  createdAt: string;
  recipient: { name: string | null; email: string | null; company: string | null; domain: string | null; linkedInUrl: string | null };
  context: { reason: string | null; score: number | null; summary: string | null; blocked: BlockReason | null; playName: string | null; campaignName: string | null };
  fields: DraftField[];
  note: string;
  url: string;
};

type ListRun = { id: string; createdAt: Date; output: unknown; agentConfig: { agentSlug: string } };
type ListProspect = {
  id: string; firstName: string; lastName: string | null; email: string; company: string; companyDomain: string | null;
  linkedInUrl: string | null; score: number; status: string; excludedAt: Date | null; excludeUntil: Date | null;
  sourceSignal: unknown; intelligence: unknown; play: { name: string; enabled: boolean } | null;
};

/** The slice of the Prisma client these endpoints use — the routes pass the real one. */
export type OutreachDb = DecideDb & {
  workspace: {
    findUnique(args: { where: { shellOrgId: string }; select: { id: true } }): Promise<{ id: string } | null>;
  };
  agentRun: DecideDb["agentRun"] & {
    findMany(args: { where: Record<string, unknown>; orderBy: Record<string, "asc" | "desc">[]; skip: number; take: number; select: Record<string, unknown> }): Promise<unknown[]>;
  };
  outboundProspect: DecideDb["outboundProspect"] & {
    findMany(args: { where: Record<string, unknown>; select: Record<string, unknown> }): Promise<unknown[]>;
  };
};

const PROSPECT_SELECT = {
  id: true, firstName: true, lastName: true, email: true, company: true, companyDomain: true, linkedInUrl: true,
  score: true, status: true, excludedAt: true, excludeUntil: true, sourceSignal: true, intelligence: true,
  play: { select: { name: true, enabled: true } },
} as const;

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

function intelligenceOf(raw: unknown): { summary: string | null; primarySignal: string | null } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { summary: null, primarySignal: null };
  const o = raw as { intelligence?: Record<string, unknown>; scoring?: Record<string, unknown> };
  const i = (o.intelligence && typeof o.intelligence === "object" ? o.intelligence : {}) as Record<string, unknown>;
  const parts = [str(i.painHypothesis), str(i.companyContext)].filter(Boolean) as string[];
  const text = parts.length ? parts.join(" ") : str(o.scoring?.scoringRationale);
  return { summary: text ? clip(text, 400) : null, primarySignal: str(i.primarySignal) };
}

export function toDraft(run: ListRun, d: AnyDelivery, channel: OutreachChannel, p: ListProspect | undefined, now: Date): Draft {
  const email = channel === "email" ? (d as OutboundEmailDelivery).email : null;
  const linkedIn = channel === "linkedin" ? (d as OutboundLinkedinDelivery).linkedInUrl : null;
  const name = p ? [p.firstName, p.lastName].map((x) => (x ?? "").trim()).filter(Boolean).join(" ") : (d.firstName ?? "").trim();
  const sig = p ? sourceSignalLabel(p.sourceSignal) : { label: null, primary: null };
  const intel = p ? intelligenceOf(p.intelligence) : { summary: null, primarySignal: null };
  const values = deliveryFieldValues(channel, d);
  const campaignName = str(d.campaignName);
  return {
    id: `marketing:${run.id}:${d.prospectId}:${channel}`,
    source: "marketing",
    kind: channel === "email" ? "prospect_email" : "prospect_linkedin",
    channel,
    createdAt: run.createdAt.toISOString(),
    recipient: {
      name: name || null,
      email: (p?.email ?? email)?.trim().toLowerCase() || null,
      company: str(p?.company) ?? str(d.company),
      domain: recipientDomain(p?.companyDomain, p?.email ?? email),
      linkedInUrl: str(linkedIn) ?? str(p?.linkedInUrl),
    },
    context: {
      reason: sig.primary ?? intel.primarySignal ?? sig.label,
      score: p ? p.score : null,
      summary: intel.summary,
      blocked: sendBlockReason(p, p?.play, now, { channel, campaignId: d.campaignId }),
      playName: str(p?.play?.name),
      campaignName,
    },
    fields: fieldsFor(channel).map((f) => ({ key: f.key, label: f.label, value: values[f.key] ?? "", maxLength: f.maxLength, multiline: f.multiline })),
    note:
      channel === "email"
        ? `These fill the Instantly campaign “${campaignName ?? "unnamed"}” template; the subject and body are that template's.`
        : `Added to the Aimfox campaign “${campaignName ?? "unnamed"}”; Aimfox sends on its own schedule.`,
    url: appUrl(`/runs/${run.id}`),
  };
}

/** Every staged delivery of the workspace's AWAITING_APPROVAL outbound runs, oldest run first. */
export async function listDrafts(db: OutreachDb, workspaceId: string, limit: number, now = new Date()): Promise<Draft[]> {
  const slugToChannel = new Map<string, OutreachChannel>(Object.entries(CHANNEL_AGENT).map(([c, s]) => [s, c as OutreachChannel]));
  const picked: Array<{ run: ListRun; d: AnyDelivery; channel: OutreachChannel }> = [];
  for (let page = 0; page < MAX_RUN_PAGES && picked.length < limit; page++) {
    const runs = (await db.agentRun.findMany({
      where: {
        workspaceId,
        status: "AWAITING_APPROVAL",
        createdAt: { gte: SIMULATION_RETIRED_AT },
        agentConfig: { agentSlug: { in: [...slugToChannel.keys()] } },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      skip: page * RUN_PAGE,
      take: RUN_PAGE,
      select: { id: true, createdAt: true, output: true, agentConfig: { select: { agentSlug: true } } },
    })) as ListRun[];
    for (const run of runs) {
      const channel = slugToChannel.get(run.agentConfig.agentSlug);
      if (!channel) continue;
      for (const d of readDeliveries<AnyDelivery>(run.output)) {
        if (d.status === "staged" && typeof d.prospectId === "string" && picked.length < limit) picked.push({ run, d, channel });
      }
    }
    if (runs.length < RUN_PAGE) break;
  }
  const ids = [...new Set(picked.map((x) => x.d.prospectId))];
  const prospects = ids.length
    ? ((await db.outboundProspect.findMany({ where: { workspaceId, id: { in: ids } }, select: PROSPECT_SELECT })) as ListProspect[])
    : [];
  const byId = new Map(prospects.map((p) => [p.id, p]));
  return picked.map(({ run, d, channel }) => toDraft(run, d, channel, byId.get(d.prospectId), now));
}

// ── Request handling ─────────────────────────────────────────────────────────

export type OutreachResponse = { status: number; body: unknown };
export type KeyDep = { key?: () => Promise<CryptoKey | KeyObject>; now?: Date };

export async function authenticate(
  authorization: string | null,
  request: { method: string; path: string | string[]; body: string },
  deps: KeyDep,
): Promise<VerifiedSalesdevAssertion | OutreachResponse> {
  const auth = authorization ?? "";
  const token = auth.startsWith("ErpService ") ? auth.slice("ErpService ".length).trim() : "";
  if (!token) return { status: 401, body: { error: "unauthenticated" } };
  let v: VerifiedSalesdevAssertion;
  try {
    v = await verifySalesdevAssertion(token, request, await (deps.key ?? salesdevServiceKey)(), deps.now);
  } catch (err) {
    if (!(err instanceof AssertionError)) console.error("[salesdev outreach] verify failed:", (err as Error).message);
    return { status: 401, body: { error: "unauthenticated" } };
  }
  if (!spendJti(v.jti, v.expiresAt)) return { status: 401, body: { error: "replayed" } };
  return v;
}

export const isResponse = (x: unknown): x is OutreachResponse => !!x && typeof x === "object" && "status" in x && "body" in x;

export const NO_WORKSPACE = { status: 404, body: { error: "no_workspace", message: "This organization has no Marketing workspace." } };

export async function handleDraftsRequest(
  req: { authorization: string | null; search: URLSearchParams },
  deps: { db: OutreachDb } & KeyDep,
): Promise<OutreachResponse> {
  const v = await authenticate(req.authorization, { method: "GET", path: DRAFTS_PATH, body: "" }, deps);
  if (isResponse(v)) return v;

  const limitRaw = req.search.get("limit");
  const limit = limitRaw === null ? DEFAULT_DRAFTS_LIMIT : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_DRAFTS_LIMIT) return { status: 400, body: { error: "invalid limit" } };

  const ws = await deps.db.workspace.findUnique({ where: { shellOrgId: v.shellOrgId }, select: { id: true } });
  if (!ws) return NO_WORKSPACE;
  return { status: 200, body: { drafts: await listDrafts(deps.db, ws.id, limit, deps.now) } };
}

export const DecisionBodySchema = z
  .object({
    decision: z.enum(["approve", "reject"]),
    fields: z.record(z.string(), z.string()).optional(),
    reason: z.string().max(500).optional(),
    mode: z.enum(["human", "autonomous"]),
  })
  .strict();

/** `runId:prospectId:channel`, optionally with the draft id's `marketing:` prefix. */
export function parseDraftKey(raw: string): { runId: string; prospectId: string; channel: OutreachChannel } | null {
  const parts = raw.replace(/^marketing:/, "").split(":");
  if (parts.length !== 3) return null;
  const [runId, prospectId, channel] = parts;
  const ok = (s: string) => /^[A-Za-z0-9_-]{1,64}$/.test(s);
  if (!ok(runId) || !ok(prospectId) || (channel !== "email" && channel !== "linkedin")) return null;
  return { runId, prospectId, channel };
}

export const decisionPath = (id: string) => `${DRAFTS_PATH}/${id}/decision`;

export async function handleDecisionRequest(
  req: { authorization: string | null; id: string; body: string; requestPath?: string },
  deps: { db: OutreachDb; decide: Omit<DecideDeps, "db"> } & KeyDep,
): Promise<OutreachResponse> {
  // The signer may or may not percent-encode the id's colons; both spell this one endpoint.
  const paths = [...new Set([decisionPath(encodeURIComponent(req.id)), decisionPath(req.id), ...(req.requestPath ? [req.requestPath] : [])])];
  const v = await authenticate(req.authorization, { method: "POST", path: paths, body: req.body }, deps);
  if (isResponse(v)) return v;

  let json: unknown;
  try {
    json = JSON.parse(req.body);
  } catch {
    return { status: 400, body: { error: "invalid_body", message: "Body is not JSON." } };
  }
  const parsed = DecisionBodySchema.safeParse(json);
  if (!parsed.success) return { status: 400, body: { error: "invalid_body", message: parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") } };
  const body = parsed.data;

  let actor: string;
  if (body.mode === "autonomous") {
    if (body.fields && Object.keys(body.fields).length > 0) {
      return { status: 400, body: { error: "fields_not_allowed", message: "Autonomous decisions can't edit fields." } };
    }
    actor = "salesdev:autonomous";
  } else {
    if (!v.act?.email) return { status: 403, body: { error: "actor_required", message: "A human decision needs the acting person (act.email) in the assertion." } };
    actor = `salesdev:${v.act.email}`;
  }

  const ws = await deps.db.workspace.findUnique({ where: { shellOrgId: v.shellOrgId }, select: { id: true } });
  if (!ws) return NO_WORKSPACE;
  const key = parseDraftKey(req.id);
  if (!key) return { status: 404, body: { error: "not_found" } };

  const result = await decideDelivery(
    { workspaceId: ws.id, ...key, decision: body.decision, edits: body.decision === "approve" ? body.fields : undefined, reason: body.reason, actor },
    { ...deps.decide, db: deps.db },
  );
  switch (result.status) {
    case "not_found":
      return { status: 404, body: { error: "not_found" } };
    case "invalid":
      return { status: 400, body: { error: "invalid_fields", message: result.error } };
    default:
      return { status: 200, body: result };
  }
}
