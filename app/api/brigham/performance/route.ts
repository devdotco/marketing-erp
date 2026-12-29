import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { decryptCredentials } from "@/lib/crypto";
import { AssertionError, brighamServiceKey, spendJti, verifyBrighamAssertion } from "@/lib/auth/brigham-assertion";
import { googleCredentials, type GoogleCredentials } from "@/lib/integrations/google";
import { GOOGLE_RESOURCES } from "@/lib/integrations/google-resources";
import { AgentInputError } from "@/lib/ai/errors";
import { BREAKDOWNS, PROVIDERS, SOURCE_NAMES, comparedWith, daysIn, addDays, defaultEnd, isDay, report, type Source } from "@/lib/performance/report";
import { matchSites, siteName, type Site } from "@/lib/performance/sites";

/**
 * Brigham → Marketing: Search Console, Analytics and Google Ads numbers, read
 * live from Google through the connections saved on the Integrations page.
 *
 * Authenticated by a signed Brigham assertion (aud=marketing), never a session.
 * The person sees every workspace they are a member of, whichever organization
 * they asked from, and nothing else: their agents already report these numbers
 * to every member. In each workspace only the ONE property its admin chose is
 * read, never the rest of what the connected Google login can reach. Read-only;
 * no credential is ever returned.
 */
export const maxDuration = 30;

const PATH = "/api/brigham/performance";
const MAX_DAYS = 370;
const MAX_SITES = 40;
const SOURCES = ["search_console", "analytics", "google_ads"] as const;

const Body = z.object({
  source: z.enum(SOURCES),
  site: z.string().max(200).default(""),
  by: z.string().max(20).default("total"),
  from: z.string().max(10).default(""),
  to: z.string().max(10).default(""),
  compare: z.enum(["previous", "year", "none"]).default("previous"),
  order: z.enum(["top", "gained", "lost"]).default("top"),
  queryContains: z.string().trim().max(200).default(""),
  pageContains: z.string().trim().max(300).default(""),
  limit: z.number().int().min(1).max(100).default(25),
});

const bad = (message: string) => NextResponse.json({ error: "invalid_request", message }, { status: 400 });

