/**
 * SalesDeveloper plays: GET /api/salesdev/plays and POST /api/salesdev/plays/{slug}/run, plus the
 * POST /api/runs refactor (lib/agents/start-run.ts). No network, no database: an in-memory fake db
 * and a fake run creator. Run with `npm run test:salesdev`.
 */
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { bodyDigest } from "@/lib/auth/brigham-assertion";
import { AGENT_META } from "@/lib/agent-metadata";
import { buildRunFormValues, coerceRunFormValues } from "@/lib/agents/run-form";
import { AGENT_DISABLED_MESSAGE, startAgentRun, type StartRunDb } from "@/lib/agents/start-run";
import type { CreateAgentRunParams } from "@/lib/agents/create-run";
import { buildScoutPlayInput, handlePlaysRequest, handleStartPlayRequest, runPlaySlug, type PlaySummary, type PlaysDb } from "@/lib/salesdev/plays";
import { SIMULATION_RETIRED_AT } from "@/lib/salesdev/signals";

let failures = 0;
const check = (name: string, cond: boolean, got?: unknown) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  got: ${JSON.stringify(got)}`}`);
  if (!cond) failures += 1;
};

let NOW = new Date("2026-12-16T12:00:00Z");
const ago = (mins: number) => new Date(NOW.getTime() - mins * 60_000);

// ── Fake db ──────────────────────────────────────────────────────────────────
type Play = { id: string; workspaceId: string; slug: string; name: string; enabled: boolean; config: unknown; createdAt: Date };
type Config = { id: string; workspaceId: string; agentSlug: string; enabled: boolean; config: unknown };
type Run = { id: string; workspaceId: string; agentConfigId: string; status: string; createdAt: Date; input: unknown; output: unknown; triggeredBy: string | null };
type Prospect = { id: string; workspaceId: string; playId: string; status: string };

let plays: Play[] = [];
let configs: Config[] = [];
let runs: Run[] = [];
let prospects: Prospect[] = [];
let integrations: Array<{ workspaceId: string; provider: string }> = [];
let created: CreateAgentRunParams[] = [];

const clone = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v), (_k, x) => (typeof x === "string" && /^\d{4}-\d\d-\d\dT/.test(x) ? new Date(x) : x)));
const cfgOf = (r: Run) => configs.find((c) => c.id === r.agentConfigId)!;
const withCfg = (r: Run) => ({ ...clone(r), agentConfig: { agentSlug: cfgOf(r).agentSlug, config: clone(cfgOf(r).config) } });

function matchRun(r: Run, where: Record<string, unknown>): boolean {
  if (r.workspaceId !== where.workspaceId) return false;
  const ac = where.agentConfig as { agentSlug: string | { in: string[] } } | undefined;
  if (ac) {
    const slug = cfgOf(r).agentSlug;
    if (typeof ac.agentSlug === "string" ? slug !== ac.agentSlug : !ac.agentSlug.in.includes(slug)) return false;
  }
  const status = where.status as { in: string[] } | undefined;
  if (status && !status.in.includes(r.status)) return false;
  const input = where.input as { path: string[]; equals: unknown } | undefined;
  if (input && (r.input as Record<string, unknown>)?.[input.path[0]] !== input.equals) return false;
  const or = where.OR as Array<Record<string, unknown>> | undefined;
  if (or && !or.some((c) => matchRun(r, { workspaceId: r.workspaceId, ...c }))) return false;
  const createdAt = where.createdAt as { gte: Date } | undefined;
  if (createdAt && r.createdAt < createdAt.gte) return false;
  return true;
}

