/**
 * SalesDeveloper → Marketing signals: only an assertion SalesDeveloper signed,
 * for Marketing, for THIS request, once; and only the asking organization's
 * live (never simulated) outbound signals. No network, no database (in-memory
 * fake db). Run with `npm run test:salesdev`.
 */
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { bodyDigest } from "@/lib/auth/brigham-assertion";
import { verifySalesdevAssertion } from "@/lib/auth/salesdev-assertion";
import { handleSignalsRequest, normalizeDomain, SIMULATION_RETIRED_AT, type SignalsDb, type Signal } from "@/lib/salesdev/signals";

let failures = 0;
const check = (name: string, cond: boolean, got?: unknown) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  got: ${JSON.stringify(got)}`}`);
  if (!cond) failures += 1;
};

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const PEM = publicKey.export({ type: "spki", format: "pem" }).toString();
const MOUNTED = "/marketing/api/salesdev/signals";

type SignOpts = { aud?: string; iss?: string; typ?: string; kid?: string; method?: string; path?: string; body?: string; ttl?: number; iatOffset?: number; key?: typeof privateKey; sub?: string };
async function sign(o: SignOpts = {}) {
  const iat = Math.floor(Date.now() / 1000) + (o.iatOffset ?? 0);
  return new SignJWT({ htm: o.method ?? "GET", htu: o.path ?? MOUNTED, bdy: bodyDigest(o.body ?? "") })
    .setProtectedHeader({ alg: "EdDSA", typ: o.typ ?? "erp-service+jwt", kid: o.kid ?? "salesdev-1" })
    .setIssuer(o.iss ?? "https://app.erp.io/sdr").setAudience(o.aud ?? "marketing").setSubject(o.sub ?? "org-a")
    .setJti(randomUUID()).setIssuedAt(iat).setExpirationTime(iat + (o.ttl ?? 60))
    .sign(o.key ?? privateKey);
}

// ── Fake db ──────────────────────────────────────────────────────────────────
const NOT_NULL = Symbol("AnyNull");
type Row = Record<string, unknown> & { id: string; workspaceId: string };
const t = (iso: string) => new Date(iso);
const after = SIMULATION_RETIRED_AT.getTime();
const at = (mins: number) => new Date(after + 86_400_000 + mins * 60_000); // a day after the cutoff

function prospect(id: string, ws: string, o: Partial<Row> = {}): Row {
  return {
    id, workspaceId: ws, playId: `play-${ws}`, firstName: "Ann", lastName: "Lee", email: `${id}@acme.io`,
    company: "Acme Inc", companyDomain: "https://www.Acme.io/about", score: 72, channel: "EMAIL_ONLY", status: "PENDING",
    sourceSignal: { source: "sec_form_d", primarySignal: "Filed Form D: $5M raise" }, intelligence: { scoring: {} },
    createdAt: at(0), updatedAt: at(1), emailRepliedAt: null, linkedInRepliedAt: null, interestedAt: null, meetingBookedAt: null,
    play: { name: "Form D founders" }, ...o,
  };
}

const rows: Row[] = [
  prospect("a1", "ws-a", { updatedAt: at(10) }),
  prospect("a2", "ws-a", { updatedAt: at(20), score: 55, emailRepliedAt: at(30), interestedAt: at(40), status: "INTERESTED" }),
  prospect("a3", "ws-a", { updatedAt: at(50), intelligence: null, score: 0 }), // sourced, never scored
  // Created while Scout still simulated: excluded however it was touched later.
  prospect("a-sim", "ws-a", { createdAt: t("2026-09-10T00:00:00Z"), updatedAt: at(60), emailRepliedAt: at(61) }),
  prospect("b1", "ws-b", { updatedAt: at(15), company: "Other Co", companyDomain: "other.co" }),
];

