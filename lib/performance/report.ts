/**
 * Search Console, Analytics (GA4) and Google Ads numbers for one connected
 * property, in one shape: totals and rows for a period, next to an earlier
 * period of the same length. Read-only.
 *
 * No database and no `next/*` imports, and `fetch` is injectable, so
 * test/performance.test.ts drives every source without a network.
 */
import { googleAdsSearchStream, parseGoogleAdsAccountValue } from "@/lib/integrations/google-ads";

export type Source = "search_console" | "analytics" | "google_ads";
export const PROVIDERS: Record<Source, "GOOGLE_SEARCH_CONSOLE" | "GOOGLE_ANALYTICS_4" | "GOOGLE_ADS"> = {
  search_console: "GOOGLE_SEARCH_CONSOLE",
  analytics: "GOOGLE_ANALYTICS_4",
  google_ads: "GOOGLE_ADS",
};
export const SOURCE_NAMES: Record<Source, string> = { search_console: "Search Console", analytics: "Google Analytics", google_ads: "Google Ads" };

/** What each source can be broken down by, beyond "total". */
export const BREAKDOWNS: Record<Source, readonly string[]> = {
  search_console: ["day", "query", "page", "country", "device"],
  analytics: ["day", "channel", "source", "campaign", "page", "country", "device"],
  google_ads: ["day", "campaign", "keyword", "search_term", "device"],
};
/** The number rows are ranked and compared by. */
export const MAIN_METRIC: Record<Source, string> = { search_console: "clicks", analytics: "sessions", google_ads: "cost" };

export type Period = { from: string; to: string };
export type Metrics = Record<string, number | null>;
export type Row = { key: string; current: Metrics; previous: Metrics | null; change: number | null };
export type Filters = { queryContains: string; pageContains: string };
export type Ask = { by: string; current: Period; previous: Period | null; order: "top" | "gained" | "lost"; limit: number } & Filters;
export type Report = { totals: { current: Metrics; previous: Metrics | null }; rows: Row[]; truncated: boolean; currency: string | null };

/** Enough rows to rank what gained or lost without asking Google for everything. */
export const FETCH_ROWS = 5000;
const TIMEOUT_MS = 12_000;
const DAY = 86_400_000;

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

export const isDay = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
export const addDays = (d: string, n: number): string => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
export const daysIn = (p: Period): number => Math.round((Date.parse(p.to) - Date.parse(p.from)) / DAY) + 1;

/** Search Console's last days are incomplete and always look like a drop; the others are whole through yesterday. */
export function defaultEnd(source: Source, today: string): string {
  return addDays(today, source === "search_console" ? -3 : -1);
}

/** The period to compare with: the one just before, or the same weekdays a year earlier (364 days). */
export function comparedWith(p: Period, compare: "previous" | "year" | "none"): Period | null {
  if (compare === "none") return null;
  const shift = compare === "year" ? 364 : daysIn(p);
  return { from: addDays(p.from, -shift), to: addDays(p.to, -shift) };
}

// ---------------------------------------------------------------------------
// The three sources: each answers one period as rows of raw metrics
// ---------------------------------------------------------------------------

type Raw = { key: string; m: Record<string, number> };
type Fetched = { rows: Raw[]; cut: boolean; currency?: string | null };
type Read = (by: string, p: Period, f: Filters) => Promise<Fetched>;

async function postJson<T>(fetchImpl: typeof fetch, name: string, url: string, token: string, body: unknown): Promise<T> {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) {
    let message = text.slice(0, 200);
    try { message = (JSON.parse(text) as { error?: { message?: string } }).error?.message?.slice(0, 200) ?? message; } catch { /* not JSON */ }
    throw new Error(`${name} answered ${res.status}: ${message}`);
  }
  return JSON.parse(text || "{}") as T;
}

function searchConsole(property: string, token: string, fetchImpl: typeof fetch): Read {
  const url = `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`;
  return async (by, p, f) => {
    const filters = [
      ...(f.queryContains ? [{ dimension: "query", operator: "contains", expression: f.queryContains }] : []),
      ...(f.pageContains ? [{ dimension: "page", operator: "contains", expression: f.pageContains }] : []),
    ];
    const data = await postJson<{ rows?: { keys?: string[]; clicks: number; impressions: number; position: number }[] }>(fetchImpl, "Search Console", url, token, {
      startDate: p.from, endDate: p.to, rowLimit: FETCH_ROWS,
      ...(by === "total" ? {} : { dimensions: [by === "day" ? "date" : by] }),
      ...(filters.length ? { dimensionFilterGroups: [{ groupType: "and", filters }] } : {}),
    });
    const rows = data.rows ?? [];
    return { cut: rows.length >= FETCH_ROWS, rows: rows.map((r) => ({ key: r.keys?.[0] ?? "", m: { clicks: r.clicks, impressions: r.impressions, positionSum: r.position * r.impressions } })) };
  };
}