const db = {
  workspace: {
    findUnique: async ({ where }: { where: { shellOrgId: string } }) => ({ "org-a": { id: "ws-a" }, "org-b": { id: "ws-b" } } as Record<string, { id: string }>)[where.shellOrgId] ?? null,
  },
  outboundPlay: {
    findMany: async ({ where }: { where: { workspaceId: string } }) => clone(plays.filter((p) => p.workspaceId === where.workspaceId).sort((a, b) => +a.createdAt - +b.createdAt)),
    findUnique: async ({ where }: { where: { workspaceId_slug: { workspaceId: string; slug: string } } }) =>
      clone(plays.find((p) => p.workspaceId === where.workspaceId_slug.workspaceId && p.slug === where.workspaceId_slug.slug) ?? null),
  },
  integration: {
    findMany: async ({ where }: { where: { workspaceId: string; provider: { in: string[] } } }) =>
      integrations.filter((i) => i.workspaceId === where.workspaceId && where.provider.in.includes(i.provider)).map((i) => ({ provider: i.provider })),
  },
  agentConfig: {
    findUnique: async ({ where }: { where: { workspaceId_agentSlug: { workspaceId: string; agentSlug: string } } }) =>
      clone(configs.find((c) => c.workspaceId === where.workspaceId_agentSlug.workspaceId && c.agentSlug === where.workspaceId_agentSlug.agentSlug) ?? null),
    create: async ({ data }: { data: { workspaceId: string; agentSlug: string; enabled: true } }) => {
      const c = { id: `cfg-${configs.length + 1}`, config: {}, ...data };
      configs.push(c);
      return clone(c);
    },
  },
  agentRun: {
    findMany: async ({ where }: { where: Record<string, unknown> }) =>
      runs.filter((r) => matchRun(r, where)).sort((a, b) => +b.createdAt - +a.createdAt).map(withCfg),
    findFirst: async ({ where }: { where: Record<string, unknown> }) => {
      const r = runs.filter((x) => matchRun(x, where)).sort((a, b) => +b.createdAt - +a.createdAt)[0];
      return r ? withCfg(r) : null;
    },
  },
  outboundProspect: {
    groupBy: async ({ where }: { where: { workspaceId: string } }) => {
      const m = new Map<string, { playId: string; status: string; _count: { _all: number } }>();
      for (const p of prospects.filter((x) => x.workspaceId === where.workspaceId)) {
        const k = `${p.playId}|${p.status}`;
        const row = m.get(k) ?? { playId: p.playId, status: p.status, _count: { _all: 0 } };
        row._count._all += 1;
        m.set(k, row);
      }
      return [...m.values()];
    },
    findMany: async ({ where }: { where: { workspaceId: string; id: { in: string[] } } }) =>
      prospects.filter((p) => p.workspaceId === where.workspaceId && where.id.in.includes(p.id)).map((p) => ({ id: p.id, playId: p.playId })),
  },
} as unknown as PlaysDb;

const createRun = async (p: CreateAgentRunParams) => {
  // Same shape lib/agents/create-run.ts writes.
  await new Promise((r) => setTimeout(r, 5));
  created.push(clone(p));
  const id = `run-new-${created.length}`;
  runs.push({ id, workspaceId: p.workspaceId, agentConfigId: p.agentConfigId, status: "PENDING", createdAt: NOW, input: clone(p.input ?? {}), output: null, triggeredBy: p.triggeredBy });
  return { id };
};

