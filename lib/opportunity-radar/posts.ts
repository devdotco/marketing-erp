/**
 * Pure helpers for Opportunity Radar: turning a search hit into a stable key,
 * a post time and a poster, and reading a public post page.
 *
 * No network, no database — everything here is unit tested in
 * test/opportunity-radar.test.ts.
 */

export type Platform = "linkedin" | "reddit" | "web";

export interface PostRef {
  platform: Platform;
  /** Stable dedupe key, e.g. "li:7533927020129329152". */
  key: string;
  /** The URL with tracking parameters removed. */
  url: string;
  /** When the post was published, if it can be known from the URL alone. */
  postedAt?: Date;
  /** LinkedIn only: the poster's public profile slug ("ezra-allen-gould-6597724"). */
  authorSlug?: string;
}

/**
 * LinkedIn activity, share and ugcPost ids are 64-bit snowflakes whose top 41
 * bits are milliseconds since the Unix epoch. That gives a post's publish time
 * from its URL, without fetching anything — which is what lets the radar drop
 * a three-month-old post that Google only just indexed before spending a model
 * call on it.
 */
export function linkedinIdToDate(id: string): Date | undefined {
  if (!/^\d{18,20}$/.test(id)) return undefined;
  const ms = Number(BigInt(id) >> BigInt(22));
  // Sanity window: LinkedIn snowflakes start in 2015ish; reject anything absurd.
  if (ms < Date.UTC(2015, 0, 1) || ms > Date.UTC(2100, 0, 1)) return undefined;
  return new Date(ms);
}

const LI_ID = /(?:activity|share|ugcPost|ugcpost)[-:](\d{18,20})/;

export function parsePostUrl(raw: string): PostRef | undefined {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return undefined;
  }
  const host = u.hostname.replace(/^www\./, "").toLowerCase();
  const clean = `${u.protocol}//${u.hostname}${u.pathname}`;

  if (host.endsWith("linkedin.com")) {
    // Only individual posts. Profiles, company pages, jobs and Pulse articles
    // are not someone asking for help.
    const isPost = u.pathname.startsWith("/posts/") || u.pathname.startsWith("/feed/update/");
    if (!isPost) return undefined;
    const m = decodeURIComponent(u.pathname).match(LI_ID);
    if (!m) return undefined;
    const authorSlug = u.pathname.startsWith("/posts/")
      ? u.pathname.slice("/posts/".length).split("_")[0] || undefined
      : undefined;
    return {
      platform: "linkedin",
      key: `li:${m[1]}`,
      url: clean,
      postedAt: linkedinIdToDate(m[1]),
      authorSlug,
    };
  }

  if (host.endsWith("reddit.com")) {
    const m = u.pathname.match(/\/comments\/([a-z0-9]+)/i);
    if (!m) return undefined;
    return { platform: "reddit", key: `rd:${m[1].toLowerCase()}`, url: clean };
  }

  return { platform: "web", key: `web:${host}${u.pathname.replace(/\/$/, "")}`, url: clean };
}

/**
 * Serper's `date` field: "4 hours ago", "2 days ago", "Nov 29, 2026".
 * Returns undefined when it can't tell.
 */
export function parseRelativeDate(text: string | undefined, now = new Date()): Date | undefined {
  if (!text) return undefined;
  const rel = text.trim().match(/^(\d+)\s+(minute|min|hour|day|week|month)s?\s+ago$/i);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2].toLowerCase();
    const ms =
      unit.startsWith("min") ? 60_000 :
      unit === "hour" ? 3_600_000 :
      unit === "day" ? 86_400_000 :
      unit === "week" ? 7 * 86_400_000 :
      30 * 86_400_000;
    return new Date(now.getTime() - n * ms);
  }
  const abs = Date.parse(text);
  return Number.isNaN(abs) ? undefined : new Date(abs);
}

