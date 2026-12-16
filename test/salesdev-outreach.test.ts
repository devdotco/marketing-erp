/**
 * SalesDeveloper Outreach queue + the suppression fix. No network, no database: an in-memory fake
 * db whose $transaction serializes like a row lock would, and fake Instantly / Aimfox calls.
 * Run with `npm run test:salesdev`.
 */
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { bodyDigest } from "@/lib/auth/brigham-assertion";
import { parseSalesdevActor } from "@/lib/auth/salesdev-assertion";
import { activateOutboundEmailDelivery, type OutboundEmailDelivery } from "@/lib/agent-handlers/outbound-email-delivery";
import type { OutboundLinkedinDelivery } from "@/lib/agent-handlers/outbound-linkedin-delivery";
import { activateOutboundBatch, closedRunStatus, mergeDeliveryOutputs, sendBlockReason } from "@/lib/outbound/deliveries";
import { decideDelivery, type DecideDeps } from "@/lib/outbound/decide-delivery";
import { handleDecisionRequest, handleDraftsRequest, parseDraftKey, type Draft, type OutreachDb } from "@/lib/salesdev/outreach";
import { SIMULATION_RETIRED_AT } from "@/lib/salesdev/signals";

let failures = 0;
const check = (name: string, cond: boolean, got?: unknown) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  got: ${JSON.stringify(got)}`}`);
  if (!cond) failures += 1;
};

const NOW = new Date("2026-12-16T12:00:00Z");
const DAY = 86_400_000;
const at = (mins: number) => new Date(SIMULATION_RETIRED_AT.getTime() + DAY + mins * 60_000);

// ── Fake db ──────────────────────────────────────────────────────────────────
type Run = { id: string; workspaceId: string; status: string; output: unknown; createdAt: Date; approvedBy: string | null; rejectedBy: string | null; agentConfig: { agentSlug: string } };
type Prospect = Record<string, unknown> & { id: string; workspaceId: string; play: { name: string; enabled: boolean } };
const clone = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v), (_k, x) => (typeof x === "string" && /^\d{4}-\d\d-\d\dT/.test(x) ? new Date(x) : x)));

let runs: Run[] = [];
let prospects: Prospect[] = [];
let locks = 0;

function makeDb(): OutreachDb {
  let chain: Promise<unknown> = Promise.resolve();
  const tx = {
    $queryRaw: async () => { locks += 1; return []; },
    agentRun: {
      findUnique: async ({ where }: { where: { id: string } }) => clone(runs.find((r) => r.id === where.id) ?? null),
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const r = runs.find((x) => x.id === where.id)!;
        Object.assign(r, clone(data));
        return clone(r);
      },
      findMany: async ({ where, skip, take }: { where: Record<string, unknown>; skip: number; take: number }) => {
        const slugs = ((where.agentConfig as { agentSlug: { in: string[] } }).agentSlug.in);
        return clone(runs
          .filter((r) => r.workspaceId === where.workspaceId && r.status === where.status && r.createdAt >= (where.createdAt as { gte: Date }).gte && slugs.includes(r.agentConfig.agentSlug))
          .sort((a, b) => +a.createdAt - +b.createdAt || a.id.localeCompare(b.id))
          .slice(skip, skip + take));
      },
    },
    outboundProspect: {
      findFirst: async ({ where }: { where: { id: string; workspaceId: string } }) => clone(prospects.find((p) => p.id === where.id && p.workspaceId === where.workspaceId) ?? null),
      findMany: async ({ where }: { where: { workspaceId: string; id: { in: string[] } } }) => clone(prospects.filter((p) => p.workspaceId === where.workspaceId && where.id.in.includes(p.id))),
    },
    workspace: {
      findUnique: async ({ where }: { where: { shellOrgId: string } }) => ({ "org-a": { id: "ws-a" }, "org-b": { id: "ws-b" } } as Record<string, { id: string }>)[where.shellOrgId] ?? null,
    },
  };
  return {
    ...tx,
    // Serialized: one transaction at a time, like every decision taking the same row lock.
    $transaction: <T,>(fn: (t: typeof tx) => Promise<T>) => {
      const p = chain.then(() => fn(tx));
      chain = p.catch(() => undefined);
      return p;
    },
  } as unknown as OutreachDb;
}