function seed() {
  created = [];
  plays = [
    { id: "pl-a1", workspaceId: "ws-a", slug: "founders", name: "Founders", enabled: true, createdAt: ago(1000),
      config: { instantlyCampaignId: "c1", instantlyCampaignName: "Founders Q1", aimfoxCampaignName: "LI Founders", autoAdvance: true, dailySourcingCap: 40 } },
    { id: "pl-a2", workspaceId: "ws-a", slug: "cfo", name: "CFOs", enabled: true, createdAt: ago(900), config: { aimfoxCampaignId: "a1", aimfoxCampaignName: "LI CFO", autoAdvance: false } },
    { id: "pl-a3", workspaceId: "ws-a", slug: "off", name: "Off", enabled: false, createdAt: ago(800), config: { instantlyCampaignName: "X" } },
    { id: "pl-a4", workspaceId: "ws-a", slug: "nocamp", name: "No campaign", enabled: true, createdAt: ago(700), config: {} },
    { id: "pl-a5", workspaceId: "ws-a", slug: "emailonly", name: "Email only", enabled: true, createdAt: ago(600), config: { instantlyCampaignName: "E only" } },
    { id: "pl-b1", workspaceId: "ws-b", slug: "founders", name: "B Founders", enabled: true, createdAt: ago(1000), config: { instantlyCampaignName: "B" } },
  ];
  integrations = [
    { workspaceId: "ws-a", provider: "INSTANTLY" },
    { workspaceId: "ws-a", provider: "AIMFOX" },
    { workspaceId: "ws-b", provider: "INSTANTLY" },
  ];
  configs = [
    { id: "cfg-scout-a", workspaceId: "ws-a", agentSlug: "outbound-scout", enabled: true, config: { maxProspects: 25, requireApproval: false } },
    { id: "cfg-email-a", workspaceId: "ws-a", agentSlug: "outbound-email", enabled: true, config: {} },
    { id: "cfg-li-a", workspaceId: "ws-a", agentSlug: "outbound-linkedin", enabled: true, config: {} },
    { id: "cfg-strat-a", workspaceId: "ws-a", agentSlug: "outbound-strategist", enabled: true, config: {} },
    { id: "cfg-scout-b", workspaceId: "ws-b", agentSlug: "outbound-scout", enabled: true, config: { sourcingMode: "capital_raise" } },
  ];
  const staged = (pid: string) => ({ status: "staged", prospectId: pid });
  runs = [
    { id: "r-old-scout", workspaceId: "ws-a", agentConfigId: "cfg-scout-a", status: "COMPLETED", createdAt: ago(600), input: { playSlug: "founders" }, output: {}, triggeredBy: "u1" },
    { id: "r-strat", workspaceId: "ws-a", agentConfigId: "cfg-strat-a", status: "RUNNING", createdAt: ago(300), input: { playSlug: "founders", prospectIds: ["p1"] }, output: null, triggeredBy: null },
    { id: "r-email", workspaceId: "ws-a", agentConfigId: "cfg-email-a", status: "AWAITING_APPROVAL", createdAt: ago(200), input: { playSlug: "founders" },
      output: { deliveries: [staged("p1"), staged("p2"), { status: "sent", prospectId: "p3" }, staged("p9")] }, triggeredBy: null },
    { id: "r-li", workspaceId: "ws-a", agentConfigId: "cfg-li-a", status: "AWAITING_APPROVAL", createdAt: ago(100), input: { playSlug: "cfo" }, output: { deliveries: [staged("p4")] }, triggeredBy: null },
    { id: "r-sim", workspaceId: "ws-a", agentConfigId: "cfg-email-a", status: "AWAITING_APPROVAL", createdAt: new Date(SIMULATION_RETIRED_AT.getTime() - 1000), input: { playSlug: "founders" }, output: { deliveries: [staged("p1")] }, triggeredBy: null },
    { id: "r-cfo-scout", workspaceId: "ws-a", agentConfigId: "cfg-scout-a", status: "AWAITING_APPROVAL", createdAt: ago(60), input: { playSlug: "cfo" }, output: {}, triggeredBy: "u1" },
    { id: "r-b", workspaceId: "ws-b", agentConfigId: "cfg-scout-b", status: "RUNNING", createdAt: ago(5), input: { playSlug: "founders" }, output: {}, triggeredBy: "u2" },
  ];
  prospects = [
    { id: "p1", workspaceId: "ws-a", playId: "pl-a1", status: "PENDING" },
    { id: "p2", workspaceId: "ws-a", playId: "pl-a1", status: "IN_SEQUENCE" },
    { id: "p3", workspaceId: "ws-a", playId: "pl-a1", status: "REPLIED" },
    { id: "p5", workspaceId: "ws-a", playId: "pl-a1", status: "MEETING_BOOKED" },
    { id: "p4", workspaceId: "ws-a", playId: "pl-a2", status: "IN_SEQUENCE" },
    { id: "p9", workspaceId: "ws-b", playId: "pl-b1", status: "PENDING" }, // other workspace: never counted for ws-a
  ];
}

