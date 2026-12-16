import { z } from "zod";
import { appUrl } from "@/lib/base-path";
import { AGENT_META } from "@/lib/agent-metadata";
import { parsePlayConfig, parseSourcingMode, type OutboundPlayConfig } from "@/lib/agent-handlers/outbound-play-config";
import { buildRunFormValues, coerceRunFormValues } from "@/lib/agents/run-form";
import { startAgentRun, type StartRunDb, type StartRunDeps } from "@/lib/agents/start-run";
import { readDeliveries, type AnyDelivery } from "@/lib/outbound/deliveries";
import { authenticate, isResponse, NO_WORKSPACE, type KeyDep, type OutreachResponse } from "./outreach";
import { SIMULATION_RETIRED_AT } from "./signals";

/**
 * Marketing ↔ SalesDeveloper (app.erp.io/sdr): the workspace's Outbound Engine plays.
 *
 *   GET  /marketing/api/salesdev/plays                → { plays: PlaySummary[] }   read-only
 *   POST /marketing/api/salesdev/plays/{slug}/run     {} | { note?: ≤200 chars }
 *        → 202 { runId, status: "PENDING", url }
 *   Authorization: ErpService <assertion>   (lib/auth/salesdev-assertion.ts; POST binds the body)
 *
 * Starting a play starts ONE Outbound Scout run, built exactly as the Scout's Run modal builds it
 * (lib/agents/run-form.ts over the same AgentConfig.config and AGENT_META inputs, with the play
 * picked as `playSlug`), through the same agent-config gate and creator as POST /api/runs
 * (lib/agents/start-run.ts). It spends Apollo / SEC sourcing exactly as that run would from the UI.
 * Nothing here sends: Scout sources, chaining (if the play has autoAdvance) runs the Strategist and
 * the Email / LinkedIn agents, and those only ever STAGE deliveries for the per-delivery review
 * queue (lib/salesdev/outreach.ts, lib/outbound/decide-delivery.ts).
 *
 * A start needs the acting person (`act.email`) and is recorded as `salesdev:<email>` in
 * AgentRun.triggeredBy; there is no autonomous start. Refusals: 404 unknown_play, 409
 * play_disabled / no_channel / agent_disabled / already_running / too_soon.
 *
 * One start at a time per play: the checks and the create are serialized per workspace+play in
 * this process. Like the assertion's single-use jti (brigham-assertion.ts `spendJti`), that
 * assumes Marketing runs as one instance.
 */

export const PLAYS_PATH = "/api/salesdev/plays";
export const playRunPath = (slug: string) => `${PLAYS_PATH}/${slug}/run`;

export const SCOUT_SLUG = "outbound-scout";
/** The agents whose runs belong to one play (their input carries `playSlug`). */
export const PLAY_AGENT_SLUGS = ["outbound-scout", "outbound-strategist", "outbound-email", "outbound-linkedin"] as const;
const REVIEW_AGENT_SLUGS = new Set(["outbound-email", "outbound-linkedin"]);
export const IN_FLIGHT_STATUSES = ["PENDING", "RUNNING", "AWAITING_APPROVAL"] as const;
export const START_COOLDOWN_MS = 10 * 60 * 1000;

export type PlaySource = "apollo" | "capital_raise";
export type PlaySummary = {
  slug: string;
  name: string;
  enabled: boolean;
  channels: {
    email: { campaignName: string | null; connected: boolean };
    linkedin: { campaignName: string | null; connected: boolean };
  };
  autoAdvance: boolean;
  dailySourcingCap: number;
  source: PlaySource;
  lastRun: { id: string; agent: string; status: string; createdAt: string } | null;
  inFlight: number;
  awaitingReview: number;
  prospects: { total: number; inSequence: number; replied: number; meetingBooked: number };
  url: string;
};

type PlayRow = { id: string; slug: string; name: string; enabled: boolean; config: unknown };
type RunRow = { id: string; status: string; createdAt: Date; input: unknown; output?: unknown; agentConfig: { agentSlug: string; config: unknown } };

