import type { KeyObject, CryptoKey } from "jose";
import { appUrl } from "@/lib/base-path";
import { AssertionError, spendJti } from "@/lib/auth/brigham-assertion";
import { salesdevServiceKey, verifySalesdevAssertion } from "@/lib/auth/salesdev-assertion";

/**
 * Marketing → SalesDeveloper (app.erp.io/sdr): outbound signals for the
 * organization's ranked account feed. Read-only.
 *
 *   GET /marketing/api/salesdev/signals?since=<ISO>&limit=<1..200, default 100>
 *   Authorization: ErpService <assertion>   (lib/auth/salesdev-assertion.ts)
 *
 * The workspace is the one mirroring the assertion's `sub` (Workspace.shellOrgId)
 * and every query is scoped to it; nothing in the request can widen that.
 *
 * Kinds, all from OutboundProspect (the only per-workspace outbound table):
 *  - marketing.prospect_scored   — the Strategist scored it (intelligence set).
 *    There is no scoredAt column, so occurredAt is the row's updatedAt; the
 *    externalId carries the score, so a re-score is a new signal and any other
 *    touch of the row re-sends the same id (idempotent on the consumer side).
 *  - marketing.prospect_replied  — emailRepliedAt / linkedInRepliedAt.
 *  - marketing.prospect_status   — interestedAt / meetingBookedAt.
 *    These timestamps are written only by verified Instantly/Aimfox webhook
 *    deliveries (lib/webhooks/outbound-events.ts), set once each.
 *
 * Simulation: until 65dedef (2026-09-17) Outbound Scout fell back to a
 * Claude-invented prospect list when Apollo wasn't connected, and the email /
 * LinkedIn delivery steps fabricated `instantly_…` / `aimfox_…` lead ids. Those
 * prospects carry no marker on the row, so every prospect CREATED before
 * SIMULATION_RETIRED_AT is excluded. Since then Scout refuses instead of
 * simulating and only persists live Apollo / SEC Form D sourcing.
 */

export const SIGNALS_PATH = "/api/salesdev/signals";
export const SIMULATION_RETIRED_AT = new Date("2026-09-18T00:00:00.000Z");
export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 200;

export type Signal = {
  externalId: string;
  kind: "marketing.prospect_scored" | "marketing.prospect_replied" | "marketing.prospect_status";
  title: string;
  occurredAt: string;
  domain: string | null;
  companyName: string | null;
  personEmail: string | null;
  personName: string | null;
  url: string | null;
  detail: Record<string, string | number | boolean | null>;
};

export type ProspectRow = {
  id: string;
  playId: string;
  firstName: string;
  lastName: string | null;
  email: string;
  company: string;
  companyDomain: string | null;
  score: number;
  channel: string;
  status: string;
  sourceSignal: unknown;
  createdAt: Date;
  updatedAt: Date;
  emailRepliedAt: Date | null;
  linkedInRepliedAt: Date | null;
  interestedAt: Date | null;
  meetingBookedAt: Date | null;
  play: { name: string };
};

/** The slice of the Prisma client this module uses — the route passes the real one. */
export type SignalsDb = {
  workspace: {
    findUnique(args: { where: { shellOrgId: string }; select: { id: true } }): Promise<{ id: string } | null>;
  };
  outboundProspect: {
    findMany(args: {
      where: Record<string, unknown>;
      orderBy: Record<string, "asc" | "desc">[];
      take: number;
      select: Record<string, unknown>;
    }): Promise<unknown[]>;
  };
};

const PROSPECT_SELECT = {
  id: true, playId: true, firstName: true, lastName: true, email: true, company: true, companyDomain: true,
  score: true, channel: true, status: true, sourceSignal: true, createdAt: true, updatedAt: true,
  emailRepliedAt: true, linkedInRepliedAt: true, interestedAt: true, meetingBookedAt: true,
  play: { select: { name: true } },
} as const;

const FREEMAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "hotmail.com", "outlook.com", "live.com", "msn.com",
  "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "yandex.com", "mail.com",
]);

export function normalizeDomain(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.trim().toLowerCase();
  d = d.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^[^@/]*@/, "");
  d = d.split(/[/?#:]/)[0].replace(/\.$/, "").replace(/^www\./, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) ? d : null;
}

/** The company's domain: its own, else the email's unless that's a freemail address. */
export function recipientDomain(companyDomain: string | null | undefined, email: string | null | undefined): string | null {
  const own = normalizeDomain(companyDomain);
  if (own) return own;
  const fromEmail = normalizeDomain((email ?? "").split("@")[1]);
  return fromEmail && !FREEMAIL.has(fromEmail) ? fromEmail : null;
}

function prospectDomain(p: ProspectRow): string | null {
  return recipientDomain(p.companyDomain, p.email);
}

const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const orNull = (s: string | null | undefined) => (s && s.trim() ? s.trim() : null);

export function sourceSignalLabel(v: unknown): { label: string | null; primary: string | null } {
  if (!v || typeof v !== "object" || Array.isArray(v)) return { label: null, primary: null };
  const o = v as { source?: unknown; primarySignal?: unknown };
  const label = o.source === "sec_form_d" ? "SEC Form D capital raise" : typeof o.source === "string" ? o.source : null;
  const primary = typeof o.primarySignal === "string" && o.primarySignal.trim() ? clip(o.primarySignal, 200) : null;
  return { label, primary };
}

function base(p: ProspectRow) {
  const name = [p.firstName, p.lastName].map((x) => (x ?? "").trim()).filter(Boolean).join(" ");
  return {
    domain: prospectDomain(p),
    companyName: orNull(p.company),
    personEmail: orNull(p.email)?.toLowerCase() ?? null,
    personName: name || null,
    url: appUrl("/outbound"),
  };
}

type Source = {
  field: "updatedAt" | "emailRepliedAt" | "linkedInRepliedAt" | "interestedAt" | "meetingBookedAt";
  extraWhere?: Record<string, unknown>;
  toSignal(p: ProspectRow): Signal;
};

function sources(jsonNotNull: unknown): Source[] {
  const play = (p: ProspectRow) => clip(p.play.name, 80);
  return [
    {
      field: "updatedAt",
      // Scored by the Strategist: it writes `intelligence` with the score. Scout-sourced rows that
      // were never scored have it NULL (and score 0).
      extraWhere: { intelligence: { not: jsonNotNull } },
      toSignal: (p) => {
        const sig = sourceSignalLabel(p.sourceSignal);
        return {
          externalId: `prospect:${p.id}:${p.score}`,
          kind: "marketing.prospect_scored",
          title: clip(`Outbound prospect scored ${p.score}: ${play(p)}`, 120),
          occurredAt: p.updatedAt.toISOString(),
          ...base(p),
          detail: { score: p.score, channel: p.channel, status: p.status, sourceSignal: sig.label, primarySignal: sig.primary, playId: p.playId },
        };
      },
    },
    ...(["emailRepliedAt", "linkedInRepliedAt"] as const).map((field): Source => {
      const channel = field === "emailRepliedAt" ? "email" : "linkedin";
      return {
        field,
        toSignal: (p) => ({
          externalId: `prospect:${p.id}:replied:${channel}`,
          kind: "marketing.prospect_replied",
          title: clip(`Outbound prospect replied by ${channel === "email" ? "email" : "LinkedIn"}: ${play(p)}`, 120),
          occurredAt: (p[field] as Date).toISOString(),
          ...base(p),
          detail: { channel, score: p.score, status: p.status, playId: p.playId },
        }),
      };
    }),
    ...([["interestedAt", "INTERESTED", "marked interested"], ["meetingBookedAt", "MEETING_BOOKED", "booked a meeting"]] as const).map(
      ([field, status, verb]): Source => ({
        field,
        toSignal: (p) => ({
          externalId: `prospect:${p.id}:status:${status.toLowerCase()}`,
          kind: "marketing.prospect_status",
          title: clip(`Outbound prospect ${verb}: ${play(p)}`, 120),
          occurredAt: (p[field] as Date).toISOString(),
          ...base(p),
          detail: { status, currentStatus: p.status, score: p.score, playId: p.playId },
        }),
      }),
    ),
  ];
}

/**
 * One page of signals for a workspace, strictly after `since`, oldest first.
 * `jsonNotNull` is Prisma.AnyNull (injected so this module needs no Prisma runtime).
 */
export async function loadSignals(
  db: SignalsDb,
  workspaceId: string,
  since: Date,
  limit: number,
  jsonNotNull: unknown,
): Promise<{ signals: Signal[]; next: string | null }> {
  const take = limit + 1;
  const batches = await Promise.all(
    sources(jsonNotNull).map(async (s) => {
      const rows = (await db.outboundProspect.findMany({
        where: {
          workspaceId,
          createdAt: { gte: SIMULATION_RETIRED_AT },
          [s.field]: { gt: since },
          ...s.extraWhere,
        },
        orderBy: [{ [s.field]: "asc" }, { id: "asc" }],
        take,
        select: PROSPECT_SELECT,
      })) as ProspectRow[];
      return rows.map((r) => s.toSignal(r));
    }),
  );
  const all = batches.flat().sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.externalId.localeCompare(b.externalId));

  if (all.length <= limit) return { signals: all, next: null };

  // Page is full. Paging is strictly-after `next`, so a page must never end part-way through
  // signals that share one timestamp — the rest would be skipped. Drop that trailing group (it
  // comes back on the next page), unless it is the whole page.
  let page = all.slice(0, limit);
  const edge = page[page.length - 1].occurredAt;
  if (all[limit].occurredAt === edge) {
    const trimmed = page.filter((s) => s.occurredAt !== edge);
    if (trimmed.length > 0) page = trimmed;
  }
  return { signals: page, next: page[page.length - 1].occurredAt };
}

