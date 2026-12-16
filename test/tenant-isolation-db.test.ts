/**
 * Cross-tenant isolation, against a real Postgres and the app's real route
 * handlers, server actions and auth. Needs DATABASE_URL pointing at a LOCAL
 * throwaway database with the schema pushed — these tests WRITE (the env module
 * refuses any non-local host). Run with `npm run test:tenancy:db`.
 *
 * How Marketing scopes tenants — what these tests attack:
 *   - The tenant is a Workspace; access is a WorkspaceMember row (userId,
 *     workspaceId, role). There is no Prisma extension, middleware or RLS: every
 *     handler scopes by hand, either `requireWorkspaceAccess(ws)` (membership +
 *     role, lib/actions/workspace.ts) or `where: { id, workspaceId }`.
 *   - The ACTIVE workspace is the unsigned `active_workspace_id` cookie, which
 *     getActiveWorkspaceId() re-checks against membership on every read.
 *   - There is NO agency/client hierarchy (no parent workspace in
 *     prisma/schema.prisma). An "agency" reaches its clients only by being a
 *     member of each client workspace; that is what agency user `agnes` models.
 *
 * Tenants: agency A with clients C1 and C2 (agnes is a member of all three),
 * unrelated agency B with client C3, and a plain tenant T. `cleo` is a member
 * of C1 only.
 *
 * Only `next/headers` is faked (test/fakes/next-headers.ts): a cookie jar that
 * stands in for the browser. The session cookie is a real NextAuth JWT, decoded
 * by the real auth() and getServerSession().
 */
import { brighamKeys, JWKS_PORT, shellKeys } from "./fakes/tenant-env";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { encode } from "@auth/core/jwt";
import { SignJWT, exportJWK } from "jose";
import { NextRequest } from "next/server";
import { testCookies } from "./fakes/next-headers";
import { prisma } from "@/lib/prisma";
import { getActiveWorkspaceId, getUserWorkspaces, resolveWorkspaceId, setActiveWorkspace } from "@/lib/actions/workspace";
import { ACTIVE_WORKSPACE_COOKIE } from "@/lib/active-workspace";
import { bodyDigest } from "@/lib/auth/brigham-assertion";
import { verifyShellToken } from "@/lib/shell-token";
import { provisionFromShell } from "@/lib/shell-provision";
import * as runsRoute from "@/app/api/runs/route";
import * as runRoute from "@/app/api/runs/[runId]/route";
import * as rejectRoute from "@/app/api/runs/[runId]/reject/route";
import * as assetRoute from "@/app/api/assets/[id]/route";
import * as postsRoute from "@/app/api/social/posts/route";
import * as postRoute from "@/app/api/social/posts/[id]/route";
import * as promptsRoute from "@/app/api/visibility/prompts/route";
import * as settingsRoute from "@/app/api/settings/workspace/route";
import * as brighamRoute from "@/app/api/brigham/activity/route";

let failures = 0;
const check = (name: string, cond: boolean, got?: unknown) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  got: ${JSON.stringify(got)}`}`);
  if (!cond) failures += 1;
};

const SESSION_COOKIE = "next-auth.session-token";
const tag = Date.now().toString(36);

// ── Acting as someone ────────────────────────────────────────────────────────
async function sessionCookie(userId: string, email: string, secret = process.env.NEXTAUTH_SECRET!) {
  return encode({ token: { sub: userId, email, name: email }, secret, salt: SESSION_COOKIE });
}
/** Set the browser's cookies for the next call: a signed-in user, and optionally an active workspace. */
async function as(user: { id: string; email: string } | null, activeWorkspaceId?: string) {
  const c: Record<string, string> = {};
  if (user) c[SESSION_COOKIE] = await sessionCookie(user.id, user.email);
  if (activeWorkspaceId) c[ACTIVE_WORKSPACE_COOKIE] = activeWorkspaceId;
  testCookies.reset(c);
}

const req = (path: string, init?: { method?: string; body?: unknown; headers?: Record<string, string>; raw?: string }) =>
  new NextRequest(new URL(`http://localhost:3000/marketing${path}`), {
    method: init?.method ?? "GET",
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
    body: init?.raw ?? (init?.body !== undefined ? JSON.stringify(init.body) : undefined),
  });
const params = <T,>(p: T) => ({ params: Promise.resolve(p) });

