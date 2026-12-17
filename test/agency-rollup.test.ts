/**
 * Agency rollup (app.erp.io/agency → Marketing): only a shell-signed agency
 * assertion for THIS module and THIS route is accepted, and it returns only
 * the client workspace's own counts. No network, no database (in-memory fake
 * db; a locally generated Ed25519 key stands in for the shell's key set).
 * Run with `npm run test:agency-rollup`.
 */
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { SHELL_ISSUER } from "@/lib/shell-token";
import { handleRollupRequest, parseDays, type RollupBody, type RollupDb } from "@/lib/agency/rollup";

let failures = 0;
const check = (name: string, cond: boolean, got?: unknown) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  got: ${JSON.stringify(got)}`}`);
  if (!cond) failures += 1;
};

const shell = generateKeyPairSync("ed25519");
const rogue = generateKeyPairSync("ed25519");
const NOW = new Date("2026-12-17T10:00:00.000Z");
const nowSec = Math.floor(NOW.getTime() / 1000);

type SignOpts = {
  typ?: string | null; aud?: string | string[]; iss?: string; sub?: string; htm?: string; htu?: string;
  iatOffset?: number; ttl?: number; key?: typeof shell.privateKey; extra?: Record<string, unknown>; jti?: boolean;
};
async function sign(o: SignOpts = {}) {
  const iat = nowSec + (o.iatOffset ?? 0);
  const header: Record<string, string> = { alg: "EdDSA", kid: "shell-1" };
  if (o.typ !== null) header.typ = o.typ ?? "erp-agency+jwt";
  const jwt = new SignJWT({ agy: "org-agency", rel: "active", htm: o.htm ?? "GET", htu: o.htu ?? "/api/agency/rollup", ...o.extra })
    .setProtectedHeader(header as { alg: string })
    .setIssuer(o.iss ?? SHELL_ISSUER).setAudience(o.aud ?? "agency:marketing").setSubject(o.sub ?? "org-a")
    .setIssuedAt(iat).setExpirationTime(iat + (o.ttl ?? 60));
  if (o.jti !== false) jwt.setJti(randomUUID());
  return jwt.sign(o.key ?? shell.privateKey);
}

// ── Fake db ──────────────────────────────────────────────────────────────────
const day = 86_400_000;
const ago = (d: number) => new Date(NOW.getTime() - d * day);
type Row = Record<string, unknown> & { workspaceId: string };

