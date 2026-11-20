import type { AgentHandler } from "./index";
import { prisma } from "@/lib/prisma";
import { resolveInputs, str } from "@/lib/agents/inputs";
import { AgentInputError } from "@/lib/ai/errors";
import { enqueueRender } from "@/lib/video/queue";

/**
 * Hands an approved plan to the render worker.
 *
 * Spends nothing on models — it is a hand-off, and it is deliberately not a
 * stub that fabricates a video. A pipeline that reports success without
 * rendering anything is worse than one that says plainly that the renderer is
 * not connected yet.
 *
 * Returns as soon as the job is queued. The render worker owns the work from
 * there and flips the project to RENDERED when it has a master, a thumbnail
 * and captions in R2.
 */
export const videoProducerHandler: AgentHandler = async (run, updateStatus) => {
  await updateStatus("RUNNING");

  const { workspaceId } = run.agentConfig;
  const config = resolveInputs(run);
  const sourceUrl = str(config, "sourceUrl");

  const project = sourceUrl
    ? await prisma.videoProject.findUnique({ where: { workspaceId_sourceUrl: { workspaceId, sourceUrl } } })
    : null;

  if (!project) {
    throw new AgentInputError(
      "No planned video was found for that article.",
      "Run the Video Scene Planner first and approve its plan.",
      "video_producer_no_project",
    );
  }
  if (project.status !== "PLANNED") {
    throw new AgentInputError(
      `That video is ${project.status.toLowerCase()}, not planned.`,
      "Only an approved plan can be rendered. Re-plan it if the article has changed.",
      "video_producer_wrong_status",
    );
  }
  if (!project.plan || !project.routeId || project.routeVersion == null) {
    throw new AgentInputError(
      "That video has no scene plan attached.",
      "Re-run the Video Scene Planner for this article.",
      "video_producer_no_plan",
    );
  }

  await enqueueRender({
    videoProjectId: project.id,
    workspaceId,
    routeKey: project.routeId,
    routeVersion: project.routeVersion,
  });

  await prisma.videoProject.update({
    where: { id: project.id },
    data: { status: "RENDERING", runId: run.id },
  });

  return {
    output: {
      videoProjectId: project.id,
      status: "RENDERING",
      route: `${project.routeId} v${project.routeVersion}`,
      note: "Queued for the render worker. It will appear for approval once the master, thumbnail and captions are in R2.",
    },
    costUsd: 0,
  };
};