function emailDelivery(prospectId: string, o: Partial<OutboundEmailDelivery> = {}): OutboundEmailDelivery {
  return {
    status: "staged", prospectId, firstName: "Ann", company: "Acme Inc", email: `${prospectId}@acme.io`,
    campaignName: "Founders Q1", campaignId: "camp_1", connected: true,
    personalization: { pain_signal: "slow releases", trigger: "raised $5M", offer_angle: "ship faster", company_context: "B2B SaaS", proof_point: "cut QA 40%" },
    ...o,
  };
}
function linkedinDelivery(prospectId: string, o: Partial<OutboundLinkedinDelivery> = {}): OutboundLinkedinDelivery {
  return {
    status: "staged", prospectId, firstName: "Ann", company: "Acme Inc", linkedInUrl: `https://linkedin.com/in/${prospectId}`,
    campaignName: "LI Founders", campaignId: "li_1", connected: true, connectionNote: "Hi Ann", message1: "m1", message2: "m2", ...o,
  };
}
function prospect(id: string, ws = "ws-a", o: Record<string, unknown> = {}): Prospect {
  return {
    id, workspaceId: ws, firstName: "Ann", lastName: "Lee", email: `${id}@acme.io`, company: "Acme Inc", companyDomain: "https://www.Acme.io",
    linkedInUrl: null, score: 81, status: "PENDING", excludedAt: null, excludeUntil: null,
    sourceSignal: { source: "sec_form_d", primarySignal: "Filed Form D: $5M raise" },
    intelligence: { scoring: { scoringRationale: "fit" }, intelligence: { painHypothesis: "Release cadence is slow.", companyContext: "Series A SaaS.", primarySignal: "hiring" } },
    play: { name: "Form D founders", enabled: true }, ...o,
  };
}
function run(id: string, slug: "outbound-email" | "outbound-linkedin", deliveries: unknown[], o: Partial<Run> = {}): Run {
  return { id, workspaceId: "ws-a", status: "AWAITING_APPROVAL", output: { deliveries, staged: deliveries.length }, createdAt: at(0), approvedBy: null, rejectedBy: null, agentConfig: { agentSlug: slug }, ...o };
}

// Vendor fakes
let leadCalls: Array<Record<string, unknown>> = [];
let profileCalls: Array<Record<string, unknown>> = [];
let failVendor = false;
let postApproved: string[] = [];
let recorded: string[] = [];
const decideDeps = (db: OutreachDb): DecideDeps => ({
  db,
  getApiKey: async () => "key",
  recordActivation: async (_ws, _c, d) => { recorded.push(d.prospectId); },
  postApprove: async (runId) => { postApproved.push(runId); },
  addLead: async (_k, body) => {
    await new Promise((r) => setTimeout(r, 5));
    leadCalls.push(body);
    if (failVendor) throw new Error("http_500: boom");
    return { id: `lead_${leadCalls.length}` };
  },
  addProfile: async (_k, _c, body) => {
    await new Promise((r) => setTimeout(r, 5));
    profileCalls.push(body);
    return { id: `af_${profileCalls.length}` };
  },
  now: () => NOW,
});
const reset = () => { leadCalls = []; profileCalls = []; failVendor = false; postApproved = []; recorded = []; };
const del = (runId: string, prospectId: string) => (runs.find((r) => r.id === runId)!.output as { deliveries: Array<Record<string, unknown>> }).deliveries.find((d) => d.prospectId === prospectId)!;
const runOf = (id: string) => runs.find((r) => r.id === id)!;