const runs: Row[] = [
  // ws-a: 5 runs in the last 30 days, 2 older
  { workspaceId: "ws-a", status: "AWAITING_APPROVAL", createdAt: ago(1), completedAt: null, agentConfig: { agentSlug: "blog-writer" }, output: {} },
  { workspaceId: "ws-a", status: "AWAITING_APPROVAL", createdAt: ago(45), completedAt: null, agentConfig: { agentSlug: "x-poster" }, output: {} },
  { workspaceId: "ws-a", status: "FAILED", createdAt: ago(2), completedAt: ago(2), agentConfig: { agentSlug: "blog-writer" }, output: {} },
  { workspaceId: "ws-a", status: "COMPLETED", createdAt: ago(3), completedAt: ago(3), agentConfig: { agentSlug: "on-site-publisher" }, output: {} },
  { workspaceId: "ws-a", status: "APPROVED", createdAt: ago(10), completedAt: ago(9), agentConfig: { agentSlug: "local-seo-gbp" },
    output: { gbpPublish: { status: "published", publishedAt: ago(9).toISOString(), summary: "secret text" } } },
  // GBP run created before the window but approved inside it: counted.
  { workspaceId: "ws-a", status: "APPROVED", createdAt: ago(35), completedAt: ago(5), agentConfig: { agentSlug: "local-seo-gbp" },
    output: { gbpPublish: { status: "published", publishedAt: ago(5).toISOString() } } },
  // GBP staged, not published: an agent run in the window, but not content.
  { workspaceId: "ws-a", status: "COMPLETED", createdAt: ago(8), completedAt: ago(8), agentConfig: { agentSlug: "local-seo-gbp" },
    output: { gbpPublish: { status: "staged" } } },
  // ws-b: lots of activity that must never leak into ws-a's numbers
  ...Array.from({ length: 7 }, (): Row => ({ workspaceId: "ws-b", status: "AWAITING_APPROVAL", createdAt: ago(1), completedAt: null, agentConfig: { agentSlug: "x-poster" }, output: {} })),
  ...Array.from({ length: 5 }, (): Row => ({ workspaceId: "ws-b", status: "FAILED", createdAt: ago(1), completedAt: null, agentConfig: { agentSlug: "x-poster" }, output: {} })),
  { workspaceId: "ws-b", status: "COMPLETED", createdAt: ago(1), completedAt: ago(1), agentConfig: { agentSlug: "on-site-publisher" }, output: {} },
];
const socialPosts: Row[] = [
  { workspaceId: "ws-a", status: "PUBLISHED", publishedAt: ago(4), content: "hello world" },
  { workspaceId: "ws-a", status: "PUBLISHED", publishedAt: ago(60) },
  { workspaceId: "ws-a", status: "SCHEDULED", publishedAt: null },
  { workspaceId: "ws-b", status: "PUBLISHED", publishedAt: ago(4) },
  { workspaceId: "ws-b", status: "PUBLISHED", publishedAt: ago(4) },
];
const publishTargets: Row[] = [
  { workspaceId: "ws-a", status: "PUBLISHED", publishedAt: ago(6) },
  { workspaceId: "ws-a", status: "DRAFTED", publishedAt: null },
  { workspaceId: "ws-b", status: "PUBLISHED", publishedAt: ago(6) },
];

const seenWorkspaceIds = new Set<unknown>();
function match(r: Row, where: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(where)) {
    if (k === "workspaceId") seenWorkspaceIds.add(v);
    const val = r[k];
    if (k === "output") {
      const { path, equals } = v as { path: string[]; equals: unknown };
      let cur: unknown = val;
      for (const p of path) cur = cur && typeof cur === "object" ? (cur as Record<string, unknown>)[p] : undefined;
      if (cur !== equals) return false;
      continue;
    }
    if (v && typeof v === "object" && !(v instanceof Date)) {
      const o = v as { gte?: Date };
      if (o.gte) { if (!(val instanceof Date) || val < o.gte) return false; continue; }
      if (!val || typeof val !== "object" || !match(val as Row, v as Record<string, unknown>)) return false;
      continue;
    }
    if (val !== v) return false;
  }
  return true;
}
const unscoped: string[] = [];
const scoped = (name: string, where: Record<string, unknown>) => {
  if (typeof where.workspaceId !== "string") unscoped.push(name);
};
const db: RollupDb = {
  workspace: {
    findUnique: async ({ where }) => ({ "org-a": { id: "ws-a" }, "org-b": { id: "ws-b" } } as Record<string, { id: string }>)[where.shellOrgId] ?? null,
  },
  agentRun: {
    count: async ({ where }) => { scoped("agentRun.count", where); return runs.filter((r) => match(r, where)).length; },
    findMany: async ({ where }) => { scoped("agentRun.findMany", where); return runs.filter((r) => match(r, where)).map((r) => ({ output: r.output })); },
  },
  socialPost: { count: async ({ where }) => { scoped("socialPost.count", where); return socialPosts.filter((r) => match(r, where)).length; } },
  publishTarget: { count: async ({ where }) => { scoped("publishTarget.count", where); return publishTargets.filter((r) => match(r, where)).length; } },
};

async function call(token: string | null, query = "", o: { method?: string; scheme?: string } = {}) {
  return handleRollupRequest(
    { method: o.method ?? "GET", authorization: token === null ? null : `${o.scheme ?? "ErpAgency"} ${token}`, search: new URLSearchParams(query) },
    { db, key: shell.publicKey, now: NOW },
  );
}
const body = (r: { body: unknown }) => r.body as RollupBody;
const stat = (r: { body: unknown }, key: string) => body(r).stats.find((s) => s.key === key)?.value;

