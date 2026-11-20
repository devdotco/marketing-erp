/**
 * Video pipeline chaining: Qualifier → Scene Planner → (approval) → Producer.
 *
 * Same shape and the same idempotency as the Outbound Engine's chaining: a
 * child run is created with the unique (parentRunId, agentConfigId) index doing
 * the work, so a retried worker job or a double-clicked approval hits a
 * constraint violation and is read as "already chained" rather than producing a
 * second video of the same article.
 *
 * Two call sites, for two different moments:
 *  - the worker, right after a Qualifier run completes (grading has no side
 *    effect, so it does not wait for a person);
 *  - the approve route, right after a Scene Planner run is approved — which is
 *    the whole point of that gate: rendering starts only once someone has read
 *    the script.
 *
 * Chaining only ever STAGES. It creates PENDING runs the normal queue picks up.
 * Nothing here renders, uploads or publishes.
 */
import { Prisma, type AgentRun, type AgentConfig } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { enqueueAgentRun } from "@/lib/queue";

type ChainResult = { agentSlug: string; runId?: string; skipped?: string };

/** Slugs whose chaining is evaluated at approval rather than at completion. */
export const VIDEO_POST_APPROVE_CHAIN = new Set(["video-scene-planner"]);

async function enqueueChild(
  parent: AgentRun & { agentConfig: AgentConfig },
  agentSlug: string,
  input: Record<string, unknown>,
): Promise<ChainResult> {
  const childConfig = await prisma.agentConfig.findUnique({
    where: { workspaceId_agentSlug: { workspaceId: parent.workspaceId, agentSlug } },
  });
  // An agent the workspace has not enabled is not an error: it is a choice to
  // run this step by hand.
  if (!childConfig || !childConfig.enabled) return { agentSlug, skipped: "agent not enabled" };

  try {
    const child = await prisma.agentRun.create({
      data: {
        workspaceId: parent.workspaceId,
        agentConfigId: childConfig.id,
        status: "PENDING",
        input: input as object,
        triggeredBy: `chain:${parent.agentConfig.agentSlug}`,
        parentRunId: parent.id,
      },
    });
    await enqueueAgentRun(child.id);
    return { agentSlug, runId: child.id };
  } catch (err) {
    // P2002 on (parentRunId, agentConfigId) means this parent already chained
    // this agent. That is the idempotency working, not a failure.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      return { agentSlug, skipped: "already chained" };
    }
    throw err;
  }
}

/** The article a run was about, taken from its own output rather than re-derived. */
function sourceUrlOf(run: AgentRun): string | null {
  const output = (run.output ?? {}) as Record<string, unknown>;
  const url = output.sourceUrl;
  return typeof url === "string" && url ? url : null;
}

export async function runVideoChaining(parent: AgentRun & { agentConfig: AgentConfig }): Promise<void> {
  const slug = parent.agentConfig.agentSlug;
  if (slug !== "video-qualifier" && slug !== "video-scene-planner") return;

  const sourceUrl = sourceUrlOf(parent);
  if (!sourceUrl) return;

  const results: ChainResult[] = [];

  if (slug === "video-qualifier") {
    const output = (parent.output ?? {}) as Record<string, unknown>;
    // A skipped article stops here. Chaining a planner onto a "skip" verdict
    // would quietly overrule the only agent whose job is to say no.
    if (output.promoted !== true) return;
    results.push(await enqueueChild(parent, "video-scene-planner", { sourceUrl }));
  } else {
    results.push(await enqueueChild(parent, "video-producer", { sourceUrl }));
  }

  if (results.length === 0) return;

  const output = (parent.output ?? {}) as Record<string, unknown>;
  await prisma.agentRun.update({
    where: { id: parent.id },
    data: { output: { ...output, chainedRuns: results } as object },
  });
}