// Assertions
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
process.env.SALESDEV_SERVICE_PUBLIC_KEY = publicKey.export({ type: "spki", format: "pem" }).toString();
async function sign(o: { method?: string; path?: string; body?: string; sub?: string; act?: unknown } = {}) {
  const iat = Math.floor(Date.now() / 1000);
  return new SignJWT({ htm: o.method ?? "GET", htu: o.path ?? "/marketing/api/salesdev/outreach/drafts", bdy: bodyDigest(o.body ?? ""), ...(o.act !== undefined ? { act: o.act } : {}) })
    .setProtectedHeader({ alg: "EdDSA", typ: "erp-service+jwt", kid: "salesdev-1" })
    .setIssuer("https://app.erp.io/sdr").setAudience("marketing").setSubject(o.sub ?? "org-a")
    .setJti(randomUUID()).setIssuedAt(iat).setExpirationTime(iat + 60)
    .sign(privateKey);
}

(async () => {
  // ── sendBlockReason ─────────────────────────────────────────────────────────
  const P = (o: Record<string, unknown> = {}) => ({ status: "PENDING", excludedAt: null, excludeUntil: null, ...o });
  const on = { enabled: true };
  check("ok → null", sendBlockReason(P(), on, NOW, { channel: "email", campaignId: "c" }) === null);
  check("SUPPRESSED → suppressed", sendBlockReason(P({ status: "SUPPRESSED", excludedAt: NOW }), on, NOW) === "suppressed");
  check("NOT_INTERESTED → not_interested", sendBlockReason(P({ status: "NOT_INTERESTED" }), on, NOW) === "not_interested");
  check("excludedAt with no end → excluded", sendBlockReason(P({ excludedAt: NOW }), on, NOW) === "excluded");
  check("excludeUntil in future → excluded", sendBlockReason(P({ excludedAt: NOW, excludeUntil: new Date(+NOW + DAY) }), on, NOW) === "excluded");
  check("excludeUntil in past → null", sendBlockReason(P({ excludedAt: new Date(+NOW - 9 * DAY), excludeUntil: new Date(+NOW - DAY) }), on, NOW) === null);
  check("LinkedIn-only cool-off blocks linkedin", sendBlockReason(P({ excludeUntil: new Date(+NOW + DAY) }), on, NOW, { channel: "linkedin" }) === "excluded");
  check("LinkedIn-only cool-off does not block email", sendBlockReason(P({ excludeUntil: new Date(+NOW + DAY) }), on, NOW, { channel: "email" }) === null);
  check("play disabled → play_disabled", sendBlockReason(P(), { enabled: false }, NOW) === "play_disabled");
  check("no play → play_disabled", sendBlockReason(P(), null, NOW) === "play_disabled");
  check("empty campaign → no_campaign", sendBlockReason(P(), on, NOW, { campaignId: " " }) === "no_campaign");
  check("missing prospect → excluded", sendBlockReason(null, on, NOW) === "excluded");
  check("ISO strings accepted", sendBlockReason(P({ excludedAt: NOW.toISOString(), excludeUntil: new Date(+NOW + DAY).toISOString() }), on, NOW) === "excluded");

  // ── Batch approve (the hook's loop) skips blocked ──────────────────────────
  reset();
  const batchIn = [emailDelivery("b1"), emailDelivery("b2"), emailDelivery("b3"), emailDelivery("b4", { status: "rejected" }), emailDelivery("b5", { status: "activating" })];
  const blocked: Record<string, ReturnType<typeof sendBlockReason>> = { b2: "suppressed" };
  const batchOut = await activateOutboundBatch({
    deliveries: batchIn,
    blockFor: (d) => blocked[d.prospectId] ?? null,
    activate: (d) => activateOutboundEmailDelivery(d, { apiKey: "key", addLead: decideDeps(makeDb()).addLead }),
    afterActivate: async () => {},
    decidedBy: "user-1",
    now: NOW,
    label: "outbound-email",
  });
  check("batch: sends only unblocked staged (b1, b3)", leadCalls.length === 2 && leadCalls.map((b) => b.email).join() === "b1@acme.io,b3@acme.io", leadCalls.map((b) => b.email));
  check("batch: blocked → skipped with reason", batchOut[1].status === "skipped" && batchOut[1].blockedReason === "suppressed", batchOut[1]);
  check("batch: rejected / activating untouched", batchOut[3].status === "rejected" && batchOut[4].status === "activating");
  check("batch: activated carry decidedBy", batchOut[0].status === "activated" && batchOut[0].decidedBy === "user-1");

  check("merge keeps the further-along record", (() => {
    const merged = mergeDeliveryOutputs({ deliveries: [{ prospectId: "x", status: "activated" }, { prospectId: "y", status: "staged" }] },
      { deliveries: [{ prospectId: "x", status: "activating" }, { prospectId: "y", status: "activated" }] }) as { deliveries: Array<{ status: string }> };
    return merged.deliveries[0].status === "activated" && merged.deliveries[1].status === "activated";
  })());
  check("closedRunStatus", closedRunStatus([{ status: "activated" }, { status: "rejected" }]) === "APPROVED" && closedRunStatus([{ status: "skipped" }, { status: "rejected" }]) === "REJECTED" && closedRunStatus([{ status: "activating" }]) === null);

  // ── Per-delivery decisions ──────────────────────────────────────────────────
  prospects = [prospect("p1"), prospect("p2"), prospect("p3", "ws-a", { status: "SUPPRESSED", excludedAt: NOW }), prospect("p4"), prospect("pb", "ws-b")];
  runs = [
    run("r1", "outbound-email", [emailDelivery("p1"), emailDelivery("p2"), emailDelivery("p3")]),
    run("r2", "outbound-linkedin", [linkedinDelivery("p4")]),
    run("rb", "outbound-email", [emailDelivery("pb")], { workspaceId: "ws-b" }),
    run("rold", "outbound-email", [emailDelivery("p1")], { createdAt: new Date("2026-09-10T00:00:00Z") }),
  ];
  const db = makeDb();
  reset();
  const base = { workspaceId: "ws-a", runId: "r1", channel: "email" as const, actor: "salesdev:ann@acme.io" };

  const sent = await decideDelivery({ ...base, prospectId: "p1", decision: "approve", edits: { pain_signal: "  manual QA bottleneck  ", proof_point: "cut QA 40%" } }, decideDeps(db));
  check("approve → sent, edited", sent.status === "sent" && sent.edited === true && "sentAt" in sent, sent);
  check("exactly one Instantly call", leadCalls.length === 1, leadCalls.length);
  const cv = leadCalls[0].custom_variables as Record<string, string>;
  check("lead custom_variables reflect the edit (trimmed)", cv.pain_signal === "manual QA bottleneck" && cv.trigger === "raised $5M" && leadCalls[0].personalization === "manual QA bottleneck", leadCalls[0]);
  const d1 = del("r1", "p1");
  check("delivery recorded activated with decider", d1.status === "activated" && d1.decidedBy === "salesdev:ann@acme.io" && d1.edited === true && !!d1.decidedAt && d1.instantlyLeadId === "lead_1" && !("claimId" in d1), d1);
  check("prospect bookkeeping ran", recorded.join() === "p1");
  check("others still staged, run still awaiting", del("r1", "p2").status === "staged" && runOf("r1").status === "AWAITING_APPROVAL");
  check("row lock taken", locks > 0);

  const again = await decideDelivery({ ...base, prospectId: "p1", decision: "approve" }, decideDeps(db));
  check("second decision → already_decided, no call", again.status === "already_decided" && leadCalls.length === 1, again);

  const blk = await decideDelivery({ ...base, prospectId: "p3", decision: "approve" }, decideDeps(db));
  check("suppressed prospect → blocked, not sent", blk.status === "blocked" && (blk as { error: string }).error === "suppressed" && leadCalls.length === 1, blk);
  check("blocked delivery skipped with reason", del("r1", "p3").status === "skipped" && del("r1", "p3").blockedReason === "suppressed");

  const bad = await decideDelivery({ ...base, prospectId: "p2", decision: "approve", edits: { subject: "x" } }, decideDeps(db));
  check("unknown field → invalid", bad.status === "invalid", bad);
  const long = await decideDelivery({ ...base, prospectId: "p2", decision: "approve", edits: { trigger: "x".repeat(501) } }, decideDeps(db));
  check("over 500 → invalid", long.status === "invalid", long);

  failVendor = true;
  const failed = await decideDelivery({ ...base, prospectId: "p2", decision: "approve", edits: { trigger: "new trigger" } }, decideDeps(db));
  failVendor = false;
  check("vendor failure → failed", failed.status === "failed" && (failed as { error: string }).error.includes("Instantly rejected"), failed);
  check("failed delivery back to staged with error, edits kept", del("r1", "p2").status === "staged" && typeof del("r1", "p2").error === "string" && (del("r1", "p2").personalization as Record<string, string>).trigger === "new trigger" && !("claimId" in del("r1", "p2")), del("r1", "p2"));
  check("run still open after failure", runOf("r1").status === "AWAITING_APPROVAL" && postApproved.length === 0);

  const rej = await decideDelivery({ ...base, prospectId: "p2", decision: "reject", reason: "wrong persona" }, decideDeps(db));
  check("reject → rejected", rej.status === "rejected" && rej.edited === false, rej);
  check("rejected record", del("r1", "p2").status === "rejected" && del("r1", "p2").rejectionReason === "wrong persona" && del("r1", "p2").decidedBy === "salesdev:ann@acme.io");
  check("last decision closes the run APPROVED (one sent)", runOf("r1").status === "APPROVED" && runOf("r1").approvedBy === "salesdev:ann@acme.io", runOf("r1"));
  check("post-approve chaining invoked once", postApproved.join() === "r1", postApproved);
  check("total Instantly calls: 2 (one success, one failed attempt)", leadCalls.length === 2);

  // All rejected → REJECTED, no chaining.
  runs.push(run("r3", "outbound-email", [emailDelivery("p1")]));
  reset();
  await decideDelivery({ ...base, runId: "r3", prospectId: "p1", decision: "reject" }, decideDeps(db));
  check("none sent → run REJECTED with rejectedBy, no chaining", runOf("r3").status === "REJECTED" && runOf("r3").rejectedBy === "salesdev:ann@acme.io" && postApproved.length === 0, runOf("r3"));

  // LinkedIn with edits.
  reset();
  const li = await decideDelivery({ workspaceId: "ws-a", runId: "r2", prospectId: "p4", channel: "linkedin", decision: "approve", edits: { connectionNote: "Hi Ann — saw the raise", message2: "follow-up" }, actor: "salesdev:autonomous" }, decideDeps(db));
  const lcv = profileCalls[0]?.custom_variables as Record<string, string> | undefined;
  check("linkedin sent once with edited custom_variables", li.status === "sent" && profileCalls.length === 1 && lcv?.connection_note === "Hi Ann — saw the raise" && lcv?.message_1 === "m1" && lcv?.message_2 === "follow-up", { li, profileCalls });
  check("linkedin note over 300 → invalid", (await decideDelivery({ workspaceId: "ws-a", runId: "r2", prospectId: "p4", channel: "linkedin", decision: "approve", edits: { connectionNote: "x".repeat(301) }, actor: "a" }, decideDeps(db))).status === "invalid");
  check("wrong channel for run → not_found", (await decideDelivery({ ...base, runId: "r2", prospectId: "p4", decision: "approve" }, decideDeps(db))).status === "not_found");
  check("other workspace's run → not_found", (await decideDelivery({ ...base, runId: "rb", prospectId: "pb", decision: "approve" }, decideDeps(db))).status === "not_found");

  // Concurrency: two approvals of the same delivery at once → one vendor call.
  runs.push(run("r4", "outbound-email", [emailDelivery("p1"), emailDelivery("p2")]));
  reset();
  const [c1, c2] = await Promise.all([
    decideDelivery({ ...base, runId: "r4", prospectId: "p1", decision: "approve" }, decideDeps(db)),
    decideDelivery({ ...base, runId: "r4", prospectId: "p1", decision: "approve" }, decideDeps(db)),
  ]);
  check("concurrent: exactly one Instantly call", leadCalls.length === 1, leadCalls.length);
  check("concurrent: one sent, one already_decided", [c1.status, c2.status].sort().join() === "already_decided,sent", [c1, c2]);
  // Concurrent decisions on DIFFERENT deliveries both land (no lost update).
  runs.push(run("r5", "outbound-email", [emailDelivery("p1"), emailDelivery("p2")]));
  reset();
  await Promise.all([
    decideDelivery({ ...base, runId: "r5", prospectId: "p1", decision: "approve" }, decideDeps(db)),
    decideDelivery({ ...base, runId: "r5", prospectId: "p2", decision: "reject" }, decideDeps(db)),
  ]);
  check("concurrent different deliveries: both recorded, run closed once", del("r5", "p1").status === "activated" && del("r5", "p2").status === "rejected" && runOf("r5").status === "APPROVED" && postApproved.length === 1, runOf("r5"));

  // ── Endpoints ───────────────────────────────────────────────────────────────
  runs.push(run("r6", "outbound-email", [emailDelivery("p1"), emailDelivery("p3")], { createdAt: at(5) }));
  const list = await handleDraftsRequest({ authorization: `ErpService ${await sign()}`, search: new URLSearchParams() }, { db, now: NOW });
  const drafts = (list.body as { drafts: Draft[] }).drafts;
  check("drafts 200", list.status === 200, list);
  check("drafts: only staged, own workspace, post-cutoff, oldest first",
    drafts.map((d) => d.id).join() === "marketing:r4:p2:email,marketing:r6:p1:email,marketing:r6:p3:email", drafts.map((d) => d.id));
  const dr = drafts[1];
  check("draft shape", dr.source === "marketing" && dr.kind === "prospect_email" && dr.channel === "email" && dr.recipient.domain === "acme.io"
    && dr.recipient.name === "Ann Lee" && dr.recipient.email === "p1@acme.io" && dr.context.reason === "Filed Form D: $5M raise" && dr.context.score === 81
    && dr.context.summary === "Release cadence is slow. Series A SaaS." && dr.context.blocked === null && dr.context.playName === "Form D founders"
    && dr.context.campaignName === "Founders Q1" && dr.fields.length === 5 && dr.fields[0].key === "pain_signal" && dr.fields[0].label === "Pain signal"
    && dr.fields[0].maxLength === 500 && dr.note === "These fill the Instantly campaign “Founders Q1” template; the subject and body are that template's."
    && dr.url === "https://app.erp.io/marketing/runs/r6", dr);
  check("draft shows blocked reason", drafts[2].context.blocked === "suppressed");
  check("drafts limit", ((await handleDraftsRequest({ authorization: `ErpService ${await sign()}`, search: new URLSearchParams("limit=1") }, { db, now: NOW })).body as { drafts: Draft[] }).drafts.length === 1);
  check("drafts bad limit → 400", (await handleDraftsRequest({ authorization: `ErpService ${await sign()}`, search: new URLSearchParams("limit=101") }, { db })).status === 400);
  const listB = await handleDraftsRequest({ authorization: `ErpService ${await sign({ sub: "org-b" })}`, search: new URLSearchParams() }, { db });
  check("org-b sees only its own drafts", (listB.body as { drafts: Draft[] }).drafts.map((d) => d.id).join() === "marketing:rb:pb:email", listB.body);
  check("drafts without token → 401", (await handleDraftsRequest({ authorization: null, search: new URLSearchParams() }, { db })).status === 401);

  const decide = async (id: string, body: unknown, o: { sub?: string; act?: unknown; path?: string; signedBody?: string } = {}) => {
    const raw = JSON.stringify(body);
    const tok = await sign({ method: "POST", path: o.path ?? `/marketing/api/salesdev/outreach/drafts/${encodeURIComponent(id)}/decision`, body: o.signedBody ?? raw, sub: o.sub, act: o.act });
    return handleDecisionRequest({ authorization: `ErpService ${tok}`, id, body: raw }, { db, decide: decideDeps(db) });
  };
  const human = { act: { email: "Ann@Acme.io", name: "Ann" } };
  reset();
  check("human without act → 403", (await decide("r6:p1:email", { decision: "approve", mode: "human" })).status === 403);
  check("malformed act → 403", (await decide("r6:p1:email", { decision: "approve", mode: "human" }, { act: { email: "nope" } })).status === 403);
  check("body digest mismatch → 401", (await decide("r6:p1:email", { decision: "approve", mode: "human" }, { ...human, signedBody: "{}" })).status === 401);
  check("path for another draft → 401", (await decide("r6:p1:email", { decision: "approve", mode: "human" }, { ...human, path: "/marketing/api/salesdev/outreach/drafts/r6%3Ap3%3Aemail/decision" })).status === 401);
  check("autonomous with fields → 400", (await decide("r6:p1:email", { decision: "approve", mode: "autonomous", fields: { trigger: "x" } })).status === 400);
  check("unknown body key → 400 (strict)", (await decide("r6:p1:email", { decision: "approve", mode: "human", extra: 1 }, human)).status === 400);
  check("reason over 500 → 400", (await decide("r6:p1:email", { decision: "reject", mode: "human", reason: "x".repeat(501) }, human)).status === 400);
  check("bad id → 404", (await decide("nope", { decision: "approve", mode: "human" }, human)).status === 404);
  check("other workspace's draft → 404", (await decide("rb:pb:email", { decision: "approve", mode: "human" }, human)).status === 404);
  check("unknown field → 400", (await decide("r6:p1:email", { decision: "approve", mode: "human", fields: { subject: "x" } }, human)).status === 400);
  check("no vendor call from refused requests", leadCalls.length === 0);

  const ok = await decide("marketing:r6:p1:email", { decision: "approve", mode: "human", fields: { offer_angle: "two-week pilot" } }, { ...human, path: "/api/salesdev/outreach/drafts/marketing:r6:p1:email/decision" });
  check("human approve via endpoint (unencoded htu, draft-id form) → sent", ok.status === 200 && (ok.body as { status: string; edited: boolean }).status === "sent" && (ok.body as { edited: boolean }).edited === true, ok);
  check("decider recorded from act", del("r6", "p1").decidedBy === "salesdev:ann@acme.io");
  check("edited value sent", (leadCalls[0].custom_variables as Record<string, string>).offer_angle === "two-week pilot");
  const dup = await decide("r6:p1:email", { decision: "approve", mode: "autonomous" });
  check("already_decided via endpoint", dup.status === 200 && (dup.body as { status: string }).status === "already_decided", dup);
  const blkE = await decide("r6:p3:email", { decision: "approve", mode: "autonomous" });
  check("blocked via endpoint, recorded autonomous", (blkE.body as { status: string; error: string }).status === "blocked" && (blkE.body as { error: string }).error === "suppressed" && del("r6", "p3").decidedBy === "salesdev:autonomous", blkE);
  check("run r6 closed APPROVED", runOf("r6").status === "APPROVED");

  // ── Helpers ─────────────────────────────────────────────────────────────────
  check("parseSalesdevActor lenient", parseSalesdevActor({ email: " A@B.co " })?.email === "a@b.co" && parseSalesdevActor("x") === null && parseSalesdevActor({ email: 3 }) === null);
  check("parseDraftKey", JSON.stringify(parseDraftKey("marketing:r1:p1:linkedin")) === JSON.stringify({ runId: "r1", prospectId: "p1", channel: "linkedin" }) && parseDraftKey("r1:p1:sms") === null && parseDraftKey("a:b") === null);

  if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
  console.log("\nall passed");
})();
