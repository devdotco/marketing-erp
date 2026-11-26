import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { appUrl } from "@/lib/base-path";
import { getAgent } from "@/lib/agents";
import { nextRunAt } from "@/lib/cron";
import { AssertionError, brighamServiceKey, spendJti, verifyBrighamAssertion } from "@/lib/auth/brigham-assertion";

/**
 * Brigham → Marketing: what is waiting, published, failed or scheduled, for
 * the asking person, for insights in Brigham.
 *
 * Authenticated by a signed Brigham assertion (aud=marketing), never a session.
 * The person is `act` resolved to THIS app's user, who must hold a membership
 * in the workspace mirroring the assertion's org (`sub`). They see what the
 * Runs, Social queue and Agents screens show every member of that workspace
 * (those pages gate on membership, any role — app/(dashboard)/runs/page.tsx,
 * social/queue/page.tsx). Nothing in the body can widen that. Read-only, and
 * never returns credentials, run inputs, or article bodies.
 */

// The path as this app names it: without the /marketing mount.
const PATH = "/api/brigham/activity";

const Body = z.object({
  view: z.enum(["overview", "awaiting_approval", "published_recent", "failed_recent", "scheduled"]).default("overview"),
  /** Look-back window for published_recent / failed_recent. */
  days: z.number().int().min(1).max(90).default(7),
  limit: z.number().int().min(1).max(100).default(25),
});

type Item = {
  kind: "agent_run" | "social_post" | "agent_schedule";
  id: string;
  title: string;
  agent: string | null;
  channel: string | null;
  status: string;
  createdAt: string | null;
  /** The date that matters for the view: published / failed / scheduled-for / next run. */
  at: string | null;
  excerpt: string | null;
  error: string | null;
  url: string;
};

const clip = (s: unknown, n: number): string | null => {
  if (typeof s !== "string") return null;
  const t = s.replace(/\s+/g, " ").trim();
  return t ? (t.length > n ? `${t.slice(0, n - 1)}…` : t) : null;
};
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

type RunRow = {
  id: string; status: string; input: unknown; output: unknown; createdAt: Date; completedAt: Date | null;
  agentConfig: { agentSlug: string };
};

function runItem(r: RunRow, at: Date | null): Item {
  const agent = getAgent(r.agentConfig.agentSlug);
  const out = asObj(r.output);
  const inp = asObj(r.input);
  const title =
    clip(out.title, 160) ?? clip(inp.title, 160) ?? clip(inp.topic, 160) ?? clip(inp.keyword, 160) ?? clip(inp.subject, 160) ??
    agent?.name ?? r.agentConfig.agentSlug;
  const err = asObj(out.error);
  return {
    kind: "agent_run", id: r.id, title, agent: agent?.name ?? r.agentConfig.agentSlug,
    channel: clip(out.cmsTarget, 60), status: r.status,
    createdAt: iso(r.createdAt), at: iso(at),
    excerpt: clip(out.metaDescription, 200),
    error: r.status === "FAILED" ? clip(err.message ?? out.error, 200) : null,
    url: appUrl(`/runs/${r.id}`),
  };
}

type PostRow = {
  id: string; content: string; status: string; scheduledAt: Date | null; publishedAt: Date | null;
  updatedAt: Date; createdAt: Date; errorMessage: string | null;
  socialAccount: { platform: string; displayName: string };
};

function postItem(p: PostRow, at: Date | null): Item {
  return {
    kind: "social_post", id: p.id, title: clip(p.content, 120) ?? "(empty post)", agent: null,
    channel: `${p.socialAccount.platform === "LINKEDIN" ? "LinkedIn" : "X"}: ${p.socialAccount.displayName}`,
    status: p.status, createdAt: iso(p.createdAt), at: iso(at), excerpt: null,
    error: p.status === "FAILED" ? clip(p.errorMessage, 200) : null,
    url: appUrl("/social/queue"),
  };
}

const sortBy = (dir: 1 | -1) => (a: Item, b: Item) => dir * ((a.at ?? "").localeCompare(b.at ?? ""));

