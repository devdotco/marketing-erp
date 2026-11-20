/**
 * The render queue.
 *
 * A second BullMQ queue on the SAME Redis the agent queue already uses, so
 * there is one broker and one place to look. The consumer is a separate
 * service: this app's image is node:20-alpine with openssl and nothing else —
 * lib/voice/mp3.ts is a pure-JS LAME port precisely to avoid a native binary —
 * so ffmpeg and a browser cannot live here.
 *
 * Enqueuing is therefore fire-and-forget by design. The render worker flips the
 * VideoProject to RENDERED when it finishes; nothing here waits.
 */
import { Queue } from "bullmq";
import { getRedisConnection } from "@/lib/queue";

export const VIDEO_RENDER_QUEUE = "video-renders";

export interface RenderJob {
  videoProjectId: string;
  workspaceId: string;
  routeKey: string;
  routeVersion: number;
}

let queue: Queue | null = null;

export function getVideoRenderQueue(): Queue {
  if (!queue) {
    queue = new Queue(VIDEO_RENDER_QUEUE, {
      connection: getRedisConnection(),
      defaultJobOptions: {
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 100 },
        // A render is minutes of CPU. Retrying a genuinely broken plan three
        // times just burns the box, so one retry for a transient fault only.
        attempts: 2,
        backoff: { type: "exponential", delay: 30_000 },
      },
    });
  }
  return queue;
}

/** Idempotent on the project id: a re-approved run re-uses the job rather than
 *  rendering the same video twice. */
export async function enqueueRender(job: RenderJob): Promise<void> {
  await getVideoRenderQueue().add("render", job, { jobId: job.videoProjectId });
}
