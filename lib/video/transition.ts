/**
 * Moving a VideoProject from one status to another, safely under concurrency.
 *
 * A compare-and-set: the UPDATE only matches while the row is still in the
 * status the caller read. Two approvals racing, or a worker that picked up a
 * job before someone re-planned the video, therefore cannot both win — the
 * loser gets a VideoConflictError instead of silently overwriting newer state.
 */
import type { Prisma, VideoStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { assertTransition } from "./state";

export class VideoConflictError extends Error {
  constructor(
    readonly projectId: string,
    readonly expected: VideoStatus,
  ) {
    super(`Video ${projectId} is no longer ${expected}; someone or something changed it first.`);
    this.name = "VideoConflictError";
  }
}

export async function transitionProject(
  projectId: string,
  from: VideoStatus,
  to: VideoStatus,
  data: Omit<Prisma.VideoProjectUpdateManyMutationInput, "status"> = {},
  tx: Prisma.TransactionClient = prisma,
): Promise<void> {
  assertTransition(from, to);
  const { count } = await tx.videoProject.updateMany({
    where: { id: projectId, status: from },
    data: { ...data, status: to },
  });
  if (count === 0) throw new VideoConflictError(projectId, from);
}

/**
 * Create the project for an article in status `to`, or move the existing one
 * there — refusing (VideoStateError) when the table does not allow it, so a
 * re-fired webhook cannot drag a rendered or published video back to the start.
 */
export async function upsertProjectByUrl(params: {
  workspaceId: string;
  sourceUrl: string;
  to: VideoStatus;
  create: Omit<Prisma.VideoProjectUncheckedCreateInput, "workspaceId" | "sourceUrl" | "status">;
  update?: Omit<Prisma.VideoProjectUpdateManyMutationInput, "status">;
}): Promise<{ id: string; created: boolean }> {
  const { workspaceId, sourceUrl, to } = params;
  const existing = await prisma.videoProject.findUnique({
    where: { workspaceId_sourceUrl: { workspaceId, sourceUrl } },
    select: { id: true, status: true },
  });
  if (!existing) {
    const row = await prisma.videoProject.create({
      data: { ...params.create, workspaceId, sourceUrl, status: to },
      select: { id: true },
    });
    return { id: row.id, created: true };
  }
  await transitionProject(existing.id, existing.status, to, params.update ?? {});
  return { id: existing.id, created: false };
}
