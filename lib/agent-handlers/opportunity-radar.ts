import sgMail from "@sendgrid/mail";
import type { AgentHandler } from "./index";
import { prisma } from "@/lib/prisma";
import { estimateCostUsd, MODELS } from "@/lib/ai/models";
import { jsonFrom, textFrom } from "@/lib/ai/extract";
import { resolveAnthropic } from "@/lib/ai/client";
import { completeMessage } from "@/lib/ai/messages";
import { AgentInputError } from "@/lib/ai/errors";
import { bool, num, resolveInputs, str } from "@/lib/agents/inputs";
import { appUrl } from "@/lib/base-path";
import {
  aliasKeys,
  formatAge,
  ownAlias,
  hoursSince,
  parsePostPage,
  parsePostUrl,
  parseRelativeDate,
  isLinkedInWall,
  linkedinEmbedUrls,
  type PostPage,
  type PostRef,
} from "@/lib/opportunity-radar/posts";
import { DEFAULT_BRANDS, DEFAULT_QUERIES, DEFAULT_RECIPIENTS } from "@/lib/opportunity-radar/defaults";
import { renderLeadsEmail, subjectFor, type LeadCard } from "@/lib/opportunity-radar/email";
import { linkedinProfileUrl, lookupPosterContact } from "@/lib/opportunity-radar/contact";

/**
 * Opportunity Radar — finds people asking in public for something we sell
 * ("looking for someone to build a custom CRM, DM me") and puts a drafted
 * reply in front of a human within the hour.
 *
 * Search: Serper (Google's index) with `site:linkedin.com/posts` and
 * `site:reddit.com` queries. LinkedIn has no API for searching posts, and
 * scraping it logged-in gets the account restricted, so the public index is the
 * only safe way in. LinkedIn post ids encode their publish time, so stale posts
 * are dropped before any model call.
 *
 * Judge + draft: one Claude call over the new candidates. It rejects vendors,
 * recruiters and job posts, routes the rest to a brand, and writes a short DM.
 *
 * Contact: each LinkedIn lead's poster is looked up in LeadOcean by profile URL
 * (LEADOCEAN_API_KEY), so the email carries their email and phone too. Leads
 * only, never rejected posts, so a run costs at most a few records.
 *
 * Deliver: one email per run that found something. Nothing is ever posted or
 * messaged automatically — LinkedIn bans accounts that automate DMs, and a
 * person sending a tailored message converts better than a bot anyway.
 *
 * Dedupe: every key a run evaluated is stored in its output (`seenKeys`); the
 * next run reads the last 21 days of its own runs and skips those. No table.
 */

const SERPER_URL = "https://google.serper.dev/search";
const SERPER_COST_USD = 0.001; // per query at Serper list price
const SEEN_WINDOW_DAYS = 21;
const MAX_CANDIDATES_PER_RUN = 40;
const FETCH_TIMEOUT_MS = 10_000;

interface SerperOrganic {
  title?: string;
  link?: string;
  snippet?: string;
  date?: string;
}

interface Candidate {
  ref: PostRef;
  title: string;
  snippet: string;
  query: string;
  postedAt?: Date;
  page?: PostPage;
  /** LinkedIn post that neither the page nor the embed would show (wall, deleted, connections-only). */
  unreadable?: boolean;
}

interface Verdict {
  key?: unknown;
  isOpportunity?: unknown;
  score?: unknown;
  brand?: unknown;
  rejectReason?: unknown;
  need?: unknown;
  poster?: unknown;
  posterHeadline?: unknown;
  whyFit?: unknown;
  dmDraft?: unknown;
  commentDraft?: unknown;
}