export async function POST(req: NextRequest) {
  const raw = await req.text();
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("ErpService ") ? auth.slice("ErpService ".length).trim() : "";
  if (!token) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  let v;
  try {
    v = await verifyBrighamAssertion(token, { method: "POST", path: PATH, body: raw }, await brighamServiceKey());
  } catch (err) {
    if (!(err instanceof AssertionError)) console.error("[brigham performance] verify failed:", (err as Error).message);
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }
  if (!spendJti(v.jti, v.expiresAt)) return NextResponse.json({ error: "replayed" }, { status: 401 });

  let q;
  try { q = Body.parse(JSON.parse(raw || "{}")); } catch { return bad("The request is not valid."); }
  const source: Source = q.source;
  if (q.by !== "total" && !BREAKDOWNS[source].includes(q.by)) return bad(`${SOURCE_NAMES[source]} can be broken down by: total, ${BREAKDOWNS[source].join(", ")}.`);
  if (q.queryContains && source !== "search_console") return bad("query_contains works with search_console only.");
  if (q.pageContains && source === "google_ads") return bad("page_contains does not work with google_ads.");
  for (const d of [q.from, q.to]) if (d && !isDay(d)) return bad(`"${d}" is not a date. Use YYYY-MM-DD.`);
  const today = new Date().toISOString().slice(0, 10);
  const to = q.to || defaultEnd(source, today);
  const current = { from: q.from || addDays(to, -27), to };
  if (current.from > current.to) return bad("The first date is after the last one.");
  if (daysIn(current) > MAX_DAYS) return bad(`One question covers at most ${MAX_DAYS} days.`);
  const previous = comparedWith(current, q.compare);
  if (q.order !== "top" && (!previous || q.by === "total" || q.by === "day")) return bad("gained and lost need a comparison and a breakdown other than total or day.");

  // The shell identity when it is linked here; the email only when it is not.
  const byShell = await prisma.user.findFirst({ where: { shellUserId: v.actor.shellUserId }, select: { id: true } });
  const user = byShell ?? await prisma.user.findFirst({ where: { shellUserId: null, email: { equals: v.actor.email, mode: "insensitive" } }, select: { id: true } });
  if (!user) return NextResponse.json({ error: "no_account", message: "This person has no Marketing account." }, { status: 404 });

  const workspaces = await prisma.workspace.findMany({
    where: { members: { some: { userId: user.id } }, integrations: { some: { provider: { in: Object.values(PROVIDERS) } } } },
    orderBy: { name: "asc" },
    select: { id: true, slug: true, name: true, integrations: { where: { provider: { in: Object.values(PROVIDERS) } } } },
  });
  const sites: Site[] = await Promise.all(workspaces.map(async (w) => {
    const s: Site = { workspaceId: w.id, slug: w.slug, workspace: w.name, sources: {} };
    for (const key of SOURCES) {
      const i = w.integrations.find((x) => x.provider === PROVIDERS[key]);
      if (!i) continue;
      const creds = await decryptCredentials<GoogleCredentials & Record<string, unknown>>(i.encryptedCredentials).catch(() => null);
      s.sources[key] = { id: i.id, property: creds ? GOOGLE_RESOURCES[PROVIDERS[key]]?.selected(creds) ?? null : null };
    }
    return s;
  }));
  const available = sites.map((s) => ({ site: siteName(s), workspace: s.workspace, connected: SOURCES.filter((k) => s.sources[k]) }));
  const answer = (rest: object) => NextResponse.json({ source, by: q.by, current, previous, available, ...rest });

  const matched = matchSites(sites, q.site);
  const chosen = matched.filter((s) => s.sources[source]);
  if (!chosen.length) {
    return answer({
      sites: [],
      note: q.site && !matched.length
        ? `No site called "${q.site}" is connected in a Marketing workspace this person belongs to.`
        : `${SOURCE_NAMES[source]} is not connected ${q.site ? `for ${q.site}` : "in any Marketing workspace this person belongs to"}. A workspace admin can connect it in Marketing, on the Integrations page: https://app.erp.io/marketing/integrations`,
    });
  }
  if (chosen.length > 1 && q.by !== "total") return answer({ sites: [], note: `Choose one site for a breakdown by ${q.by}: ${chosen.map(siteName).join(", ")}.` });

  const read = async (s: Site) => {
    const head = { site: siteName(s), workspace: s.workspace };
    const conn = s.sources[source]!;
    try {
      if (!conn.property) throw new AgentInputError(`${SOURCE_NAMES[source]} is connected, but no property was chosen.`, "Choose it in Marketing, on the Integrations page.", "integration_not_configured");
      const integration = workspaces.find((w) => w.id === s.workspaceId)!.integrations.find((i) => i.id === conn.id)!;
      const creds = await googleCredentials(integration);
      return { ...head, property: conn.property, error: null, ...(await report(source, conn.property, creds.access_token, { ...q, current, previous }, fetch)) };
    } catch (err) {
      const message = err instanceof AgentInputError ? `${err.message} ${err.hint}` : (err as Error).message;
      console.error("[brigham performance]", source, s.slug, message.slice(0, 300));
      return { ...head, property: conn.property, error: message.slice(0, 400), totals: null, rows: [], truncated: false, currency: null };
    }
  };
  // A few at a time: every site in one go would trip Google's per-minute limits.
  const list = chosen.slice(0, MAX_SITES);
  const out: Awaited<ReturnType<typeof read>>[] = new Array(list.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(8, list.length) }, async () => { while (next < list.length) { const i = next++; out[i] = await read(list[i]); } }));
  return answer({ sites: out, note: null });
}
