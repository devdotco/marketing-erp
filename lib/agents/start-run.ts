import type { CreateAgentRunParams } from "@/lib/agents/create-run";

/**
 * Start a run of one agent for one workspace: resolve its AgentConfig, refuse if it's disabled,
 * then create + enqueue through lib/agents/create-run.ts.
 *
 * Pulled out of app/api/runs/route.ts's POST handler (which keeps the session, body and
 * workspace-access checks) so SalesDeveloper starting an outbound play
 * (app/api/salesdev/plays/[slug]/run) goes through the same agent-config gate and the same
 * creator. Whether a caller may start this run at all is still the caller's job.
 *
 * No Prisma import here on purpose — the route passes the real client and creator — so the
 * behavior is testable without a database (test/salesdev-plays.test.ts).
 */

export type StartRunDb = {
  agentConfig: {
    findUnique(args: { where: { workspaceId_agentSlug: { workspaceId: string; agentSlug: string } } }): Promise<{ id: string; enabled: boolean } | null>;
    create(args: { data: { workspaceId: string; agentSlug: string; enabled: true } }): Promise<{ id: string; enabled: boolean }>;
  };
};

export type StartRunDeps = {
  db: StartRunDb;
  createRun: (params: CreateAgentRunParams) => Promise<{ id: string }>;
};

export type StartRunParams = {
  workspaceId: string;
  agentSlug: string;
  input?: Record<string, unknown>;
  triggeredBy: string | null;
  /** "create" (POST /api/runs, unchanged behavior): an agent with no AgentConfig yet gets one,
   * enabled. "refuse": no AgentConfig counts as not enabled — the Marketing UI only shows "Run now"
   * for an enabled agent, so a service caller must not switch one on by starting it. */
  missingConfig: "create" | "refuse";
};

export type StartRunResult =
  | { ok: true; runId: string; agentConfigId: string }
  | { ok: false; reason: "agent_disabled" };

/** The exact refusal POST /api/runs has always returned for a disabled agent. */
export const AGENT_DISABLED_MESSAGE = "Agent is not enabled for this workspace";

export async function startAgentRun(params: StartRunParams, deps: StartRunDeps): Promise<StartRunResult> {
  const { workspaceId, agentSlug, input, triggeredBy } = params;

  let agentConfig = await deps.db.agentConfig.findUnique({
    where: { workspaceId_agentSlug: { workspaceId, agentSlug } },
  });

  if (!agentConfig) {
    if (params.missingConfig === "refuse") return { ok: false, reason: "agent_disabled" };
    agentConfig = await deps.db.agentConfig.create({
      data: { workspaceId, agentSlug, enabled: true },
    });
  }

  if (!agentConfig.enabled) return { ok: false, reason: "agent_disabled" };

  const run = await deps.createRun({
    workspaceId,
    agentConfigId: agentConfig.id,
    input,
    triggeredBy,
  });
  return { ok: true, runId: run.id, agentConfigId: agentConfig.id };
}