// Assertions
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
process.env.SALESDEV_SERVICE_PUBLIC_KEY = publicKey.export({ type: "spki", format: "pem" }).toString();
async function sign(o: { method?: string; path?: string; body?: string; sub?: string; act?: unknown } = {}) {
  const iat = Math.floor(Date.now() / 1000);
  return new SignJWT({ htm: o.method ?? "GET", htu: o.path ?? "/marketing/api/salesdev/plays", bdy: bodyDigest(o.body ?? ""), ...(o.act !== undefined ? { act: o.act } : {}) })
    .setProtectedHeader({ alg: "EdDSA", typ: "erp-service+jwt", kid: "salesdev-1" })
    .setIssuer("https://app.erp.io/sdr").setAudience("marketing").setSubject(o.sub ?? "org-a")
    .setJti(randomUUID()).setIssuedAt(iat).setExpirationTime(iat + 60)
    .sign(privateKey);
}

const ANN = { email: "ann@acme.io" };
async function start(slug: string, body = "{}", o: { act?: unknown; sub?: string; path?: string } = { act: ANN }) {
  const token = await sign({ method: "POST", path: o.path ?? `/marketing/api/salesdev/plays/${slug}/run`, body, act: o.act, sub: o.sub });
  return handleStartPlayRequest({ authorization: `ErpService ${token}`, slug, body }, { db, createRun, now: NOW });
}
const errOf = (r: { body: unknown }) => (r.body as { error?: string }).error;

