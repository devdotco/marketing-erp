/**
 * POST /api/brigham/performance against a real Postgres and a stubbed Google:
 * who may read which site. Needs a throwaway DATABASE_URL — these tests WRITE.
 * Run with `npm run test:performance:db`.
 */
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { encryptCredentials } from "@/lib/crypto";
import { bodyDigest } from "@/lib/auth/brigham-assertion";
import { POST } from "@/app/api/brigham/performance/route";

let failures = 0;
const check = (name: string, cond: boolean, got?: unknown) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  got: ${JSON.stringify(got)}`}`);
  if (!cond) failures += 1;
};

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
process.env.BRIGHAM_SERVICE_PUBLIC_KEY = publicKey.export({ type: "spki", format: "pem" }) as string;
process.env.GOOGLE_CLIENT_ID = "id";
process.env.GOOGLE_CLIENT_SECRET = "secret";
const PATH = "/api/brigham/performance";
const RUN = randomUUID().slice(0, 8);

const asked: string[] = [];
let refuse = "";
globalThis.fetch = (async (url: string, init: RequestInit) => {
  asked.push(String(url));
  if (String(url).includes("oauth2.googleapis.com")) return Response.json({ access_token: "fresh", expires_in: 3600, scope: "s" });
  if (refuse && String(url).includes(encodeURIComponent(refuse))) return Response.json({ error: { message: "no permission" } }, { status: 403 });
  const token = (init.headers as Record<string, string>).Authorization;
  return Response.json({ rows: [{ keys: ["k"], clicks: token === "Bearer fresh" ? 7 : 3, impressions: 10, position: 2 }] });
}) as typeof fetch;

async function call(act: { sub: string; email: string }, body: object, o: { sent?: string } = {}) {
  const raw = JSON.stringify(body);
  const iat = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ htm: "POST", htu: PATH, bdy: bodyDigest(raw), act })
    .setProtectedHeader({ alg: "EdDSA", typ: "erp-service+jwt" }).setIssuer("https://app.erp.io/brigham").setAudience("marketing")
    .setSubject("any-org").setJti(randomUUID()).setIssuedAt(iat).setExpirationTime(iat + 60).sign(privateKey);
  asked.length = 0;
  const res = await POST(new NextRequest(`http://localhost${PATH}`, { method: "POST", body: o.sent ?? raw, headers: { authorization: `ErpService ${token}` } }));
  return { status: res.status, json: await res.json() as any };
}

(async () => {
  const user = (n: string, shell: string | null) => prisma.user.create({ data: { email: `${n}-${RUN}@example.test`, name: n, shellUserId: shell && `${shell}-${RUN}` } });
  const [ann, bob, old] = await Promise.all([user("ann", "s-ann"), user("bob", "s-bob"), user("old", null)]);
  const ws = async (slug: string, members: string[], property: string | null, expired = false) => {
    const w = await prisma.workspace.create({ data: { name: `${slug} ${RUN}`, slug: `${slug}-${RUN}`, members: { create: members.map((userId) => ({ userId, role: "VIEWER" as const })) } } });
    await prisma.integration.create({ data: { workspaceId: w.id, provider: "GOOGLE_SEARCH_CONSOLE", scopes: [], encryptedCredentials: await encryptCredentials({ access_token: "old", refresh_token: "r", expires_at: expired ? 1 : Date.now() + 3e6, scope: "s", ...(property ? { property_url: property } : {}) }) } });
    return w;
  };
  await ws("alpha", [ann.id, old.id], "https://alpha.test/");
  await ws("beta", [ann.id, bob.id], "sc-domain:beta.test", true);
  await ws("secret", [bob.id], "https://secret.test/");
  await ws("unset", [ann.id], null);
  const A = { sub: `s-ann-${RUN}`, email: ann.email! };
  const base = { source: "search_console" };

  let r = await call(A, base);
  check("every site they belong to, and no other", r.json.available.map((a: any) => a.site).join() === `alpha.test,beta.test,unset ${RUN}`, r.json);
  check("the other person's site is never asked for", !asked.some((u) => u.includes("secret.test")), asked);
  check("an expired token is refreshed first", r.json.sites[1].totals.current.clicks === 7 && r.json.sites[0].totals.current.clicks === 3, r.json.sites);
  check("a connection with no property says so", /no property was chosen/.test(r.json.sites[2].error), r.json.sites[2]);
  check("no credential in the answer", !/access_token|refresh|fresh|Bearer/.test(JSON.stringify(r.json)));

  r = await call(A, { ...base, site: "secret.test", by: "query" });
  check("naming someone else's site finds nothing", r.status === 200 && r.json.sites.length === 0 && /No site called/.test(r.json.note) && asked.length === 0, r.json);
  r = await call(A, { ...base, site: "Alpha.test", by: "query" });
  check("one site, broken down", r.json.sites.length === 1 && r.json.sites[0].rows[0].key === "k", r.json);
  r = await call(A, { ...base, by: "query" });
  check("a breakdown needs one site", r.json.sites.length === 0 && /Choose one site/.test(r.json.note) && asked.length === 0, r.json);
  r = await call(A, { source: "google_ads", site: "alpha.test" });
  check("a source that is not connected says where to connect it", /Google Ads is not connected for alpha\.test.*integrations/.test(r.json.note), r.json.note);

  refuse = "https://alpha.test/";
  r = await call(A, base);
  check("one site failing does not hide the others", /403: no permission/.test(r.json.sites[0].error) && r.json.sites[1].totals, r.json.sites);
  refuse = "";

  check("a linked account is never reached by its email alone", (await call({ sub: "someone-else", email: ann.email! }, base)).status === 404);
  r = await call({ sub: "new-shell-id", email: old.email!.toUpperCase() }, base);
  check("an account not linked yet is found by email", r.json.available?.length === 1, r.json);
  check("a changed body is refused", (await call(A, base, { sent: '{"source":"analytics"}' })).status === 401);
  for (const [name, body] of Object.entries({
    "a breakdown the source lacks": { ...base, by: "keyword" }, "a date that is not one": { ...base, from: "2026-02-30" },
    "dates the wrong way round": { ...base, from: "2026-12-02", to: "2026-12-01" }, "more than a year": { ...base, from: "2024-01-01", to: "2026-01-01" },
    "gained without a comparison": { ...base, by: "query", order: "gained", compare: "none" }, "an unknown source": { source: "bing" },
  })) check(`refuses ${name}`, (await call(A, body)).status === 400);

  await prisma.$disconnect();
  if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
  console.log("\nall passed");
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
