/** Which connected site a person means: pure, so the rules are tested as they run. */
import type { Source } from "./report";

export type Site = { workspaceId: string; slug: string; workspace: string; sources: Partial<Record<Source, { id: string; property: string | null }>> };

const norm = (s: string) => s.trim().toLowerCase().replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");

export function siteName(s: Site): string {
  const p = s.sources.search_console?.property;
  return p ? norm(p) : s.workspace;
}

/** "dev.co", "DEV.co", a slug or the property's address. Exact after tidying: never a guess. */
export function matchSites(sites: Site[], wanted: string): Site[] {
  const w = norm(wanted);
  if (!w) return sites;
  return sites.filter((s) => [s.slug, s.workspace, siteName(s)].some((v) => norm(v) === w));
}