type Outcome = { status: number; body: unknown } | { threw: string };
async function call(fn: () => Promise<Response>): Promise<Outcome> {
  try {
    // A handler that gets past its tenant check may go on to enqueue work on Redis, which is not
    // running here and would hang forever. Hanging means it was NOT refused: report it as such.
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<Response>((resolve) => {
      timer = setTimeout(() => resolve(new Response("handler did not answer: got past its access check", { status: 599 })), 10_000);
    });
    const res = await Promise.race([fn(), timeout]).finally(() => clearTimeout(timer));
    const text = await res.text();
    let body: unknown = text;
    try { body = JSON.parse(text); } catch { /* bytes */ }
    return { status: res.status, body };
  } catch (err) {
    return { threw: (err as Error).message };
  }
}
/** Refused: the handler threw (Next answers 500) or answered 4xx. Never a 2xx. */
const refused = (o: Outcome) => "threw" in o || (o.status >= 400 && o.status < 500);
const ok = (o: Outcome) => !("threw" in o) && o.status >= 200 && o.status < 300;

async function main() {
  // ── JWKS for the shell's hand-off tokens ───────────────────────────────────
  const jwk = { ...(await exportJWK(shellKeys.publicKey)), kid: "shell-test", alg: "EdDSA", use: "sig" };
  const jwksServer = createServer((_q, r) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ keys: [jwk] })); });
  await new Promise<void>((resolve) => jwksServer.listen(JWKS_PORT, "127.0.0.1", resolve));

  // ── Fixture ────────────────────────────────────────────────────────────────
  const ws = async (name: string) =>
    prisma.workspace.create({ data: { name: `${name} ${tag}`, slug: `${name.toLowerCase()}-${tag}`, shellOrgId: `org-${name.toLowerCase()}-${tag}` } });
  const [A, C1, C2, B, C3, T] = await Promise.all(["A", "C1", "C2", "B", "C3", "T"].map(ws));
  const all = { A, C1, C2, B, C3, T };

  const user = async (n: string) => prisma.user.create({ data: { email: `${n}-${tag}@example.test`, name: n, shellUserId: `shell-${n}-${tag}` } });
  const agnes = await user("agnes"); // agency A staff, reaches A, C1, C2
  const cleo = await user("cleo"); // client C1 staff only
  const bob = await user("bob"); // agency B, reaches B, C3
  const member = (u: { id: string }, w: { id: string }, role: "WORKSPACE_ADMIN" | "OPERATOR" | "VIEWER" = "WORKSPACE_ADMIN") =>
    prisma.workspaceMember.create({ data: { userId: u.id, workspaceId: w.id, role } });
  await Promise.all([member(agnes, A), member(agnes, C1), member(agnes, C2), member(cleo, C1), member(bob, B), member(bob, C3)]);

  // One of each core record in every tenant.
  type Recs = { run: string; asset: string; account: string; post: string; prompt: string };
  const recs: Record<string, Recs> = {};
  for (const [key, w] of Object.entries(all)) {
    const cfg = await prisma.agentConfig.create({ data: { workspaceId: w.id, agentSlug: "blog-writer", enabled: true } });
    const run = await prisma.agentRun.create({ data: { workspaceId: w.id, agentConfigId: cfg.id, status: "AWAITING_APPROVAL", input: { topic: `secret topic ${key}` } } });
    const asset = await prisma.generatedAsset.create({ data: { workspaceId: w.id, runId: run.id, mimeType: "image/png", bytes: Buffer.from(`bytes-${key}`), alt: key, prompt: key } });
    const account = await prisma.socialAccount.create({
      data: { workspaceId: w.id, platform: "LINKEDIN", platformAccountId: `li-${key}-${tag}`, displayName: `acct ${key}`, accessToken: "x", expiresAt: new Date(Date.now() + 86_400_000) },
    });
    const post = await prisma.socialPost.create({ data: { workspaceId: w.id, socialAccountId: account.id, content: `post of ${key}`, status: "SCHEDULED", scheduledAt: new Date(Date.now() + 86_400_000) } });
    const prompt = await prisma.trackedPrompt.create({ data: { workspaceId: w.id, text: `prompt ${key}` } });
    recs[key] = { run: run.id, asset: asset.id, account: account.id, post: post.id, prompt: prompt.id };
  }

  // ═══ 1. Selecting the active tenant ═════════════════════════════════════════
  // agnes's reach is exactly A, C1, C2.
  await as(agnes);
  const reach = (await getUserWorkspaces()).map((w) => w.id).sort();
  check("agency user's workspace list is exactly A, C1, C2", JSON.stringify(reach) === JSON.stringify([A.id, C1.id, C2.id].sort()), reach);

  for (const k of ["A", "C1", "C2"] as const) {
    await as(agnes, all[k].id);
    check(`agency user may select ${k} as active`, (await getActiveWorkspaceId()) === all[k].id);
  }
  for (const k of ["C3", "B", "T"] as const) {
    await as(agnes, all[k].id); // a hand-edited cookie
    const active = await getActiveWorkspaceId();
    const resolved = await resolveWorkspaceId();
    check(`tampered cookie naming ${k} is ignored by getActiveWorkspaceId (agency user)`, active === null, active);
    check(`tampered cookie naming ${k} falls back to the user's own workspace in resolveWorkspaceId`, resolved === A.id, resolved);
  }
  for (const k of ["C2", "A", "C3", "T"] as const) {
    await as(cleo, all[k].id);
    check(`client user's cookie naming ${k} is ignored`, (await getActiveWorkspaceId()) === null);
    check(`client user resolves to C1 regardless of a cookie naming ${k}`, (await resolveWorkspaceId()) === C1.id);
  }

  // The switcher action refuses to write a cookie for a workspace you are not in.
  await as(agnes, C1.id);
  await setActiveWorkspace(C3.id);
  check("setActiveWorkspace(C3) by the agency user leaves the cookie unchanged", testCookies.get(ACTIVE_WORKSPACE_COOKIE) === C1.id, testCookies.get(ACTIVE_WORKSPACE_COOKIE));
  await setActiveWorkspace(C2.id);
  check("setActiveWorkspace(C2) by the agency user writes it", testCookies.get(ACTIVE_WORKSPACE_COOKIE) === C2.id);

  // A session cookie forged with another secret names nobody.
  testCookies.reset({ [SESSION_COOKIE]: await sessionCookie(bob.id, bob.email, "not-the-secret-not-the-secret-not-the-secret"), [ACTIVE_WORKSPACE_COOKIE]: C3.id });
  check("a session JWT signed with the wrong secret selects no workspace", (await getActiveWorkspaceId()) === null);
  const forgedRuns = await call(() => runsRoute.GET(req("/api/runs")));
  check("a session JWT signed with the wrong secret is 401 at the API", "status" in forgedRuns && forgedRuns.status === 401, forgedRuns);

  // ═══ 2. Direct-by-id reads ══════════════════════════════════════════════════
  for (const k of ["C1", "C2", "A"] as const) {
    await as(agnes, C1.id);
    const r = await call(() => runRoute.GET(req(`/api/runs/${recs[k].run}`), params({ runId: recs[k].run })));
    check(`agency user can read ${k}'s run by id`, ok(r), r);
  }
  for (const k of ["C3", "B", "T"] as const) {
    await as(agnes, C1.id);
    const r = await call(() => runRoute.GET(req(`/api/runs/${recs[k].run}`), params({ runId: recs[k].run })));
    check(`agency user cannot read ${k}'s run by id`, refused(r), r);
    const a = await call(() => assetRoute.GET(req(`/api/assets/${recs[k].asset}`), params({ id: recs[k].asset })));
    check(`agency user cannot fetch ${k}'s generated asset bytes`, refused(a) && !JSON.stringify(a).includes(`bytes-${k}`), a);
  }
  for (const k of ["C2", "A", "C3"] as const) {
    await as(cleo, C1.id);
    const r = await call(() => runRoute.GET(req(`/api/runs/${recs[k].run}`), params({ runId: recs[k].run })));
    check(`client C1 cannot read sibling/parent/foreign ${k}'s run by id`, refused(r), r);
    const a = await call(() => assetRoute.GET(req(`/api/assets/${recs[k].asset}`), params({ id: recs[k].asset })));
    check(`client C1 cannot fetch ${k}'s generated asset`, refused(a), a);
  }

  // ═══ 3. Lists stay inside the tenant ════════════════════════════════════════
  await as(cleo, C1.id);
  const myRuns = await call(() => runsRoute.GET(req("/api/runs")));
  const myRunIds = ok(myRuns) ? ((myRuns as { body: { runs: Array<{ id: string }> } }).body.runs.map((r) => r.id)) : [];
  check("client C1's run list is exactly C1's run", JSON.stringify(myRunIds) === JSON.stringify([recs.C1.run]), myRuns);
  for (const k of ["C2", "A", "C3"] as const) {
    const r = await call(() => runsRoute.GET(req(`/api/runs?workspaceId=${all[k].id}`)));
    check(`client C1 cannot list ${k}'s runs via ?workspaceId=`, refused(r), r);
  }
  await as(cleo, C2.id); // tampered cookie: the API falls through to "no workspace", never C2
  const tamperedList = await call(() => runsRoute.GET(req("/api/runs")));
  check("client C1 with a cookie naming C2 does not get C2's runs", refused(tamperedList) && !JSON.stringify(tamperedList).includes(recs.C2.run), tamperedList);

  await as(cleo, C1.id);
  const posts = await call(() => postsRoute.GET(req(`/api/social/posts?accountId=${recs.C2.account}`)));
  check("filtering the social queue by a sibling's account id returns nothing", ok(posts) && Array.isArray((posts as { body: unknown[] }).body) && (posts as { body: unknown[] }).body.length === 0, posts);

  // ═══ 4. Writes cannot land in another tenant ════════════════════════════════
  await as(cleo, C1.id);
  const runsBefore = await prisma.agentRun.count({ where: { workspaceId: C2.id } });
  const startForeign = await call(() => runsRoute.POST(req("/api/runs", { method: "POST", body: { workspaceId: C2.id, agentSlug: "blog-writer", input: { topic: "x" } } })));
  check("client C1 cannot start a run in sibling C2 by naming it in the body", refused(startForeign), startForeign);
  check("…and no run was created in C2", (await prisma.agentRun.count({ where: { workspaceId: C2.id } })) === runsBefore);

  const rej = await call(() => rejectRoute.POST(req(`/api/runs/${recs.C2.run}/reject`, { method: "POST", body: { reason: "x" } }), params({ runId: recs.C2.run })));
  check("client C1 cannot reject sibling C2's run", refused(rej), rej);
  check("…and C2's run is still awaiting approval", (await prisma.agentRun.findUnique({ where: { id: recs.C2.run } }))?.status === "AWAITING_APPROVAL");

  const patch = await call(() => postRoute.PATCH(req(`/api/social/posts/${recs.C3.post}`, { method: "PATCH", body: { content: "pwned", status: "PUBLISHED" } }), params({ id: recs.C3.post })));
  check("client C1 cannot edit foreign C3's social post by id", refused(patch), patch);
  const del = await call(() => postRoute.DELETE(req(`/api/social/posts/${recs.C2.post}`, { method: "DELETE" }), params({ id: recs.C2.post })));
  check("client C1 cannot delete sibling C2's social post by id", refused(del), del);
  const c3post = await prisma.socialPost.findUnique({ where: { id: recs.C3.post } });
  check("…C3's post is untouched and C2's still exists",
    c3post?.content === "post of C3" && c3post.status === "SCHEDULED" && !!(await prisma.socialPost.findUnique({ where: { id: recs.C2.post } })));

  const smuggle = await call(() => postsRoute.POST(req("/api/social/posts", { method: "POST", body: { socialAccountId: recs.C2.account, content: "via your account" } })));
  check("client C1 cannot queue a post on sibling C2's LinkedIn account", refused(smuggle), smuggle);
  check("…no post was created on C2's account", (await prisma.socialPost.count({ where: { socialAccountId: recs.C2.account } })) === 1);

  // Mixed ids: your own workspaceId (passes the role check) with another tenant's record id.
  const mixed = await call(() => promptsRoute.PATCH(req("/api/visibility/prompts", { method: "PATCH", body: { workspaceId: C1.id, id: recs.C2.prompt, active: false, topic: "hijacked" } })));
  check("own workspaceId + sibling's prompt id is refused", refused(mixed), mixed);
  const c2prompt = await prisma.trackedPrompt.findUnique({ where: { id: recs.C2.prompt } });
  check("…C2's prompt is unchanged", c2prompt?.active === true && c2prompt.topic === null, c2prompt);

  const rename = await call(() => settingsRoute.PATCH(req("/api/settings/workspace", { method: "PATCH", body: { workspaceId: A.id, name: "renamed by client" } })));
  check("client C1 cannot rename its agency's workspace A", refused(rename), rename);
  check("…A's name is unchanged", (await prisma.workspace.findUnique({ where: { id: A.id } }))?.name === `A ${tag}`);

  await as(agnes, C1.id);
  const agencyForeign = await call(() => settingsRoute.PATCH(req("/api/settings/workspace", { method: "PATCH", body: { workspaceId: C3.id, name: "renamed by other agency" } })));
  check("agency A cannot rename agency B's client C3", refused(agencyForeign), agencyForeign);
  const agencyOwn = await call(() => settingsRoute.PATCH(req("/api/settings/workspace", { method: "PATCH", body: { workspaceId: C2.id, name: `C2 ${tag}` } })));
  check("agency A can administer its own client C2 (control: the route works)", ok(agencyOwn), agencyOwn);

  // ═══ 5. Service callers carrying a tenant (Brigham assertion) ═══════════════
  const PATH = "/api/brigham/activity";
  const brigham = async (orgId: string, act: { sub: string; email: string }) => {
    const raw = JSON.stringify({ view: "overview" });
    const iat = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ htm: "POST", htu: PATH, bdy: bodyDigest(raw), act })
      .setProtectedHeader({ alg: "EdDSA", typ: "erp-service+jwt" }).setIssuer("https://app.erp.io/brigham")
      .setAudience("marketing").setSubject(orgId).setJti(randomUUID()).setIssuedAt(iat).setExpirationTime(iat + 60)
      .sign(brighamKeys.privateKey);
    return call(() => brighamRoute.POST(req(PATH, { method: "POST", raw, headers: { authorization: `ErpService ${token}` } })));
  };
  const asActor = (u: typeof agnes) => ({ sub: u.shellUserId!, email: u.email });

  const own = await brigham(C1.shellOrgId!, asActor(cleo));
  const ownBody = JSON.stringify(own);
  check("Brigham as cleo@C1 sees C1's queue (control)", ok(own) && ownBody.includes(recs.C1.run), own);
  check("…and nothing of C2, A or C3", !ownBody.includes(recs.C2.run) && !ownBody.includes(recs.A.run) && !ownBody.includes(recs.C3.run));
  for (const k of ["C2", "A", "C3"] as const) {
    const r = await brigham(all[k].shellOrgId!, asActor(cleo));
    check(`Brigham assertion for org ${k} acting as cleo (not a member) is refused`, refused(r) && !JSON.stringify(r).includes(recs[k].run), r);
  }
  const agencyToC3 = await brigham(C3.shellOrgId!, asActor(agnes));
  check("Brigham assertion for C3 acting as the agency A user is refused", refused(agencyToC3), agencyToC3);

  // ═══ 6. Shell hand-off: the org claim selects the tenant ════════════════════
  const shellToken = async (claims: Record<string, unknown>, o: { key?: typeof shellKeys.privateKey; aud?: string } = {}) => {
    const iat = Math.floor(Date.now() / 1000);
    return new SignJWT(claims).setProtectedHeader({ alg: "EdDSA", kid: "shell-test" })
      .setIssuer("https://app.vb.co").setAudience(o.aud ?? "marketing").setSubject(cleo.shellUserId!)
      .setIssuedAt(iat).setExpirationTime(iat + 60).sign(o.key ?? shellKeys.privateKey);
  };
  const base = { email: cleo.email, name: "cleo", email_verified: true, role: "ADMIN" };

  const good = await verifyShellToken(await shellToken({ ...base, org: C1.shellOrgId }));
  check("a shell token for C1 verifies and names C1", good.org === C1.shellOrgId);

  const { generateKeyPairSync } = await import("node:crypto");
  const rogue = generateKeyPairSync("ed25519");
  let threw = false;
  try { await verifyShellToken(await shellToken({ ...base, org: C3.shellOrgId }, { key: rogue.privateKey })); } catch { threw = true; }
  check("a token claiming org C3 signed by any key but the shell's is refused", threw);
  threw = false;
  try { await verifyShellToken(await shellToken({ ...base, org: C3.shellOrgId }, { aud: "crm" })); } catch { threw = true; }
  check("a CRM-audience token replayed at Marketing is refused", threw);

  const membershipsBefore = await prisma.workspaceMember.findMany({ where: { userId: cleo.id }, select: { workspaceId: true } });
  const landed = await provisionFromShell(good);
  const membershipsAfter = await prisma.workspaceMember.findMany({ where: { userId: cleo.id }, select: { workspaceId: true } });
  check("provisioning from a C1 token lands in C1", landed.workspaceId === C1.id, landed.workspaceId);
  check("…and grants nothing anywhere else", membershipsAfter.length === membershipsBefore.length && membershipsAfter.every((m) => m.workspaceId === C1.id), membershipsAfter);

  // ── Done ───────────────────────────────────────────────────────────────────
  jwksServer.close();
  await prisma.$disconnect();
  if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
  console.log("\nall passed");
  process.exit(0); // a leaked handler may have left a Redis client retrying
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect().catch(() => {});
  process.exit(1);
});