/** The slice of the Prisma client these endpoints use — the routes pass the real one. */
export type PlaysDb = StartRunDb & {
  workspace: {
    findUnique(args: { where: { shellOrgId: string }; select: { id: true } }): Promise<{ id: string } | null>;
  };
  outboundPlay: {
    findMany(args: { where: { workspaceId: string }; orderBy: { createdAt: "asc" }; select: Record<string, true> }): Promise<unknown[]>;
    findUnique(args: { where: { workspaceId_slug: { workspaceId: string; slug: string } }; select: Record<string, true> }): Promise<unknown | null>;
  };
  integration: {
    findMany(args: { where: { workspaceId: string; provider: { in: string[] } }; select: { provider: true } }): Promise<Array<{ provider: string }>>;
  };
  agentRun: {
    findMany(args: { where: Record<string, unknown>; orderBy?: Record<string, "asc" | "desc">; select: Record<string, unknown> }): Promise<unknown[]>;
    findFirst(args: { where: Record<string, unknown>; orderBy: Record<string, "asc" | "desc">; select: Record<string, unknown> }): Promise<unknown | null>;
  };
  outboundProspect: {
    groupBy(args: { by: ["playId", "status"]; where: { workspaceId: string }; _count: { _all: true } }): Promise<unknown[]>;
    findMany(args: { where: { workspaceId: string; id: { in: string[] } }; select: { id: true; playId: true } }): Promise<unknown[]>;
  };
};

const PLAY_SELECT = { id: true, slug: true, name: true, enabled: true, config: true } as const;
const RUN_SELECT = { id: true, status: true, createdAt: true, input: true, agentConfig: { select: { agentSlug: true, config: true } } } as const;

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** The play a run works on, resolved the way the outbound handlers resolve it (lib/agents/inputs.ts:
 * this run's input first, then the agent's saved config). */
export function runPlaySlug(run: { input: unknown; agentConfig: { config: unknown } }): string | null {
  return str(obj(run.input).playSlug) ?? str(obj(run.agentConfig.config).playSlug);
}

/** A channel counts as connected when the play names a campaign for it AND the workspace has that
 * vendor connected — the two things outbound-email.ts / outbound-linkedin.ts need before staging. */
export function playChannels(config: OutboundPlayConfig, providers: Set<string>): PlaySummary["channels"] {
  const email = str(config.instantlyCampaignName) ?? str(config.instantlyCampaignId);
  const linkedin = str(config.aimfoxCampaignName) ?? str(config.aimfoxCampaignId);
  return {
    email: { campaignName: email, connected: !!email && providers.has("INSTANTLY") },
    linkedin: { campaignName: linkedin, connected: !!linkedin && providers.has("AIMFOX") },
  };
}

/**
 * The Scout run input a person gets from the Outbound Scout's Run modal with this play picked:
 * the modal's own value-building and coercion (lib/agents/run-form.ts) over the Scout's declared
 * inputs and the workspace's saved Scout config, then serialized as the modal's fetch does
 * (JSON.stringify drops an `undefined` number field).
 */
export function buildScoutPlayInput(savedScoutConfig: unknown, playSlug: string): Record<string, unknown> {
  const inputs = AGENT_META[SCOUT_SLUG]?.inputs ?? [];
  const values = buildRunFormValues(inputs, obj(savedScoutConfig));
  values.playSlug = playSlug;
  return JSON.parse(JSON.stringify(coerceRunFormValues(inputs, values))) as Record<string, unknown>;
}

export function playSource(savedScoutConfig: unknown): PlaySource {
  return parseSourcingMode(buildScoutPlayInput(savedScoutConfig, "_").sourcingMode) === "capital_raise" ? "capital_raise" : "apollo";
}

const playUrl = () => appUrl("/outbound");