(async () => {
  // ── Valid token ─────────────────────────────────────────────────────────────
  const ok = await call(await sign());
  check("valid token → 200", ok.status === 200, ok);
  const b = body(ok);
  check("module marketing, clientOrgId = sub, provisioned", b.module === "marketing" && b.clientOrgId === "org-a" && b.provisioned === true, b);
  check("windowDays defaults to 30", b.windowDays === 30, b.windowDays);
  check("generatedAt is ISO", b.generatedAt === NOW.toISOString(), b.generatedAt);
  check("stat order", b.stats.map((s) => s.key).join(",") === "content_published,runs_awaiting_approval,agent_runs,failed_runs", b.stats.map((s) => s.key));
  check("content_published = 1 CMS + 1 social + 1 video + 2 GBP", stat(ok, "content_published") === 5, stat(ok, "content_published"));
  check("runs_awaiting_approval is a level (includes the 45-day-old run)", stat(ok, "runs_awaiting_approval") === 2, stat(ok, "runs_awaiting_approval"));
  check("agent_runs in window", stat(ok, "agent_runs") === 5, stat(ok, "agent_runs"));
  check("failed_runs in window", stat(ok, "failed_runs") === 1, stat(ok, "failed_runs"));
  check("window flags", b.stats.every((s) => s.format === "count" && s.window === (s.key !== "runs_awaiting_approval")), b.stats);
  check("alerts", JSON.stringify(b.alerts) === JSON.stringify([
    { key: "runs_awaiting_approval", label: "2 runs waiting for approval", severity: "warn" },
    { key: "failed_runs", label: "1 run failed in the last 30 days", severity: "warn" },
  ]), b.alerts);
  check("no content text leaks", !JSON.stringify(b).includes("secret") && !JSON.stringify(b).includes("hello"), b);
  check("every query scoped by workspaceId", unscoped.length === 0, unscoped);

  const d7 = await call(await sign(), "days=7");
  check("days=7 narrows the window", body(d7).windowDays === 7 && stat(d7, "content_published") === 4 && stat(d7, "agent_runs") === 3, body(d7));

  // ── Tenant isolation ────────────────────────────────────────────────────────
  seenWorkspaceIds.clear();
  const other = await call(await sign({ sub: "org-b" }));
  const ob = body(other);
  check("sub org-b → org-b's numbers only", other.status === 200 && ob.clientOrgId === "org-b"
    && stat(other, "runs_awaiting_approval") === 7 && stat(other, "failed_runs") === 5 && stat(other, "agent_runs") === 13
    && stat(other, "content_published") === 4, ob);
  check("org-b queries never touch ws-a", seenWorkspaceIds.size === 1 && seenWorkspaceIds.has("ws-b"), [...seenWorkspaceIds]);
  const tenantInQuery = await call(await sign(), "days=30&workspaceId=ws-b&org=org-b");
  check("query params cannot name a tenant", body(tenantInQuery).clientOrgId === "org-a" && stat(tenantInQuery, "runs_awaiting_approval") === 2, body(tenantInQuery));

  // ── Unknown org ─────────────────────────────────────────────────────────────
  const unknown = await call(await sign({ sub: "org-nobody" }));
  const ub = body(unknown);
  check("unknown org → provisioned:false, empty", unknown.status === 200 && ub.provisioned === false && ub.stats.length === 0 && ub.alerts.length === 0 && ub.clientOrgId === "org-nobody", ub);

  // ── Refusals: all 401 { error: "unauthorized" } ────────────────────────────
  const refuses = async (name: string, token: Promise<string> | string | null, o: { method?: string; scheme?: string } = {}) => {
    const r = await call(await token, "", o);
    check(`401 ${name}`, r.status === 401 && JSON.stringify(r.body) === '{"error":"unauthorized"}', r);
  };
  await refuses("no Authorization", null);
  await refuses("wrong scheme (ErpService)", sign(), { scheme: "ErpService" });
  await refuses("wrong typ (erp-service+jwt)", sign({ typ: "erp-service+jwt" }));
  await refuses("wrong typ (JWT)", sign({ typ: "JWT" }));
  await refuses("missing typ", sign({ typ: null }));
  await refuses("wrong aud (agency:crm)", sign({ aud: "agency:crm" }));
  await refuses("wrong aud (agency:sdr)", sign({ aud: "agency:sdr" }));
  await refuses("bare-module aud (marketing)", sign({ aud: "marketing" }));
  await refuses("aud array also naming the bare module", sign({ aud: ["agency:marketing", "marketing"] }));
  await refuses("wrong issuer", sign({ iss: "https://app.erp.io" }));
  await refuses("expired", sign({ iatOffset: -120 }));
  await refuses("lifetime over 60 s", sign({ ttl: 600 }));
  await refuses("wrong htu (mounted path)", sign({ htu: "/marketing/api/agency/rollup" }));
  await refuses("wrong htu (other route)", sign({ htu: "/api/salesdev/signals" }));
  await refuses("wrong htu (with query)", sign({ htu: "/api/agency/rollup?days=30" }));
  await refuses("wrong htm (POST token on GET)", sign({ htm: "POST" }));
  await refuses("GET token on a POST request", sign(), { method: "POST" });
  await refuses("bad signature (rogue key)", sign({ key: rogue.privateKey }));
  const good = await sign();
  await refuses("tampered payload", good.replace(/\.([^.]+)\./, (_m, p: string) => `.${p.slice(0, -2)}${p.endsWith("A") ? "B" : "A"}.`));
  await refuses("no jti", sign({ jti: false }));
  await refuses("empty sub", sign({ sub: "" }));
  // A shell hand-off token: same key and issuer, plain JWT, aud = the bare module, no htm/htu.
  const handoff = await new SignJWT({ email: "tim@dev.co", name: "Tim", org: "org-a", role: "OWNER", email_verified: true })
    .setProtectedHeader({ alg: "EdDSA", kid: "shell-1" })
    .setIssuer(SHELL_ISSUER).setAudience("marketing").setSubject("user-1").setJti(randomUUID())
    .setIssuedAt(nowSec).setExpirationTime(nowSec + 60).sign(shell.privateKey);
  await refuses("a hand-off token", handoff);
  const handoffTyped = await new SignJWT({ email: "tim@dev.co", org: "org-a", htm: "GET", htu: "/api/agency/rollup" })
    .setProtectedHeader({ alg: "EdDSA", typ: "JWT", kid: "shell-1" })
    .setIssuer(SHELL_ISSUER).setAudience("marketing").setSubject("org-a").setJti(randomUUID())
    .setIssuedAt(nowSec).setExpirationTime(nowSec + 60).sign(shell.privateKey);
  await refuses("a hand-off token carrying htm/htu", handoffTyped);
  await refuses("garbage", "not.a.jwt");

  // ── days validation ─────────────────────────────────────────────────────────
  for (const bad of ["0", "91", "-1", "abc", "7.5", "1e1", " 7", "1000"]) {
    const r = await call(await sign(), `days=${encodeURIComponent(bad)}`);
    check(`400 days=${JSON.stringify(bad)}`, r.status === 400, r);
  }
  for (const good of ["1", "90", "30"]) {
    const r = await call(await sign(), `days=${good}`);
    check(`200 days=${good}`, r.status === 200 && body(r).windowDays === Number(good), r);
  }
  check("parseDays: missing/empty → 30", parseDays(null) === 30 && parseDays("") === 30);
  const unauthBadDays = await call(await sign({ aud: "marketing" }), "");
  const unauthBadDays2 = await handleRollupRequest({ method: "GET", authorization: null, search: new URLSearchParams("days=999") }, { db, key: shell.publicKey, now: NOW });
  check("auth is checked before days (no 400 to a stranger)", unauthBadDays.status === 401 && unauthBadDays2.status === 401, unauthBadDays2);

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})();