async function serperSearch(apiKey: string, q: string, tbs: string): Promise<SerperOrganic[]> {
  const res = await fetch(SERPER_URL, {
    method: "POST",
    headers: { "X-API-KEY": apiKey, "Content-Type": "application/json" },
    // Above 10 results Serper charges 2 credits per search; 10 keeps it at 1.
    body: JSON.stringify({ q, num: 10, tbs }),
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 401 || res.status === 403) {
    throw new AgentInputError(
      "Serper rejected the API key.",
      "Check SERPER_API_KEY on the deployment (serper.dev → API key).",
      "opportunity_radar_serper_auth",
    );
  }
  if (!res.ok) throw new Error(`Serper ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  const body = (await res.json()) as { organic?: SerperOrganic[] };
  return body.organic ?? [];
}

async function fetchHtml(url: string): Promise<{ html: string; finalUrl: string } | undefined> {
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
        Accept: "text/html",
        "Accept-Language": "en-US,en;q=0.9",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return undefined;
    return { html: await res.text(), finalUrl: res.url || url };
  } catch {
    return undefined;
  }
}

/**
 * The logged-out post. LinkedIn swaps the /posts/ page for a sign-up wall on
 * and off (any IP), and the wall's description used to be read as the post, so
 * real buyers were rejected as "boilerplate". On a wall, the public embed card
 * is tried; if that fails too (deleted or connections-only), the post is
 * `unreadable` and judged on Google's title and snippet instead.
 */
async function fetchPostPage(ref: PostRef): Promise<{ page?: PostPage; via?: "page" | "embed"; unreadable?: boolean }> {
  const got = await fetchHtml(ref.url);
  if (ref.platform !== "linkedin") {
    const page = got ? parsePostPage(got.html) : undefined;
    return page && (page.text || page.author) ? { page, via: "page" } : {};
  }
  if (got) {
    const page = parsePostPage(got.html);
    if (!isLinkedInWall(got.finalUrl, page)) return { page, via: "page" };
  }
  for (const embed of linkedinEmbedUrls(ref.url)) {
    const e = await fetchHtml(embed);
    if (!e) continue;
    const page = parsePostPage(e.html);
    if (page.text) return { page, via: "embed" };
  }
  return { unreadable: true };
}

async function previouslySeen(agentConfigId: string, currentRunId: string): Promise<Set<string>> {
  const since = new Date(Date.now() - SEEN_WINDOW_DAYS * 86_400_000);
  const runs = await prisma.agentRun.findMany({
    where: { agentConfigId, id: { not: currentRunId }, status: "COMPLETED", createdAt: { gte: since } },
    select: { output: true },
    orderBy: { createdAt: "desc" },
    take: 1000,
  });
  const seen = new Set<string>();
  for (const r of runs) {
    const keys = (r.output as { seenKeys?: unknown } | null)?.seenKeys;
    if (Array.isArray(keys)) for (const k of keys) if (typeof k === "string") seen.add(k);
  }
  return seen;
}

function clip(s: string | undefined, n: number): string {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

function asStr(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export const opportunityRadarHandler: AgentHandler = async (run, updateStatus) => {
  await updateStatus("RUNNING");

  const config = resolveInputs(run);
  const serperKey = process.env.SERPER_API_KEY?.trim();
  // Posts someone pasted in. Checked even without a search key, and before the
  // search results, so a hand-spotted post never loses its slot to a search hit.
  const seedUrls = [...new Set(str(config, "seedUrls").split(/[\s,]+/).map((u) => u.trim()).filter(Boolean))].slice(0, 20);
  const subjectPrefix = str(config, "emailSubjectPrefix");
  if (!serperKey && seedUrls.length === 0) {
    throw new AgentInputError(
      "SERPER_API_KEY is not set on this deployment.",
      "Add a serper.dev API key as SERPER_API_KEY in Coolify and redeploy.",
      "opportunity_radar_no_serper",
    );
  }

  // One query per line — not lines(), which also splits on commas.
  const queryText = str(config, "searchQueries") || DEFAULT_QUERIES;
  const queries = [...new Set(queryText.split("\n").map((q) => q.trim()).filter(Boolean))].slice(0, 40);
  const brands = str(config, "brands") || DEFAULT_BRANDS;
  const recency = str(config, "searchWindow", "Past week");
  const tbs = recency === "Past 24 hours" ? "qdr:d" : recency === "Past month" ? "qdr:m" : "qdr:w";
  const maxAgeHours = num(config, "maxAgeHours", 72, { min: 1, max: 24 * 30 });
  const minScore = num(config, "minScore", 60, { min: 0, max: 100 });
  const sendEmail = bool(config, "sendEmail", true);
  const recipients = (str(config, "notifyEmails") || DEFAULT_RECIPIENTS)
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s));
  const extraGuidance = str(config, "extraGuidance");
  const lookupContacts = bool(config, "lookupContacts", true);
  const leadoceanKey = process.env.LEADOCEAN_API_KEY?.trim();

  const now = new Date();
  const seen = await previouslySeen(run.agentConfigId, run.id);

  // ── 1. Search ────────────────────────────────────────────────────────────
  const byKey = new Map<string, Candidate>();
  const aliasTaken = new Set<string>();
  const searchErrors: string[] = [];
  let queriesRun = 0;
  let rawHits = 0;
  for (const link of seedUrls) {
    const ref = parsePostUrl(link);
    if (!ref || ref.platform === "web" || byKey.has(ref.key)) continue;
    const own = ownAlias(ref);
    if (own) aliasTaken.add(own);
    byKey.set(ref.key, { ref, title: "", snippet: "", query: "(pasted)", postedAt: ref.postedAt });
  }
  for (const q of serperKey ? queries : []) {
    let hits: SerperOrganic[];
    try {
      hits = await serperSearch(serperKey!, q, tbs);
      queriesRun += 1;
    } catch (err) {
      if (err instanceof AgentInputError) throw err;
      searchErrors.push(`${clip(q, 60)}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    rawHits += hits.length;
    for (const h of hits) {
      if (!h.link) continue;
      const ref = parsePostUrl(h.link);
      if (!ref || ref.platform === "web") continue;
      if (byKey.has(ref.key)) continue;
      const aliases = aliasKeys(ref);
      if (aliases.some((a) => aliasTaken.has(a))) continue;
      const own = ownAlias(ref);
      if (own) aliasTaken.add(own);
      byKey.set(ref.key, {
        ref,
        title: h.title ?? "",
        snippet: h.snippet ?? "",
        query: q,
        postedAt: ref.postedAt ?? parseRelativeDate(h.date, now),
      });
    }
  }
  if (queriesRun === 0 && searchErrors.length) {
    throw new Error(`Every search failed. First error: ${searchErrors[0]}`);
  }

  // ── 2. Filter: new, recent ───────────────────────────────────────────────
  const fresh: Candidate[] = [];
  let skippedSeen = 0;
  let skippedOld = 0;
  for (const c of byKey.values()) {
    if (seen.has(c.ref.key) || aliasKeys(c.ref).some((a) => seen.has(a))) {
      skippedSeen += 1;
      continue;
    }
    const age = hoursSince(c.postedAt, now);
    if (age !== undefined && age > maxAgeHours) {
      skippedOld += 1;
      continue;
    }
    fresh.push(c);
  }
  // Newest first; unknown ages last.
  fresh.sort((a, b) => (b.postedAt?.getTime() ?? 0) - (a.postedAt?.getTime() ?? 0));
  const batch = fresh.slice(0, MAX_CANDIDATES_PER_RUN);

  // Stale posts are remembered too, so they're never re-checked.
  const seenKeys = [...byKey.values()]
    .filter((c) => !batch.includes(c) && !fresh.includes(c))
    .concat(batch)
    .flatMap((c) => {
      const own = ownAlias(c.ref);
      return own ? [c.ref.key, own] : [c.ref.key];
    });

  const searchCost = queriesRun * SERPER_COST_USD;
  const stats = {
    queriesRun,
    rawHits,
    uniquePosts: byKey.size,
    skippedAlreadySeen: skippedSeen,
    skippedTooOld: skippedOld,
    evaluated: batch.length,
    leads: 0,
    emailed: false,
    /** LinkedIn posts read from the embed card because the post page was a login wall. */
    readViaEmbed: 0,
    /** LinkedIn posts neither would show; judged on the search snippet. */
    unreadable: 0,
  };

  if (batch.length === 0) {
    return {
      output: {
        summary: `No new posts this run (${byKey.size} found, ${skippedSeen} already seen, ${skippedOld} older than ${maxAgeHours}h).`,
        leads: [],
        rejected: [],
        stats,
        searchErrors,
        seenKeys,
      },
      costUsd: searchCost,
    };
  }

  // ── 3. Read the posts (full text, author, comment count) ─────────────────
  await Promise.all(
    batch.map(async (c) => {
      const r = await fetchPostPage(c.ref);
      c.page = r.page;
      c.unreadable = r.unreadable;
      if (r.via === "embed") stats.readViaEmbed += 1;
      if (r.unreadable) stats.unreadable += 1;
    }),
  );

  // ── 4. Judge + draft ────────────────────────────────────────────────────
  const { client } = await resolveAnthropic(run.agentConfig.workspaceId);
  const model = MODELS.screening;

  const candidatesBlock = batch
    .map((c) => {
      const age = formatAge(hoursSince(c.postedAt, now));
      return [
        `<post key="${c.ref.key}">`,
        `platform: ${c.ref.platform}`,
        `posted: ${age}`,
        c.page?.author ? `author: ${c.page.author}` : c.ref.authorSlug ? `author profile slug: ${c.ref.authorSlug}` : "",
        c.page?.commentCount !== undefined ? `comments so far: ${c.page.commentCount}` : "",
        `search title: ${clip(c.title, 200)}`,
        c.snippet ? `search snippet: ${clip(c.snippet, 500)}` : "",
        c.unreadable
          ? `text: (UNREADABLE — LinkedIn would not show this post logged out; judge it from the search title and snippet)`
          : `text: ${clip(c.page?.text || c.snippet, 2500)}`,
        `</post>`,
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n");

  const system = `You qualify sales opportunities for a group of companies and draft the first message to each.

Our brands:
${brands}

A post is an opportunity ONLY when the author (or their company) is a buyer asking for outside help that one of our brands sells: someone wants software/an app/a CRM/ERP/an AI agent, voice agent or AI system built or chosen, wants a virtual data room, wants a software or AI development company, developer or consultant for a project, or wants an SEO/marketing agency. Reject: people offering services or advertising their own product; recruiters and job postings for employees; job seekers; generic thought-leadership; posts asking for free help only; anything where the need is unclear. When in doubt, reject.

Posts marked UNREADABLE are the exception: LinkedIn hid the full text, which says nothing about the post. Never reject one just because its text is missing or short. If the search title or snippet shows a buyer asking for something we sell, accept it and score it on what is visible; reject it only if the title/snippet itself shows it is not a buyer (a vendor, recruiter, job post, thought-leadership).

Score 0–100 for how likely a fast, relevant DM turns into a sales conversation (clear need + recent + few competing replies + business buyer = high).

For each opportunity, write:
- need: one line, plain English, what they want ("Custom CRM covering quotes, invoicing, client messaging and inventory").
- whyFit: one sentence on why the chosen brand fits, specific to their post.
- dmDraft: a LinkedIn/Reddit DM, 3–5 short sentences, first person, from a person at the chosen brand. Reference something specific from their post. Say concretely how we'd help (for ERP.io, that the modules they named already exist; for DEV.co, that we build exactly this). End with a low-friction ask (a 15-minute call, or "happy to send a quick demo"). No hype, no emoji, no "I hope this finds you well", no fake familiarity, no claims about clients, prices or timelines that aren't in our brand list. Do not sign with a name — the sender adds it.
- commentDraft: an optional 1–2 sentence public reply, useful on its own, no hard sell. Empty string if a comment would look like spam.
${extraGuidance ? `\nAdditional guidance from the team:\n${extraGuidance}\n` : ""}
Respond ONLY with JSON: {"verdicts":[{"key":"...","isOpportunity":true|false,"score":0-100,"brand":"exact brand name from the list above, or none","rejectReason":"... (if rejected)","need":"...","poster":"name if known","posterHeadline":"role/company if visible, else empty","whyFit":"...","dmDraft":"...","commentDraft":"..."}]} with one verdict per post key.`;

  const message = await completeMessage(client, {
    model,
    max_tokens: 16000,
    system,
    messages: [{ role: "user", content: `Qualify these ${batch.length} posts:\n\n${candidatesBlock}` }],
  });
  const aiCost = estimateCostUsd(model, message.usage);
  const parsed = jsonFrom<{ verdicts?: Verdict[] }>(textFrom(message));
  if (!parsed?.verdicts || !Array.isArray(parsed.verdicts)) {
    throw new Error("The model's answer was not the expected JSON (no verdicts array).");
  }

  const verdictByKey = new Map(parsed.verdicts.map((v) => [asStr(v.key), v]));

  const leads: Array<LeadCard & { key: string; postedAt?: string }> = [];
  const rejected: Array<{ key: string; sourceUrl: string; reason: string; score: number }> = [];
  for (const c of batch) {
    const v = verdictByKey.get(c.ref.key);
    const score = typeof v?.score === "number" ? Math.round(v.score) : 0;
    const brand = asStr(v?.brand);
    if (!v || v.isOpportunity !== true || score < minScore || !brand || brand === "none" || !asStr(v.dmDraft)) {
      rejected.push({
        key: c.ref.key,
        sourceUrl: c.ref.url,
        reason: asStr(v?.rejectReason) || (v ? `score ${score} below ${minScore}` : "no verdict returned"),
        score,
      });
      continue;
    }
    const posterUrl =
      c.page?.authorUrl ?? (c.ref.authorSlug ? `https://www.linkedin.com/in/${c.ref.authorSlug}` : undefined);
    leads.push({
      key: c.ref.key,
      brand,
      score,
      sourceUrl: c.ref.url,
      platform: c.ref.platform === "linkedin" ? "LinkedIn" : "Reddit",
      poster: asStr(v.poster) || c.page?.author || c.ref.authorSlug || "Unknown poster",
      posterUrl,
      posterHeadline: asStr(v.posterHeadline) || undefined,
      ageLabel: formatAge(hoursSince(c.postedAt, now)),
      postedAt: c.postedAt?.toISOString(),
      commentCount: c.page?.commentCount,
      need: asStr(v.need) || clip(c.title, 90),
      excerpt: clip(c.page?.text || c.snippet, 420),
      whyFit: asStr(v.whyFit),
      dmDraft: asStr(v.dmDraft),
      commentDraft: asStr(v.commentDraft) || undefined,
      unverified: c.unreadable || undefined,
    });
  }
  leads.sort((a, b) => b.score - a.score);
  stats.leads = leads.length;

  // ── 5. Contact details for each poster (LinkedIn profiles only) ─────────
  const contactStats = { looked: 0, found: 0, errors: [] as string[], skipped: "" };
  if (!lookupContacts) contactStats.skipped = "turned off";
  else if (!leadoceanKey) contactStats.skipped = "LEADOCEAN_API_KEY is not set";
  else {
    await Promise.all(
      leads.map(async (lead) => {
        const profile = linkedinProfileUrl(lead.posterUrl);
        if (!profile) return;
        contactStats.looked += 1;
        const r = await lookupPosterContact(leadoceanKey, profile);
        if (r.error) contactStats.errors.push(`${lead.poster}: ${r.error}`);
        else lead.contactChecked = true;
        if (r.contact) {
          lead.contact = r.contact;
          contactStats.found += 1;
        }
      }),
    );
  }

  // ── 6. Email ────────────────────────────────────────────────────────────
  let emailError: string | undefined;
  if (leads.length && sendEmail && recipients.length) {
    const apiKey = process.env.SENDGRID_API_KEY;
    if (!apiKey) {
      emailError = "SENDGRID_API_KEY is not set, so no email was sent.";
    } else {
      try {
        sgMail.setApiKey(apiKey);
        const { html, text } = renderLeadsEmail({ leads, runUrl: appUrl(`/runs/${run.id}`) });
        await sgMail.send({
          to: recipients,
          from: { email: process.env.OPPORTUNITY_RADAR_FROM ?? process.env.EMAIL_FROM ?? "noreply@erp.io", name: "Opportunity Radar" },
          subject: `${subjectPrefix ? `${subjectPrefix} ` : ""}${subjectFor(leads)}`,
          html,
          text,
        });
        stats.emailed = true;
      } catch (err) {
        emailError = `Email failed: ${err instanceof Error ? err.message : String(err)}`;
        console.error(`[opportunity-radar] run ${run.id}: ${emailError}`);
      }
    }
  }

  return {
    output: {
      summary: leads.length
        ? `${leads.length} new opportunit${leads.length === 1 ? "y" : "ies"} out of ${batch.length} new posts${stats.emailed ? `, emailed to ${recipients.join(", ")}` : ""}.`
        : `${batch.length} new posts checked; none were a fit.`,
      leads,
      rejected,
      stats,
      contactLookup: contactStats,
      recipients,
      ...(emailError ? { emailError } : {}),
      searchErrors,
      seenKeys,
    },
    costUsd: searchCost + aiCost,
  };
};