export async function listPlays(db: PlaysDb, workspaceId: string): Promise<PlaySummary[]> {
  const [playsRaw, integrations, scoutConfig, inFlightRaw, countsRaw] = await Promise.all([
    db.outboundPlay.findMany({ where: { workspaceId }, orderBy: { createdAt: "asc" }, select: PLAY_SELECT }),
    db.integration.findMany({ where: { workspaceId, provider: { in: ["INSTANTLY", "AIMFOX"] } }, select: { provider: true } }),
    db.agentConfig.findUnique({ where: { workspaceId_agentSlug: { workspaceId, agentSlug: SCOUT_SLUG } } }),
    db.agentRun.findMany({
      where: { workspaceId, status: { in: [...IN_FLIGHT_STATUSES] }, agentConfig: { agentSlug: { in: [...PLAY_AGENT_SLUGS] } } },
      select: { ...RUN_SELECT, output: true },
    }),
    db.outboundProspect.groupBy({ by: ["playId", "status"], where: { workspaceId }, _count: { _all: true } }),
  ]);
  const plays = playsRaw as PlayRow[];
  const providers = new Set(integrations.map((i) => i.provider));
  const source = playSource((scoutConfig as { config?: unknown } | null)?.config);
  const inFlightRuns = inFlightRaw as RunRow[];
  const counts = countsRaw as Array<{ playId: string; status: string; _count: { _all: number } }>;

  // In-flight runs per play.
  const inFlight = new Map<string, number>();
  for (const r of inFlightRuns) {
    const slug = runPlaySlug(r);
    if (slug) inFlight.set(slug, (inFlight.get(slug) ?? 0) + 1);
  }

  // Staged deliveries per play — the same set the Outreach queue lists (AWAITING_APPROVAL Email /
  // LinkedIn runs since SIMULATION_RETIRED_AT), attributed by the prospect's own play.
  const staged: string[] = [];
  for (const r of inFlightRuns) {
    if (r.status !== "AWAITING_APPROVAL" || !REVIEW_AGENT_SLUGS.has(r.agentConfig.agentSlug)) continue;
    if (new Date(r.createdAt) < SIMULATION_RETIRED_AT) continue;
    for (const d of readDeliveries<AnyDelivery>(r.output)) {
      if (d.status === "staged" && typeof d.prospectId === "string") staged.push(d.prospectId);
    }
  }
  const prospectPlay = new Map<string, string>();
  const ids = [...new Set(staged)];
  if (ids.length) {
    const rows = (await db.outboundProspect.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true, playId: true } })) as Array<{ id: string; playId: string }>;
    for (const p of rows) prospectPlay.set(p.id, p.playId);
  }
  const awaiting = new Map<string, number>();
  for (const pid of staged) {
    const playId = prospectPlay.get(pid);
    if (playId) awaiting.set(playId, (awaiting.get(playId) ?? 0) + 1);
  }

  const lastRuns = await Promise.all(
    plays.map(
      (p) =>
        db.agentRun.findFirst({
          where: { workspaceId, agentConfig: { agentSlug: { in: [...PLAY_AGENT_SLUGS] } }, input: { path: ["playSlug"], equals: p.slug } },
          orderBy: { createdAt: "desc" },
          select: RUN_SELECT,
        }) as Promise<RunRow | null>,
    ),
  );

  // Counted by current status, as the Outbound Engine page (/outbound) counts them.
  const count = (playId: string, status?: string) =>
    counts.filter((c) => c.playId === playId && (!status || c.status === status)).reduce((n, c) => n + c._count._all, 0);

  return plays.map((p, i) => {
    const config = parsePlayConfig(p.config);
    const last = lastRuns[i];
    return {
      slug: p.slug,
      name: p.name,
      enabled: p.enabled,
      channels: playChannels(config, providers),
      autoAdvance: config.autoAdvance,
      dailySourcingCap: config.dailySourcingCap,
      source,
      lastRun: last ? { id: last.id, agent: last.agentConfig.agentSlug, status: last.status, createdAt: new Date(last.createdAt).toISOString() } : null,
      inFlight: inFlight.get(p.slug) ?? 0,
      awaitingReview: awaiting.get(p.id) ?? 0,
      prospects: { total: count(p.id), inSequence: count(p.id, "IN_SEQUENCE"), replied: count(p.id, "REPLIED"), meetingBooked: count(p.id, "MEETING_BOOKED") },
      url: playUrl(),
    };
  });
}

// ── Request handling ─────────────────────────────────────────────────────────

export async function handlePlaysRequest(
  req: { authorization: string | null },
  deps: { db: PlaysDb } & KeyDep,
): Promise<OutreachResponse> {
  const v = await authenticate(req.authorization, { method: "GET", path: PLAYS_PATH, body: "" }, deps);
  if (isResponse(v)) return v;
  const ws = await deps.db.workspace.findUnique({ where: { shellOrgId: v.shellOrgId }, select: { id: true } });
  if (!ws) return NO_WORKSPACE;
  return { status: 200, body: { plays: await listPlays(deps.db, ws.id) } };
}

export const StartPlayBodySchema = z.object({ note: z.string().max(200).optional() }).strict();

const SLUG_RE = /^[A-Za-z0-9_-]{1,100}$/;

// Serializes check-then-create per workspace+play within this process (see the header).
const startLocks = new Map<string, Promise<unknown>>();
async function withStartLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = startLocks.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(fn);
  startLocks.set(key, next);
  try {
    return await next;
  } finally {
    if (startLocks.get(key) === next) startLocks.delete(key);
  }
}