export interface PostPage {
  author?: string;
  authorUrl?: string;
  /** Headline, when the page carries one. */
  authorHeadline?: string;
  text?: string;
  commentCount?: number;
  datePublished?: string;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function meta(html: string, prop: string): string | undefined {
  const re = new RegExp(
    `<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']*)["']|<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${prop}["']`,
    "i",
  );
  const m = html.match(re);
  const v = m?.[1] ?? m?.[2];
  return v ? decodeEntities(v).trim() : undefined;
}

/**
 * Read the public (logged-out) view of a post. LinkedIn serves guests a page
 * with JSON-LD (`SocialMediaPosting`/`DiscussionForumPosting`) carrying the full
 * post text, the author and the comment count; og: tags are the fallback.
 */
export function parsePostPage(html: string): PostPage {
  const out: PostPage = {};

  for (const block of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown;
    try {
      data = JSON.parse(block[1]);
    } catch {
      continue;
    }
    const nodes = Array.isArray(data) ? data : [data];
    for (const node of nodes as Array<Record<string, unknown>>) {
      const graph = Array.isArray(node?.["@graph"]) ? (node["@graph"] as Array<Record<string, unknown>>) : [node];
      for (const n of graph) {
        const type = String(n?.["@type"] ?? "");
        if (!/SocialMediaPosting|DiscussionForumPosting|Article/i.test(type)) continue;
        const body = n["articleBody"] ?? n["text"];
        if (typeof body === "string" && !out.text) out.text = decodeEntities(body).trim();
        const author = n["author"] as Record<string, unknown> | undefined;
        if (author && typeof author === "object") {
          if (typeof author["name"] === "string") out.author ??= author["name"];
          if (typeof author["url"] === "string") out.authorUrl ??= author["url"];
        }
        if (typeof n["datePublished"] === "string") out.datePublished ??= n["datePublished"];
        if (typeof n["commentCount"] === "number") out.commentCount ??= n["commentCount"];
        const stats = n["interactionStatistic"];
        for (const s of (Array.isArray(stats) ? stats : stats ? [stats] : []) as Array<Record<string, unknown>>) {
          const t = String(s?.["interactionType"] ?? "");
          if (/Comment/i.test(t) && typeof s["userInteractionCount"] === "number") {
            out.commentCount ??= s["userInteractionCount"];
          }
        }
      }
    }
  }

  const ogTitle = meta(html, "og:title");
  if (!out.author && ogTitle) {
    // "Ezra Allen Gould on LinkedIn: Hey LinkedIn friends…"
    const m = ogTitle.match(/^(.+?) on LinkedIn:/);
    if (m) out.author = m[1].trim();
  }
  if (!out.text) out.text = meta(html, "og:description") ?? meta(html, "description");

  return out;
}

/**
 * One LinkedIn post has two ids (its "share" and its "activity"), minted within
 * a second of each other, and Google indexes either. Author + minute is the
 * same for both. Returns the post's own alias plus the neighbouring minutes, so
 * a pair that straddles a minute boundary still matches.
 */
export function aliasKeys(ref: PostRef): string[] {
  if (ref.platform !== "linkedin" || !ref.authorSlug || !ref.postedAt) return [];
  const minute = Math.floor(ref.postedAt.getTime() / 60_000);
  return [minute - 1, minute, minute + 1].map((m) => `li-author:${ref.authorSlug}:${m}`);
}

/** The single alias a post is stored under (the middle one of aliasKeys). */
export function ownAlias(ref: PostRef): string | undefined {
  return aliasKeys(ref)[1];
}

export function hoursSince(d: Date | undefined, now = new Date()): number | undefined {
  if (!d) return undefined;
  return Math.max(0, (now.getTime() - d.getTime()) / 3_600_000);
}

export function formatAge(hours: number | undefined): string {
  if (hours === undefined) return "age unknown";
  if (hours < 1) return "under an hour ago";
  if (hours < 48) return `${Math.round(hours)}h ago`;
  return `${Math.round(hours / 24)} days ago`;
}