const calls: Record<string, unknown>[] = [];
function match(r: Row, where: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(where)) {
    const val = r[k];
    if (v && typeof v === "object" && !(v instanceof Date)) {
      const o = v as { gt?: Date; gte?: Date; not?: unknown };
      if (o.gt) { if (!(val instanceof Date) || val <= o.gt) return false; }
      if (o.gte) { if (!(val instanceof Date) || val < o.gte) return false; }
      if (o.not === NOT_NULL) { if (val === null || val === undefined) return false; }
      continue;
    }
    if (val !== v) return false;
  }
  return true;
}
const db: SignalsDb = {
  workspace: {
    findUnique: async ({ where }) => ({ "org-a": { id: "ws-a" }, "org-b": { id: "ws-b" } } as Record<string, { id: string }>)[where.shellOrgId] ?? null,
  },
  outboundProspect: {
    findMany: async ({ where, orderBy, take }) => {
      calls.push(where);
      const [field] = Object.keys(orderBy[0]);
      return rows.filter((r) => match(r, where))
        .sort((x, y) => +(x[field] as Date) - +(y[field] as Date) || x.id.localeCompare(y.id))
        .slice(0, take);
    },
  },
};

async function call(token: string | null, query = "", o: { method?: string; body?: string; key?: () => Promise<never> } = {}) {
  return handleSignalsRequest(
    { method: o.method ?? "GET", authorization: token === null ? null : `ErpService ${token}`, body: o.body ?? "", search: new URLSearchParams(query) },
    { db, jsonNotNull: NOT_NULL, ...(o.key ? { key: o.key } : {}) },
  );
}
const sigs = (r: { body: unknown }) => (r.body as { signals: Signal[] }).signals;
const nxt = (r: { body: unknown }) => (r.body as { next: string | null }).next;