(async () => {
  seed();

  // ── GET /api/salesdev/plays ─────────────────────────────────────────────────
  const unauth = await handlePlaysRequest({ authorization: null }, { db });
  check("GET without assertion → 401", unauth.status === 401);
  const list = await handlePlaysRequest({ authorization: `ErpService ${await sign()}` }, { db });
  const ps = (list.body as { plays: PlaySummary[] }).plays;
  check("GET → 200 with ws-a's five plays in creation order", list.status === 200 && ps.map((p) => p.slug).join() === "founders,cfo,off,nocamp,emailonly", list);
  const f = ps[0];
  check("channels from config + integrations", JSON.stringify(f.channels) === JSON.stringify({ email: { campaignName: "Founders Q1", connected: true }, linkedin: { campaignName: "LI Founders", connected: true } }), f.channels);
  check("autoAdvance / dailySourcingCap / source", f.autoAdvance === true && f.dailySourcingCap === 40 && f.source === "apollo" && ps[1].autoAdvance === false && ps[1].dailySourcingCap === 30, f);
  check("lastRun = newest run of the play across outbound agents", JSON.stringify(f.lastRun) === JSON.stringify({ id: "r-email", agent: "outbound-email", status: "AWAITING_APPROVAL", createdAt: ago(200).toISOString() }), f.lastRun);
  check("inFlight counts this play's PENDING/RUNNING/AWAITING_APPROVAL runs (incl. pre-retirement)", f.inFlight === 3 && ps[1].inFlight === 2, [f.inFlight, ps[1].inFlight]);
  check("awaitingReview = staged deliveries by prospect's play (retired sim + other-ws prospect excluded)", f.awaitingReview === 2 && ps[1].awaitingReview === 1, [f.awaitingReview, ps[1].awaitingReview]);
  check("prospect counts by current status", JSON.stringify(f.prospects) === JSON.stringify({ total: 4, inSequence: 1, replied: 1, meetingBooked: 1 }), f.prospects);
  check("play with no runs/prospects", ps[3].lastRun === null && ps[3].inFlight === 0 && ps[3].prospects.total === 0 && ps[3].channels.email.connected === false && ps[3].channels.email.campaignName === null);
  check("url points at the Outbound Engine page", f.url.endsWith("/marketing/outbound"), f.url);
  const listB = await handlePlaysRequest({ authorization: `ErpService ${await sign({ sub: "org-b" })}` }, { db });
  const pb = (listB.body as { plays: PlaySummary[] }).plays;
  check("workspace isolation: org-b sees only its play", pb.length === 1 && pb[0].name === "B Founders" && pb[0].inFlight === 1 && pb[0].awaitingReview === 0 && pb[0].prospects.total === 1, pb);
  check("org-b: no Aimfox → linkedin not connected; capital_raise source", pb[0].channels.linkedin.connected === false && pb[0].source === "capital_raise", pb[0]);
  const listNone = await handlePlaysRequest({ authorization: `ErpService ${await sign({ sub: "org-x" })}` }, { db });
  check("unknown org → 404 no_workspace", listNone.status === 404 && errOf(listNone) === "no_workspace");
  check("GET is read-only", created.length === 0 && runs.length === 7);

  // ── POST /api/salesdev/plays/{slug}/run ─────────────────────────────────────
  // What the Scout's Run modal posts for this play: the modal's own builders over the same metadata.
  const scoutInputs = AGENT_META["outbound-scout"].inputs ?? [];
  const modalValues = buildRunFormValues(scoutInputs, { maxProspects: 25, requireApproval: false });
  modalValues.playSlug = "founders";
  const modalInput = JSON.parse(JSON.stringify(coerceRunFormValues(scoutInputs, modalValues)));

  const ok = await start("founders");
  check("start → 202 { runId, status, url }", ok.status === 202 && (ok.body as { status: string }).status === "PENDING" && (ok.body as { url: string }).url.endsWith(`/marketing/runs/${(ok.body as { runId: string }).runId}`), ok);
  check("exactly one run created", created.length === 1);
  check("Scout config, recorded as salesdev:<email>", created[0].agentConfigId === "cfg-scout-a" && created[0].workspaceId === "ws-a" && created[0].triggeredBy === "salesdev:ann@acme.io", created[0]);
  check("input identical to the Run modal's", JSON.stringify(created[0].input) === JSON.stringify(modalInput), { got: created[0].input, want: modalInput });
  check("input shape", JSON.stringify(created[0].input) === JSON.stringify({ playSlug: "founders", sourcingMode: "ICP search (Apollo)", maxProspects: 25, requireApproval: false }), created[0].input);

  // Refusals
  const again = await start("founders");
  check("same play again while queued → 409 already_running", again.status === 409 && errOf(again) === "already_running", again);
  runs.find((r) => r.id === (ok.body as { runId: string }).runId)!.status = "COMPLETED";
  const soon = await start("founders");
  const retry = (soon.body as { retryAfterSeconds: number }).retryAfterSeconds;
  check("finished 0 min ago → 409 too_soon with retryAfterSeconds 600", soon.status === 409 && errOf(soon) === "too_soon" && retry === 600, soon);
  NOW = new Date(NOW.getTime() + 4 * 60_000);
  const soon2 = await start("founders");
  check("4 min later → too_soon, retryAfterSeconds 360", errOf(soon2) === "too_soon" && (soon2.body as { retryAfterSeconds: number }).retryAfterSeconds === 360, soon2);
  NOW = new Date(NOW.getTime() + 6 * 60_000 + 1000);
  const later = await start("founders", JSON.stringify({ note: "Kick off Q1" }));
  check("10 min later → 202, note carried on input", later.status === 202 && created.length === 2 && (created[1].input as { note: string }).note === "Kick off Q1", later);

  check("cfo: Scout AWAITING_APPROVAL → 409 already_running", errOf(await start("cfo")) === "already_running");
  check("disabled play → 409 play_disabled", errOf(await start("off")) === "play_disabled");
  check("no campaign → 409 no_channel", errOf(await start("nocamp")) === "no_channel");
  const unk = await start("nope");
  check("unknown play → 404 unknown_play", unk.status === 404 && errOf(unk) === "unknown_play");
  check("other workspace's slug only resolves inside that workspace", errOf(await start("founders", "{}", { act: ANN, sub: "org-b" })) === "already_running");
  integrations = integrations.filter((i) => !(i.workspaceId === "ws-a" && i.provider === "INSTANTLY"));
  check("campaign named but Instantly disconnected → no_channel", errOf(await start("emailonly")) === "no_channel");
  integrations.push({ workspaceId: "ws-a", provider: "INSTANTLY" });

  configs.find((c) => c.id === "cfg-scout-a")!.enabled = false;
  check("Scout disabled → 409 agent_disabled", errOf(await start("emailonly")) === "agent_disabled");
  configs = configs.filter((c) => c.id !== "cfg-scout-a");
  const n = configs.length;
  check("no Scout config → 409 agent_disabled, none created", errOf(await start("emailonly")) === "agent_disabled" && configs.length === n);
  configs.push({ id: "cfg-scout-a", workspaceId: "ws-a", agentSlug: "outbound-scout", enabled: true, config: { maxProspects: 25, requireApproval: false } });

  const noAct = await start("emailonly", "{}", { act: undefined });
  check("no act → 403 actor_required", noAct.status === 403 && errOf(noAct) === "actor_required", noAct);
  check("malformed act → 403 actor_required", errOf(await start("emailonly", "{}", { act: { email: "nope" } })) === "actor_required");
  check("extra body key → 400", (await start("emailonly", JSON.stringify({ note: "x", mode: "autonomous" }))).status === 400);
  check("note > 200 → 400", (await start("emailonly", JSON.stringify({ note: "x".repeat(201) }))).status === 400);
  check("non-JSON body → 400", (await start("emailonly", "nope")).status === 400);
  const wrongPath = await start("emailonly", "{}", { act: ANN, path: "/marketing/api/salesdev/plays/founders/run" });
  check("assertion for another play's path → 401", wrongPath.status === 401);
  check("no run created by any refusal", created.length === 2, created.length);

  // Concurrency: two simultaneous starts of one play create one run.
  const [c1, c2] = await Promise.all([start("emailonly", ""), start("emailonly", "{}")]);
  check("concurrent starts → one 202, one already_running", [c1.status, c2.status].sort().join() === "202,409" && created.length === 3, [c1, c2]);

  check("runPlaySlug falls back to saved config", runPlaySlug({ input: {}, agentConfig: { config: { playSlug: "x" } } }) === "x" && runPlaySlug({ input: { playSlug: " y " }, agentConfig: { config: { playSlug: "x" } } }) === "y");
  check("buildScoutPlayInput picks play over saved playSlug", buildScoutPlayInput({ playSlug: "other" }, "founders").playSlug === "founders");

  // ── POST /api/runs refactor: startAgentRun keeps the route's behavior ───────
  created = [];
  const rdb = db as unknown as StartRunDb;
  const before = configs.length;
  const fresh = await startAgentRun({ workspaceId: "ws-a", agentSlug: "blog-writer", input: { topic: "x" }, triggeredBy: "user-1", missingConfig: "create" }, { db: rdb, createRun });
  const made = configs.find((c) => c.agentSlug === "blog-writer");
  check("route: missing config is created enabled, then run created with the caller's input", fresh.ok && configs.length === before + 1 && made?.enabled === true && created[0].agentConfigId === made!.id && JSON.stringify(created[0].input) === '{"topic":"x"}' && created[0].triggeredBy === "user-1", fresh);
  const reuse = await startAgentRun({ workspaceId: "ws-a", agentSlug: "blog-writer", triggeredBy: "user-1", missingConfig: "create" }, { db: rdb, createRun });
  check("route: existing config reused, input passed through as given (undefined)", reuse.ok && configs.length === before + 1 && created[1].input === undefined);
  made!.enabled = false;
  const dis = await startAgentRun({ workspaceId: "ws-a", agentSlug: "blog-writer", triggeredBy: "user-1", missingConfig: "create" }, { db: rdb, createRun });
  check("route: disabled config → refused, nothing created", !dis.ok && dis.reason === "agent_disabled" && created.length === 2);
  check("route: refusal message unchanged", AGENT_DISABLED_MESSAGE === "Agent is not enabled for this workspace");

  if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
  console.log("\nall passed");
})();