const GA4_DIMENSION: Record<string, string> = {
  day: "date", channel: "sessionDefaultChannelGroup", source: "sessionSourceMedium", campaign: "sessionCampaignName",
  page: "landingPage", country: "country", device: "deviceCategory",
};
const GA4_METRICS = ["sessions", "totalUsers", "engagedSessions", "keyEvents", "totalRevenue"] as const;

function analytics(property: string, token: string, fetchImpl: typeof fetch): Read {
  if (!/^\d+$/.test(property)) throw new Error("The saved Google Analytics property is not valid. Choose it again in Marketing.");
  const url = `https://analyticsdata.googleapis.com/v1beta/properties/${property}:runReport`;
  return async (by, p, f) => {
    const data = await postJson<{ rows?: { dimensionValues?: { value?: string }[]; metricValues?: { value?: string }[] }[]; rowCount?: number; metadata?: { currencyCode?: string } }>(
      fetchImpl, "Google Analytics", url, token, {
        dateRanges: [{ startDate: p.from, endDate: p.to }],
        metrics: GA4_METRICS.map((name) => ({ name })),
        ...(by === "total" ? {} : { dimensions: [{ name: GA4_DIMENSION[by] }] }),
        ...(f.pageContains ? { dimensionFilter: { filter: { fieldName: "landingPage", stringFilter: { matchType: "CONTAINS", value: f.pageContains, caseSensitive: false } } } } : {}),
        orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
        limit: String(FETCH_ROWS),
      });
    const rows = (data.rows ?? []).map((r) => {
      const v = r.dimensionValues?.[0]?.value ?? "";
      return {
        key: by === "day" ? v.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3") : v || "(not set)",
        m: Object.fromEntries(GA4_METRICS.map((name, i) => [name, Number(r.metricValues?.[i]?.value ?? 0)])),
      };
    });
    return { rows, cut: (data.rowCount ?? rows.length) > rows.length, currency: data.metadata?.currencyCode ?? null };
  };
}

const ADS: Record<string, { from: string; field: string }> = {
  total: { from: "customer", field: "customer.id" },
  day: { from: "customer", field: "segments.date" },
  device: { from: "customer", field: "segments.device" },
  campaign: { from: "campaign", field: "campaign.name" },
  keyword: { from: "keyword_view", field: "ad_group_criterion.keyword.text" },
  search_term: { from: "search_term_view", field: "search_term_view.search_term" },
};
type AdsRow = Record<string, unknown> & { metrics?: Record<string, string | number>; customer?: { currencyCode?: string } };

function googleAds(account: string, token: string, fetchImpl: typeof fetch): Read {
  const sel = parseGoogleAdsAccountValue(account);
  if (!sel) throw new Error("The saved Google Ads account is not valid. Choose it again in Marketing.");
  return async (by, p) => {
    const q = ADS[by];
    // Nothing a person typed reaches this query: `by` is a key above and the dates are checked.
    if (!q || !isDay(p.from) || !isDay(p.to)) throw new Error("bad Google Ads query");
    const chunks = await googleAdsSearchStream<{ results?: AdsRow[] }>(token, sel,
      `SELECT ${q.field}, customer.currency_code, metrics.cost_micros, metrics.clicks, metrics.impressions, metrics.conversions, metrics.conversions_value `
      + `FROM ${q.from} WHERE segments.date BETWEEN '${p.from}' AND '${p.to}' ORDER BY metrics.cost_micros DESC LIMIT ${FETCH_ROWS}`,
      { fetch: fetchImpl, timeoutMs: TIMEOUT_MS });
    const results = chunks.flatMap((c) => c.results ?? []);
    const path = q.field.split(".").map((s) => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase()));
    const n = (v: unknown) => Number(v ?? 0) || 0;
    return {
      cut: results.length >= FETCH_ROWS,
      currency: results[0]?.customer?.currencyCode ?? null,
      rows: results.map((r) => ({
        key: String(path.reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], r) ?? ""),
        m: {
          cost: n(r.metrics?.costMicros) / 1e6, clicks: n(r.metrics?.clicks), impressions: n(r.metrics?.impressions),
          conversions: n(r.metrics?.conversions), conversionValue: n(r.metrics?.conversionsValue),
        },
      })),
    };
  };
}

// ---------------------------------------------------------------------------
// One report
// ---------------------------------------------------------------------------