(async () => {
  // ── Verifier ────────────────────────────────────────────────────────────────
  delete process.env.SALESDEV_SERVICE_PUBLIC_KEY;
  check("refuses when SALESDEV_SERVICE_PUBLIC_KEY is unset", (await call(await sign())).status === 401);
  process.env.SALESDEV_SERVICE_PUBLIC_KEY = PEM.replace(/\n/g, "\\n"); // as Coolify stores it

  const req = { method: "GET", path: "/api/salesdev/signals", body: "" };
  const v = await verifySalesdevAssertion(await sign(), req, publicKey);
  check("accepts a correct one (mounted htu)", v.shellOrgId === "org-a", v);
  const v2 = await verifySalesdevAssertion(await sign({ path: "/api/salesdev/signals" }), req, publicKey);
  check("accepts the unmounted htu Brigham uses", v2.shellOrgId === "org-a", v2);

  const refuses = async (name: string, o: SignOpts) => {
    const r = await call(await sign(o));
    check(`refuses ${name}`, r.status === 401, r);
  };
  await refuses("wrong aud", { aud: "crm" });
  await refuses("wrong iss (Brigham)", { iss: "https://app.erp.io/brigham" });
  await refuses("expired", { iatOffset: -600 });
  await refuses("lifetime over 120s", { ttl: 600 });
  await refuses("digest mismatch", { body: '{"x":1}' });
  await refuses("another endpoint", { path: "/marketing/api/brigham/activity" });
  await refuses("another method", { method: "POST" });
  await refuses("the wrong key", { key: other.privateKey });
  await refuses("another kid", { kid: "brigham-1" });
  await refuses("another token type", { typ: "JWT" });
  check("refuses no Authorization header", (await call(null)).status === 401);

  const tok = await sign();
  check("first use → 200", (await call(tok)).status === 200);
  const replay = await call(tok);
  check("replay → 401", replay.status === 401 && (replay.body as { error: string }).error === "replayed", replay);

  check("unknown org → 404", (await call(await sign({ sub: "org-zzz" }))).status === 404);
  check("bad limit → 400", (await call(await sign(), "limit=500")).status === 400);
  check("bad since → 400", (await call(await sign(), "since=nope")).status === 400);

  // ── Mapping, isolation, simulation ─────────────────────────────────────────
  calls.length = 0;
  const r = await call(await sign());
  const s = sigs(r);
  check("200 with signals", r.status === 200 && Array.isArray(s), r);
  check("every query is scoped to the asking workspace", calls.length > 0 && calls.every((w) => w.workspaceId === "ws-a"), calls);
  check("isolation: no other workspace's prospect", !s.some((x) => x.externalId.includes("b1")), s.map((x) => x.externalId));
  const b = sigs(await call(await sign({ sub: "org-b" })));
  check("org-b sees only its own", b.length === 1 && b[0].externalId === "prospect:b1:72" && b[0].domain === "other.co", b);
  check("simulation-era prospect excluded", !s.some((x) => x.externalId.includes("a-sim")), s.map((x) => x.externalId));
  check("every query excludes pre-cutoff rows", calls.every((w) => (w.createdAt as { gte: Date }).gte.getTime() === after));
  check("unscored prospect excluded", !s.some((x) => x.externalId.startsWith("prospect:a3")));
  check("expected signals, oldest first",
    JSON.stringify(s.map((x) => x.externalId)) === JSON.stringify(["prospect:a1:72", "prospect:a2:55", "prospect:a2:replied:email", "prospect:a2:status:interested"]),
    s.map((x) => x.externalId));
  const a1 = s[0];
  check("scored mapping", a1.kind === "marketing.prospect_scored" && a1.title === "Outbound prospect scored 72: Form D founders"
    && a1.domain === "acme.io" && a1.companyName === "Acme Inc" && a1.personEmail === "a1@acme.io" && a1.personName === "Ann Lee"
    && a1.url === "https://app.erp.io/marketing/outbound" && a1.occurredAt === at(10).toISOString()
    && a1.detail.score === 72 && a1.detail.sourceSignal === "SEC Form D capital raise" && a1.detail.playId === "play-ws-a", a1);
  check("replied + status kinds", s[2].kind === "marketing.prospect_replied" && s[2].detail.channel === "email" && s[3].kind === "marketing.prospect_status" && s[3].detail.status === "INTERESTED", s.slice(2));
  check("titles ≤120 chars", s.every((x) => x.title.length <= 120));
  check("not full → next null", nxt(r) === null);

  // ── Paging ─────────────────────────────────────────────────────────────────
  const p1 = await call(await sign(), "limit=2");
  check("page 1 has 2 and next = last occurredAt", sigs(p1).length === 2 && nxt(p1) === sigs(p1)[1].occurredAt, p1.body);
  const p2 = await call(await sign(), `limit=2&since=${encodeURIComponent(nxt(p1)!)}`);
  check("page 2 continues strictly after", sigs(p2).map((x) => x.externalId).join() === "prospect:a2:replied:email,prospect:a2:status:interested", p2.body);
  const p3 = await call(await sign(), `limit=2&since=${encodeURIComponent(sigs(p2)[1].occurredAt)}`);
  check("past the end → empty, next null", sigs(p3).length === 0 && nxt(p3) === null, p3.body);

  // A full page never splits signals that share a timestamp.
  rows.push(prospect("a4", "ws-a", { updatedAt: at(100) }), prospect("a5", "ws-a", { updatedAt: at(100) }));
  const q1 = await call(await sign(), `limit=1&since=${encodeURIComponent(at(99).toISOString())}`);
  check("tie group larger than page is returned, not looped", sigs(q1).length === 1 && nxt(q1) === at(100).toISOString(), q1.body);
  const q3 = await call(await sign(), `limit=2&since=${encodeURIComponent(at(30).toISOString())}`);
  check("trailing tie group deferred to next page", sigs(q3).map((x) => x.externalId).join() === "prospect:a2:status:interested" && nxt(q3) === at(40).toISOString(), q3.body);

  check("normalizeDomain", normalizeDomain("HTTPS://WWW.Foo.com/x?y") === "foo.com" && normalizeDomain("not a domain") === null && normalizeDomain(null) === null);

  if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
  console.log("\nall passed");
})();