export async function POST(req: NextRequest) {
  const raw = await req.text();
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("ErpService ") ? auth.slice("ErpService ".length).trim() : "";
  if (!token) return NextResponse.json({ error: "unauthenticated" }, { status: 401 });

  let v;
  try {
    v = await verifyBrighamAssertion(token, { method: "POST", path: PATH, body: raw }, await brighamServiceKey());
  } catch (err) {
    if (!(err instanceof AssertionError)) console.error("[brigham activity] verify failed:", (err as Error).message);
    return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
  }
  if (!spendJti(v.jti, v.expiresAt)) return NextResponse.json({ error: "replayed" }, { status: 401 });

  let q;
  try { q = Body.parse(JSON.parse(raw || "{}")); } catch { return NextResponse.json({ error: "invalid body" }, { status: 400 }); }

  // Person → this app's user, by the shell identity when linked, else by email;
  // and only through an existing membership in the assertion's workspace.
  const email = v.actor.email;
  const member = await prisma.workspaceMember.findFirst({
    where: {
      workspace: { shellOrgId: v.shellOrgId },
      user: { OR: [{ shellUserId: v.actor.shellUserId }, { email: { equals: email, mode: "insensitive" } }] },
    },
    select: { workspaceId: true, role: true, user: { select: { name: true, email: true } }, workspace: { select: { name: true } } },
  });
  if (!member) {
    return NextResponse.json({ error: "no_account", message: "This person has no Marketing account in this organization." }, { status: 404 });
  }
  const workspaceId = member.workspaceId;
  const since = new Date(Date.now() - q.days * 86_400_000);
  const now = new Date();

  const runSel = { id: true, status: true, input: true, output: true, createdAt: true, completedAt: true, agentConfig: { select: { agentSlug: true } } } as const;
  const postSel = { id: true, content: true, status: true, scheduledAt: true, publishedAt: true, updatedAt: true, createdAt: true, errorMessage: true, socialAccount: { select: { platform: true, displayName: true } } } as const;

  const awaitingWhere = { workspaceId, status: "AWAITING_APPROVAL" as const };
  const publishedRunWhere = { workspaceId, status: "COMPLETED" as const, agentConfig: { agentSlug: "on-site-publisher" }, completedAt: { gte: since } };
  const publishedPostWhere = { workspaceId, status: "PUBLISHED" as const, publishedAt: { gte: since } };
  const failedRunWhere = { workspaceId, status: "FAILED" as const, createdAt: { gte: since } };
  const failedPostWhere = { workspaceId, status: "FAILED" as const, updatedAt: { gte: since } };
  const scheduledPostWhere = { workspaceId, status: "SCHEDULED" as const };
  const scheduleWhere = { workspaceId, enabled: true, schedule: { not: null } };

  const [awaiting, publishedRuns, publishedPosts, failedRuns, failedPosts, scheduledPosts, schedules, running] = await Promise.all([
    prisma.agentRun.count({ where: awaitingWhere }),
    prisma.agentRun.count({ where: publishedRunWhere }),
    prisma.socialPost.count({ where: publishedPostWhere }),
    prisma.agentRun.count({ where: failedRunWhere }),
    prisma.socialPost.count({ where: failedPostWhere }),
    prisma.socialPost.count({ where: scheduledPostWhere }),
    prisma.agentConfig.count({ where: scheduleWhere }),
    prisma.agentRun.count({ where: { workspaceId, status: { in: ["PENDING", "RUNNING"] } } }),
  ]);
  const summary = {
    awaitingApproval: awaiting,
    publishedInWindow: publishedRuns + publishedPosts,
    publishedCmsRuns: publishedRuns,
    publishedSocialPosts: publishedPosts,
    failedInWindow: failedRuns + failedPosts,
    failedRuns,
    failedSocialPosts: failedPosts,
    scheduledSocialPosts: scheduledPosts,
    scheduledAgents: schedules,
    inProgressRuns: running,
  };

  // Per-view rows. Each source is fetched `limit`+1 deep so truncation is exact after merging.
  const take = q.limit + 1;
  const runs = (where: object, orderBy: object, at: (r: RunRow) => Date | null) =>
    prisma.agentRun.findMany({ where, orderBy, take, select: runSel }).then((rs) => rs.map((r) => runItem(r as RunRow, at(r as RunRow))));
  const posts = (where: object, orderBy: object, at: (p: PostRow) => Date | null) =>
    prisma.socialPost.findMany({ where, orderBy, take, select: postSel }).then((ps) => ps.map((p) => postItem(p as PostRow, at(p as PostRow))));

  const scheduleItems = async (): Promise<Item[]> => {
    const cfgs = await prisma.agentConfig.findMany({ where: scheduleWhere, select: { id: true, agentSlug: true, schedule: true } });
    return cfgs.flatMap((c): Item[] => {
      let next: Date | null = null;
      try { next = c.schedule ? nextRunAt(c.schedule, now) : null; } catch { return []; }
      const agent = getAgent(c.agentSlug);
      return [{
        kind: "agent_schedule", id: c.id, title: `${agent?.name ?? c.agentSlug} (scheduled)`, agent: agent?.name ?? c.agentSlug,
        channel: null, status: "SCHEDULED", createdAt: null, at: iso(next), excerpt: null, error: null, url: appUrl(`/agents/${c.agentSlug}`),
      }];
    });
  };

  const sections: Record<string, Item[]> = {};
  const want = (v: string) => q.view === "overview" || q.view === v;
  await Promise.all([
    want("awaiting_approval") && runs(awaitingWhere, { createdAt: "asc" }, (r) => r.createdAt).then((x) => { sections.awaiting_approval = x; }),
    want("published_recent") && Promise.all([
      runs(publishedRunWhere, { completedAt: "desc" }, (r) => r.completedAt),
      posts(publishedPostWhere, { publishedAt: "desc" }, (p) => p.publishedAt),
    ]).then(([a, b]) => { sections.published_recent = [...a, ...b].sort(sortBy(-1)); }),
    want("failed_recent") && Promise.all([
      runs(failedRunWhere, { createdAt: "desc" }, (r) => r.completedAt ?? r.createdAt),
      posts(failedPostWhere, { updatedAt: "desc" }, (p) => p.updatedAt),
    ]).then(([a, b]) => { sections.failed_recent = [...a, ...b].sort(sortBy(-1)); }),
    want("scheduled") && Promise.all([
      posts(scheduledPostWhere, { scheduledAt: "asc" }, (p) => p.scheduledAt),
      scheduleItems(),
    ]).then(([a, b]) => { sections.scheduled = [...a, ...b].filter((i) => i.at).sort(sortBy(1)); }),
  ]);

  const truncated: Record<string, boolean> = {};
  for (const k of Object.keys(sections)) {
    truncated[k] = sections[k].length > q.limit;
    sections[k] = sections[k].slice(0, q.limit);
  }

  return NextResponse.json({
    person: member.user.name ?? member.user.email,
    workspace: member.workspace.name,
    role: member.role,
    view: q.view,
    windowDays: q.days,
    generatedAt: now.toISOString(),
    summary,
    // overview: every section (up to `limit` each); otherwise just the asked-for one.
    ...(q.view === "overview" ? { sections } : { items: sections[q.view] ?? [] }),
    truncated: q.view === "overview" ? truncated : truncated[q.view] ?? false,
  });
}
