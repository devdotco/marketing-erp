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
    // "Ezra Allen Gould on LinkedIn: Hey LinkedIn friends…" (post page) or
    // "Seeking Marketing Agency | Robert Campbell posted on the topic | LinkedIn" (embed).
    const m = ogTitle.match(/^(.+?) on LinkedIn:/) ?? ogTitle.match(/(?:^|\|\s*)([^|]+?) posted on the topic/);
    if (m) out.author = m[1].trim();
  }

  // The embed card (linkedinEmbedUrls) has no JSON-LD: the text and the actor link are in the markup.
  if (!out.text) {
    const c = html.match(/data-test-id=["']main-feed-activity-embed-card__commentary["'][^>]*>([\s\S]*?)<\/p>/i);
    if (c) out.text = decodeEntities(c[1].replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")).trim() || undefined;
  }
  if (!out.authorUrl) {
    const a = html.match(/href=["'](https:\/\/[a-z]{2,3}\.linkedin\.com\/in\/[^"'?#]+)[^"']*["'][^>]*data-tracking-control-name=["']public_post_embed_feed-actor-name/i);
    if (a) out.authorUrl = a[1].replace(/^https:\/\/[a-z]{2,3}\./, "https://www.");
  }

  if (!out.text) {
    const d = meta(html, "og:description") ?? meta(html, "description");
    // A login/sign-up wall's description is LinkedIn's own pitch, not the post.
    if (d && !LINKEDIN_BOILERPLATE.test(d)) out.text = d;
  }

  return out;
}

/** LinkedIn's own marketing copy, which a login or sign-up wall carries in place of a post. */
const LINKEDIN_BOILERPLATE =
  /500 million\+ members|Manage your professional identity|Build and engage with your professional network|Join now to see|Sign in to (?:view|see)|LinkedIn: Log In or Sign Up/i;

/**
 * Logged-out LinkedIn post pages are sometimes swapped for a sign-up or login
 * wall (a redirect to /signup/cold-join, /authwall or /login, or a 200 with no
 * post in it). Seen from both datacenter and home IPs, on and off for the same post.
 */
export function isLinkedInWall(finalUrl: string, page: PostPage): boolean {
  if (/linkedin\.com\/(?:signup|authwall|login|uas\/login|checkpoint)/i.test(finalUrl)) return true;
  return !page.text;
}

/**
 * The public embed card for a post (linkedin.com/embed/feed/update/urn:li:…).
 * It is served without the login wall that the /posts/ page throws, and carries
 * the author, profile link and full text. The URN type has to match the id in
 * the URL (an activity id under urn:li:share 404s), so the URL's own type is
 * tried first. Deleted and connections-only posts 404 under every type.
 */
export function linkedinEmbedUrls(postUrl: string): string[] {
  const m = decodeURIComponent(postUrl).match(/(activity|share|ugcPost|ugcpost)[-:](\d{18,20})/);
  if (!m) return [];
  const own = m[1].toLowerCase() === "ugcpost" ? "ugcPost" : m[1];
  const types = [own, ...["activity", "ugcPost", "share"].filter((t) => t !== own)];
  return types.map((t) => `https://www.linkedin.com/embed/feed/update/urn:li:${t}:${m[2]}`);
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
