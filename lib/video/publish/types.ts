/**
 * One adapter per platform. Each takes a stored file plus the target's copy and
 * puts it on the platform as far as that platform's API allows without going
 * public:
 *
 *   YOUTUBE    uploaded Private (the master, and the Shorts)        → DRAFTED
 *   FACEBOOK   Reel uploaded with video_state=DRAFT                  → DRAFTED
 *   TIKTOK     sent to the creator's inbox to finish in the app      → DRAFTED
 *   INSTAGRAM  the API has no drafts: the approved package waits in
 *              this app, and "Publish" posts it                      → READY_TO_POST / PUBLISHED
 *   TWITTER_X  no drafts either; same Publish step                   → READY_TO_POST / PUBLISHED
 *   LINKEDIN   company Page, no drafts; same Publish step            → READY_TO_POST / PUBLISHED
 *
 * Adapters never touch Prisma, so they run under test with a fake fetch.
 */
import type { StoredFile } from "../storage";

export type TargetCopy = {
  /** YouTube title; ignored elsewhere. */
  title: string;
  /** YouTube description, or the post caption everywhere else. */
  text: string;
  hashtags: string[];
};

export type DraftResult =
  | { status: "DRAFTED" | "PUBLISHED"; platformPostId: string; platformUrl: string | null; note?: string }
  | { status: "READY_TO_POST"; note: string };

export type AdapterDeps = {
  fetchImpl?: typeof fetch;
  /** Polling waits; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
};

export class PublishError extends Error {
  constructor(
    message: string,
    /** True when a person must fix something (reconnect, permission) before a retry can work. */
    readonly blocked = false,
  ) {
    super(message);
    this.name = "PublishError";
  }
}

export const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Caption with hashtags appended, de-duplicated against tags already in the text. */
export function captionWithTags(copy: TargetCopy, max: number): string {
  const tags = copy.hashtags
    .map((t) => (t.startsWith("#") ? t : `#${t}`))
    .filter((t) => !copy.text.toLowerCase().includes(t.toLowerCase()));
  const full = [copy.text.trim(), tags.join(" ")].filter(Boolean).join("\n\n");
  return full.length <= max ? full : full.slice(0, max - 1).trimEnd() + "…";
}

export async function readJson<T>(res: Response, what: string): Promise<T> {
  const text = await res.text();
  let body: unknown = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    /* not JSON — reported below */
  }
  if (!res.ok) {
    const err = (body as { error?: { message?: string } | string }).error;
    const msg = typeof err === "string" ? err : err?.message ?? text.slice(0, 300);
    throw new PublishError(`${what} failed (${res.status}): ${msg}`, res.status === 401 || res.status === 403);
  }
  return body as T;
}

export type { StoredFile };
