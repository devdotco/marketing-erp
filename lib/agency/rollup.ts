import { verifyAgencyAssertion, type AgencyVerificationKey } from "@/lib/auth/agency-assertion";

/**
 * Agency rollup — app.erp.io/agency → Marketing: one client workspace's numbers.
 *
 *   GET /marketing/api/agency/rollup?days=<1..90, default 30>
 *   Authorization: ErpAgency <jwt>   (lib/auth/agency-assertion.ts)
 *
 * The workspace is the one mirroring the token's `sub` (Workspace.shellOrgId);
 * nothing in the URL can name another. Counts only — never names, emails or text.
 *
 * Definitions (all scoped by workspaceId):
 *  - agent_runs              AgentRun created in the window.
 *  - runs_awaiting_approval  AgentRun with status AWAITING_APPROVAL now.
 *  - content_published       in the window, the sum of:
 *      · On-site Publisher runs COMPLETED (completedAt) — the CMS publish, the same
 *        definition Brigham's activity summary uses (app/api/brigham/activity);
 *      · SocialPost PUBLISHED (publishedAt) — LinkedIn / X;
 *      · video PublishTarget PUBLISHED (publishedAt) — DRAFTED uploads excluded;
 *      · Google Business Profile posts: local-seo-gbp runs whose output.gbpPublish
 *        has status "published", counted by its publishedAt. Blog Writer is not
 *        counted: it only ever sends a CMS draft.
 *  - failed_runs             AgentRun FAILED, created in the window.
 * Alerts: runs waiting for approval (warn), failed runs in the window (warn).
 */

export const ROLLUP_PATH = "/api/agency/rollup";
export const DEFAULT_DAYS = 30;
export const MAX_DAYS = 90;
/** GBP runs are read by run creation date first; a post approved later than this after the run was created is missed. */
const GBP_APPROVAL_LOOKBACK_MS = 30 * 86_400_000;

type Where = Record<string, unknown>;

/** The slice of the Prisma client this uses — the route passes the real one. */
export type RollupDb = {
  workspace: {
    findUnique(args: { where: { shellOrgId: string }; select: { id: true } }): Promise<{ id: string } | null>;
  };
  agentRun: {
    count(args: { where: Where }): Promise<number>;
    findMany(args: { where: Where; select: { output: true } }): Promise<{ output: unknown }[]>;
  };
  socialPost: { count(args: { where: Where }): Promise<number> };
  publishTarget: { count(args: { where: Where }): Promise<number> };
};

export type RollupStat = {
  key: string;
  label: string;
  value: number;
  format: "count" | "currency" | "percent";
  currency?: string;
  window: boolean;
};
export type RollupAlert = { key: string; label: string; severity: "warn" | "info" };
export type RollupBody = {
  module: "marketing";
  clientOrgId: string;
  provisioned: boolean;
  windowDays: number;
  generatedAt: string;
  stats: RollupStat[];
  alerts: RollupAlert[];
};

