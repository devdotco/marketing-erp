/**
 * Search Console, Analytics and Google Ads reports for Brigham. A stubbed
 * Google, no database. Run with `npm run test:performance`.
 */
import { addDays, comparedWith, defaultEnd, isDay, report, FETCH_ROWS, type Ask } from "@/lib/performance/report";
import { matchSites, siteName, type Site } from "@/lib/performance/sites";

let failures = 0;
const check = (name: string, cond: boolean, got?: unknown) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  got: ${JSON.stringify(got)}`}`);
  if (!cond) failures += 1;
};
process.env.GOOGLE_ADS_DEVELOPER_TOKEN = "dev-token";

type Sent = { url: string; body: any; headers: Record<string, string> };
const google = (answer: (s: Sent) => unknown, sent: Sent[] = []) =>
  Object.assign((async (url: string, init: RequestInit) => {
    const s = { url: String(url), body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> };
    sent.push(s);
    const a = answer(s);
    return a instanceof Response ? a : Response.json(a);
  }) as unknown as typeof fetch, { sent });

const current = { from: "2026-12-01", to: "2026-12-07" };
const previous = { from: "2026-11-24", to: "2026-11-30" };
const ask = (x: Partial<Ask> = {}): Ask => ({ by: "total", current, previous, order: "top", limit: 25, queryContains: "", pageContains: "", ...x });
const gsc = (k: string, clicks: number, impressions: number, position: number) => ({ keys: k ? [k] : undefined, clicks, impressions, position });