const EMPTY: Record<Source, string[]> = {
  search_console: ["clicks", "impressions", "positionSum"],
  analytics: [...GA4_METRICS],
  google_ads: ["cost", "clicks", "impressions", "conversions", "conversionValue"],
};
const zero = (source: Source) => Object.fromEntries(EMPTY[source].map((k) => [k, 0]));

/** One entry per key: the same keyword in two ad groups is one row. */
function byKey(rows: Raw[]): Map<string, Record<string, number>> {
  const out = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const have = out.get(r.key);
    if (!have) out.set(r.key, { ...r.m });
    else for (const [k, v] of Object.entries(r.m)) have[k] = (have[k] ?? 0) + v;
  }
  return out;
}

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
const per = (a: number, b: number, d: number) => (b ? round(a / b, d) : null);

/** Rates are worked out here from the sums, never averaged. Percentages are 0 to 100. */
export function finish(source: Source, m: Record<string, number>): Metrics {
  if (source === "search_console") {
    return { clicks: m.clicks, impressions: m.impressions, ctrPct: per(m.clicks * 100, m.impressions, 2), avgPosition: per(m.positionSum, m.impressions, 1) };
  }
  if (source === "analytics") {
    return {
      sessions: m.sessions, users: m.totalUsers, engagementPct: per(m.engagedSessions * 100, m.sessions, 1),
      keyEvents: round(m.keyEvents, 2), revenue: round(m.totalRevenue, 2),
    };
  }
  return {
    cost: round(m.cost, 2), clicks: m.clicks, impressions: m.impressions, ctrPct: per(m.clicks * 100, m.impressions, 2), costPerClick: per(m.cost, m.clicks, 2),
    conversions: round(m.conversions, 2), costPerConversion: per(m.cost, m.conversions, 2), conversionValue: round(m.conversionValue, 2),
  };
}

export async function report(source: Source, property: string, token: string, ask: Ask, fetchImpl: typeof fetch = fetch): Promise<Report> {
  const read = (source === "search_console" ? searchConsole : source === "analytics" ? analytics : googleAds)(property, token, fetchImpl);
  const main = MAIN_METRIC[source];
  const broken = ask.by !== "total";
  // A day has no counterpart to compare with row by row; the totals carry the comparison.
  const pairs = broken && ask.by !== "day" && ask.previous !== null;
  const [total, before, now, then] = await Promise.all([
    read("total", ask.current, ask),
    ask.previous ? read("total", ask.previous, ask) : null,
    broken ? read(ask.by, ask.current, ask) : null,
    pairs ? read(ask.by, ask.previous!, ask) : null,
  ]);
  const sum = (f: Fetched) => f.rows.reduce<Record<string, number>>((a, r) => { for (const k of Object.keys(a)) a[k] += r.m[k] ?? 0; return a; }, zero(source));
  const totals = { current: finish(source, sum(total)), previous: before ? finish(source, sum(before)) : null };
  const currency = total.currency ?? before?.currency ?? null;
  if (!now) return { totals, rows: [], truncated: false, currency };

  const cur = byKey(now.rows);
  const prev = then ? byKey(then.rows) : null;
  let rows: Row[] = [...cur].map(([key, m]) => {
    // Missing from a complete list means none recorded. Missing from a cut one means unknown.
    const p = prev?.get(key) ?? (prev && !then!.cut ? zero(source) : null);
    return { key, current: finish(source, m), previous: p ? finish(source, p) : null, change: p ? round(m[main] - p[main], 2) : null };
  });
  if (prev && !now.cut) {
    for (const [key, p] of prev) if (!cur.has(key)) rows.push({ key, current: finish(source, zero(source)), previous: finish(source, p), change: round(-p[main], 2) });
  }
  if (ask.by === "day") rows.sort((a, b) => a.key.localeCompare(b.key));
  else if (ask.order === "gained") rows = rows.filter((r) => (r.change ?? 0) > 0).sort((a, b) => b.change! - a.change!);
  else if (ask.order === "lost") rows = rows.filter((r) => (r.change ?? 0) < 0).sort((a, b) => a.change! - b.change!);
  else rows = rows.filter((r) => cur.has(r.key)).sort((a, b) => (b.current[main] ?? 0) - (a.current[main] ?? 0) || (b.current.impressions ?? 0) - (a.current.impressions ?? 0));
  // For days, keep the latest: that is the end people ask about.
  const shown = ask.by === "day" ? rows.slice(-ask.limit) : rows.slice(0, ask.limit);
  return { totals, rows: shown, truncated: rows.length > shown.length || now.cut, currency };
}