export type SignalsRequest = { method: string; authorization: string | null; body: string; search: URLSearchParams };
export type SignalsResponse = { status: number; body: unknown };

/** The whole endpoint, free of Next and Prisma so it can be tested with a fake db. */
export async function handleSignalsRequest(
  req: SignalsRequest,
  deps: { db: SignalsDb; jsonNotNull: unknown; key?: () => Promise<CryptoKey | KeyObject>; now?: Date },
): Promise<SignalsResponse> {
  const auth = req.authorization ?? "";
  const token = auth.startsWith("ErpService ") ? auth.slice("ErpService ".length).trim() : "";
  if (!token) return { status: 401, body: { error: "unauthenticated" } };

  let v;
  try {
    v = await verifySalesdevAssertion(token, { method: req.method, path: SIGNALS_PATH, body: req.body }, await (deps.key ?? salesdevServiceKey)(), deps.now);
  } catch (err) {
    if (!(err instanceof AssertionError)) console.error("[salesdev signals] verify failed:", (err as Error).message);
    return { status: 401, body: { error: "unauthenticated" } };
  }
  if (!spendJti(v.jti, v.expiresAt)) return { status: 401, body: { error: "replayed" } };

  const sinceRaw = req.search.get("since");
  const since = sinceRaw ? new Date(sinceRaw) : new Date(0);
  if (Number.isNaN(since.getTime())) return { status: 400, body: { error: "invalid since" } };
  const limitRaw = req.search.get("limit");
  const limit = limitRaw === null ? DEFAULT_LIMIT : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) return { status: 400, body: { error: "invalid limit" } };

  const ws = await deps.db.workspace.findUnique({ where: { shellOrgId: v.shellOrgId }, select: { id: true } });
  if (!ws) return { status: 404, body: { error: "no_workspace", message: "This organization has no Marketing workspace." } };

  return { status: 200, body: await loadSignals(deps.db, ws.id, since, limit, deps.jsonNotNull) };
}