(async () => {
  // Dates
  check("a real day only", isDay("2026-02-28") && !isDay("2026-02-30") && !isDay("yesterday"));
  check("the week before", JSON.stringify(comparedWith(current, "previous")) === JSON.stringify(previous), comparedWith(current, "previous"));
  check("a year earlier keeps the weekday", new Date(comparedWith(current, "year")!.from).getUTCDay() === new Date(current.from).getUTCDay());
  check("no comparison", comparedWith(current, "none") === null);
  check("Search Console stops 3 days back, the others yesterday", defaultEnd("search_console", "2026-12-28") === "2026-12-25" && defaultEnd("google_ads", "2026-12-28") === "2026-12-27" && addDays("2026-03-01", -1) === "2026-02-28");

  // Search Console
  const sc = google((s) => {
    const now = s.body.startDate === current.from;
    if (!s.body.dimensions) return { rows: [now ? gsc("", 100, 2000, 8) : gsc("", 150, 2000, 6)] };
    return { rows: now ? [gsc("a", 60, 1000, 4), gsc("b", 10, 500, 9), gsc("new", 5, 50, 12)] : [gsc("a", 50, 1000, 5), gsc("b", 70, 600, 3), gsc("gone", 20, 100, 7)] };
  });
  let r = await report("search_console", "sc-domain:dev.co", "tok", ask({ by: "query" }), sc);
  check("totals for both periods", r.totals.current.clicks === 100 && r.totals.previous?.clicks === 150 && r.totals.current.ctrPct === 5 && r.totals.current.avgPosition === 8, r.totals);
  check("top rows, best first, with the change", r.rows.map((x) => `${x.key}:${x.change}`).join() === "a:10,b:-60,new:5", r.rows);
  r = await report("search_console", "sc-domain:dev.co", "tok", ask({ by: "query", order: "lost" }), sc);
  check("what lost, including what vanished", r.rows.map((x) => `${x.key}:${x.change}`).join() === "b:-60,gone:-20", r.rows);
  r = await report("search_console", "sc-domain:dev.co", "tok", ask({ by: "query", order: "gained", limit: 1 }), sc);
  check("what gained, cut to the limit and said so", r.rows.length === 1 && r.rows[0].key === "a" && r.truncated, r);
  const sent: Sent[] = [];
  await report("search_console", "https://dev.co/", "tok", ask({ by: "page", queryContains: "seo", pageContains: "/blog" }), google(() => ({}), sent));
  check("the property is escaped into the address", sent[0].url.includes("/sites/https%3A%2F%2Fdev.co%2F/searchAnalytics"), sent[0].url);
  check("both filters go with every call", sent.length === 4 && sent.every((s) => s.body.dimensionFilterGroups[0].filters.length === 2));
  const full = google((s) => (s.body.dimensions && s.body.startDate === current.from
    ? { rows: Array.from({ length: FETCH_ROWS }, (_, i) => gsc(`q${i}`, 1, 1, 1)) } : { rows: [gsc("maybe", 9, 9, 1)] }));
  r = await report("search_console", "x", "tok", ask({ by: "query", order: "lost" }), full);
  check("a cut list never claims something vanished", !r.rows.some((x) => x.key === "maybe") && r.truncated, r.rows);
  r = await report("search_console", "x", "tok", ask({ by: "day", limit: 2 }), google((s) => (s.body.dimensions ? { rows: ["2026-12-03", "2026-12-01", "2026-12-02"].map((d) => gsc(d, 1, 1, 1)) } : {})));
  check("days in order, the latest kept, no row comparison", r.rows.map((x) => x.key).join() === "2026-12-02,2026-12-03" && r.rows[0].previous === null, r.rows);
  r = await report("search_console", "x", "tok", ask(), google(() => ({})));
  check("nothing recorded is zero, and a rate of nothing is unknown", r.totals.current.clicks === 0 && r.totals.current.ctrPct === null, r.totals);

  // Analytics
  const gaSent: Sent[] = [];
  const ga = google((s) => ({ metadata: { currencyCode: "USD" }, rowCount: 1, rows: [{ dimensionValues: [{ value: s.body.dimensions?.[0].name === "date" ? "20261203" : "Organic Search" }], metricValues: [200, 150, 120, 8, 99.5].map((v) => ({ value: String(v) })) }] }), gaSent);
  r = await report("analytics", "123", "tok", ask({ by: "channel", previous: null }), ga);
  check("Analytics rows", r.rows[0].key === "Organic Search" && r.rows[0].current.sessions === 200 && r.rows[0].current.engagementPct === 60 && r.rows[0].current.keyEvents === 8 && r.currency === "USD", r);
  check("no comparison means no extra calls", gaSent.length === 2 && r.totals.previous === null && r.rows[0].previous === null);
  check("Analytics days read as dates", (await report("analytics", "123", "tok", ask({ by: "day" }), ga)).rows[0].key === "2026-12-03");
  let threw = "";
  try { await report("analytics", "1/../2", "tok", ask(), ga); } catch (e) { threw = (e as Error).message; }
  check("a property id that is not digits is refused", /not valid/.test(threw), threw);
  try { threw = ""; await report("analytics", "123", "tok", ask(), google(() => new Response('{"error":{"message":"User does not have sufficient permissions"}}', { status: 403 }))); } catch (e) { threw = (e as Error).message; }
  check("Google's reason is passed on", threw === "Google Analytics answered 403: User does not have sufficient permissions", threw);

  // Google Ads
  const adsSent: Sent[] = [];
  const line = (text: string, micros: number, conv: number) => ({ adGroupCriterion: { keyword: { text } }, customer: { currencyCode: "USD" }, metrics: { costMicros: String(micros), clicks: "10", impressions: "100", conversions: conv, conversionsValue: 50 } });
  r = await report("google_ads", "1234567890@9999999999", "tok", ask({ by: "keyword" }), google(() => [{ results: [line("seo agency", 20_000_000, 2)] }, { results: [line("seo agency", 10_000_000, 1), line("ppc", 5_000_000, 0)] }], adsSent));
  check("the same keyword in two ad groups is one row", r.rows.length === 2 && r.rows[0].current.cost === 30 && r.rows[0].current.costPerConversion === 10 && r.rows[0].current.clicks === 20, r.rows);
  check("no conversions has no cost per conversion", r.rows[1].current.costPerConversion === null && r.currency === "USD");
  check("goes through the saved manager account", adsSent[0].url.includes("/customers/1234567890/") && adsSent[0].headers["login-customer-id"] === "9999999999");
  check("the query names the period", adsSent.some((s) => s.body.query.includes("BETWEEN '2026-11-24' AND '2026-11-30'")));

  // Which site
  const s = (slug: string, workspace: string, property: string | null): Site => ({ workspaceId: slug, slug, workspace, sources: property ? { search_console: { id: slug, property } } : {} });
  const all = [s("audience-bloom", "Audience Bloom Services, LLC", "https://seo.co/"), s("dev-co", "DEV.co", "sc-domain:dev.co"), s("hold", "HOLD", null)];
  check("a site by its address, workspace name or slug", ["seo.co", "https://www.SEO.co/", "Audience Bloom Services, LLC", "audience-bloom"].every((w) => matchSites(all, w).length === 1 && matchSites(all, w)[0].slug === "audience-bloom"));
  check("never a partial match", matchSites(all, "co").length === 0 && matchSites(all, "").length === 3 && siteName(all[2]) === "HOLD");

  if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
  console.log("\nall passed");
})();