export async function handleStartPlayRequest(
  req: { authorization: string | null; slug: string; body: string; requestPath?: string },
  deps: { db: PlaysDb; createRun: StartRunDeps["createRun"] } & KeyDep,
): Promise<OutreachResponse> {
  const paths = [...new Set([playRunPath(encodeURIComponent(req.slug)), playRunPath(req.slug), ...(req.requestPath ? [req.requestPath] : [])])];
  const v = await authenticate(req.authorization, { method: "POST", path: paths, body: req.body }, deps);
  if (isResponse(v)) return v;

  let json: unknown = {};
  if (req.body.trim()) {
    try {
      json = JSON.parse(req.body);
    } catch {
      return { status: 400, body: { error: "invalid_body", message: "Body is not JSON." } };
    }
  }
  const parsed = StartPlayBodySchema.safeParse(json);
  if (!parsed.success) return { status: 400, body: { error: "invalid_body", message: parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ") } };

  if (!v.act?.email) return { status: 403, body: { error: "actor_required", message: "Starting a play needs the acting person (act.email) in the assertion." } };
  const actor = `salesdev:${v.act.email}`;

  const ws = await deps.db.workspace.findUnique({ where: { shellOrgId: v.shellOrgId }, select: { id: true } });
  if (!ws) return NO_WORKSPACE;
  const workspaceId = ws.id;

  const unknown = { status: 404, body: { error: "unknown_play", message: `No outbound play "${req.slug}" in this workspace.` } };
  if (!SLUG_RE.test(req.slug)) return unknown;
  const play = (await deps.db.outboundPlay.findUnique({ where: { workspaceId_slug: { workspaceId, slug: req.slug } }, select: PLAY_SELECT })) as PlayRow | null;
  if (!play) return unknown;
  if (!play.enabled) return { status: 409, body: { error: "play_disabled", message: `The "${play.name}" play is disabled. Enable it on the Outbound Engine page.` } };

  const integrations = await deps.db.integration.findMany({ where: { workspaceId, provider: { in: ["INSTANTLY", "AIMFOX"] } }, select: { provider: true } });
  const channels = playChannels(parsePlayConfig(play.config), new Set(integrations.map((i) => i.provider)));
  if (!channels.email.connected && !channels.linkedin.connected) {
    return { status: 409, body: { error: "no_channel", message: `The "${play.name}" play has no connected Instantly or Aimfox campaign, so nothing it sources could be reached.` } };
  }

  return withStartLock(`${workspaceId}:${play.slug}`, async (): Promise<OutreachResponse> => {
    const scoutConfig = await deps.db.agentConfig.findUnique({ where: { workspaceId_agentSlug: { workspaceId, agentSlug: SCOUT_SLUG } } });
    const agentDisabled = { status: 409, body: { error: "agent_disabled", message: "Outbound Scout is not enabled for this workspace." } };
    if (!scoutConfig?.enabled) return agentDisabled;
    const savedConfig = (scoutConfig as { config?: unknown }).config;

    const now = deps.now ?? new Date();
    const since = new Date(now.getTime() - START_COOLDOWN_MS);
    const scoutRuns = ((await deps.db.agentRun.findMany({
      where: {
        workspaceId,
        agentConfig: { agentSlug: SCOUT_SLUG },
        OR: [{ status: { in: [...IN_FLIGHT_STATUSES] } }, { createdAt: { gte: since } }],
      },
      orderBy: { createdAt: "desc" },
      select: RUN_SELECT,
    })) as RunRow[]).filter((r) => runPlaySlug(r) === play.slug);

    const running = scoutRuns.find((r) => (IN_FLIGHT_STATUSES as readonly string[]).includes(r.status));
    if (running) {
      return { status: 409, body: { error: "already_running", message: `A Scout run for "${play.name}" is already ${running.status.toLowerCase()}.`, runId: running.id, url: appUrl(`/runs/${running.id}`) } };
    }
    const recent = scoutRuns.find((r) => new Date(r.createdAt) >= since);
    if (recent) {
      const retryAfterSeconds = Math.max(1, Math.ceil((new Date(recent.createdAt).getTime() + START_COOLDOWN_MS - now.getTime()) / 1000));
      return { status: 409, body: { error: "too_soon", message: `"${play.name}" was started less than 10 minutes ago.`, retryAfterSeconds } };
    }

    const input = buildScoutPlayInput(savedConfig, play.slug);
    if (parsed.data.note) input.note = parsed.data.note;
    const started = await startAgentRun(
      { workspaceId, agentSlug: SCOUT_SLUG, input, triggeredBy: actor, missingConfig: "refuse" },
      { db: deps.db, createRun: deps.createRun },
    );
    if (!started.ok) return agentDisabled;
    return { status: 202, body: { runId: started.runId, status: "PENDING", url: appUrl(`/runs/${started.runId}`) } };
  });
}