export function parseDays(raw: string | null): number | null {
  if (raw === null || raw === "") return DEFAULT_DAYS;
  if (!/^\d{1,3}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= MAX_DAYS ? n : null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function gbpPublishedAt(output: unknown): Date | null {
  if (!output || typeof output !== "object" || Array.isArray(output)) return null;
  const g = (output as { gbpPublish?: unknown }).gbpPublish;
  if (!g || typeof g !== "object") return null;
  const { status, publishedAt } = g as { status?: unknown; publishedAt?: unknown };
  if (status !== "published" || typeof publishedAt !== "string") return null;
  const d = new Date(publishedAt);
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function loadRollup(
  db: RollupDb,
  workspaceId: string,
  days: number,
  now: Date,
): Promise<{ stats: RollupStat[]; alerts: RollupAlert[] }> {
  const since = new Date(now.getTime() - days * 86_400_000);

  const [runs, awaiting, failed, cmsPublished, socialPublished, videoPublished, gbpRuns] = await Promise.all([
    db.agentRun.count({ where: { workspaceId, createdAt: { gte: since } } }),
    db.agentRun.count({ where: { workspaceId, status: "AWAITING_APPROVAL" } }),
    db.agentRun.count({ where: { workspaceId, status: "FAILED", createdAt: { gte: since } } }),
    db.agentRun.count({
      where: { workspaceId, status: "COMPLETED", agentConfig: { agentSlug: "on-site-publisher" }, completedAt: { gte: since } },
    }),
    db.socialPost.count({ where: { workspaceId, status: "PUBLISHED", publishedAt: { gte: since } } }),
    db.publishTarget.count({ where: { workspaceId, status: "PUBLISHED", publishedAt: { gte: since } } }),
    db.agentRun.findMany({
      where: {
        workspaceId,
        agentConfig: { agentSlug: "local-seo-gbp" },
        createdAt: { gte: new Date(since.getTime() - GBP_APPROVAL_LOOKBACK_MS) },
        output: { path: ["gbpPublish", "status"], equals: "published" },
      },
      select: { output: true },
    }),
  ]);
  const gbpPublished = gbpRuns.filter((r) => {
    const at = gbpPublishedAt(r.output);
    return at !== null && at >= since;
  }).length;
  const published = cmsPublished + socialPublished + videoPublished + gbpPublished;

  const stats: RollupStat[] = [
    { key: "content_published", label: "Content published", value: published, format: "count", window: true },
    { key: "runs_awaiting_approval", label: "Runs awaiting approval", value: awaiting, format: "count", window: false },
    { key: "agent_runs", label: "Agent runs", value: runs, format: "count", window: true },
    { key: "failed_runs", label: "Failed runs", value: failed, format: "count", window: true },
  ];
  const alerts: RollupAlert[] = [];
  if (awaiting > 0) {
    alerts.push({ key: "runs_awaiting_approval", label: `${plural(awaiting, "run", "runs")} waiting for approval`, severity: "warn" });
  }
  if (failed > 0) {
    alerts.push({ key: "failed_runs", label: `${plural(failed, "run", "runs")} failed in the last ${plural(days, "day", "days")}`, severity: "warn" });
  }
  return { stats, alerts };
}

export type RollupRequest = { method: string; authorization: string | null; search: URLSearchParams };
export type RollupResponse = { status: number; body: RollupBody | { error: string } };

/** The whole endpoint, free of Next and Prisma so it can be tested with a fake db. */
export async function handleRollupRequest(
  req: RollupRequest,
  deps: { db: RollupDb; key?: AgencyVerificationKey; issuer?: string; now?: Date },
): Promise<RollupResponse> {
  const auth = req.authorization ?? "";
  const token = auth.startsWith("ErpAgency ") ? auth.slice("ErpAgency ".length).trim() : "";
  if (!token) return { status: 401, body: { error: "unauthorized" } };

  let v;
  try {
    v = await verifyAgencyAssertion(token, { method: req.method, path: ROLLUP_PATH }, deps.key, { issuer: deps.issuer, now: deps.now });
  } catch (err) {
    // The reason stays in the log; the body never says why.
    console.warn("[agency rollup] refused:", (err as Error).message);
    return { status: 401, body: { error: "unauthorized" } };
  }

  const days = parseDays(req.search.get("days"));
  if (days === null) return { status: 400, body: { error: "days must be an integer from 1 to 90" } };

  const now = deps.now ?? new Date();
  const base = { module: "marketing" as const, clientOrgId: v.clientOrgId, windowDays: days, generatedAt: now.toISOString() };

  const ws = await deps.db.workspace.findUnique({ where: { shellOrgId: v.clientOrgId }, select: { id: true } });
  if (!ws) return { status: 200, body: { ...base, provisioned: false, stats: [], alerts: [] } };

  const { stats, alerts } = await loadRollup(deps.db, ws.id, days, now);
  return { status: 200, body: { ...base, provisioned: true, stats, alerts } };
}
