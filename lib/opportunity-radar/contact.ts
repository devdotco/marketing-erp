/**
 * Contact details for a lead's poster, from LeadOcean (leadocean.io), looked up
 * by their LinkedIn profile URL. Internal use only: the details go in the
 * team's alert email so someone can call or email as well as DM.
 *
 * One lookup = one LeadOcean record (flat-rate plan); a miss (404) is free.
 * Docs: https://api.leadocean.io/llms-full.txt — POST /v1/people/enrich.
 * Never throws: a failed lookup leaves the lead without contact details.
 */

const ENRICH_URL = "https://api.leadocean.io/v1/people/enrich";

export interface PosterContact {
  emails: { email: string; type: string; status: string }[];
  phones: { phone: string; doNotCall: boolean }[];
  title?: string;
  company?: string;
  location?: string;
}

interface PersonRecord {
  profile_data?: {
    profile_address?: { city?: string | null; state?: string | null; country_code?: string | null } | null;
  };
  contact_data?: {
    contact_current_experiences?: { company_name?: string | null; job_title?: string | null }[];
    contact_emails?: { email?: string; type?: string; status?: string }[];
    contact_phones?: { phone?: string; dnc?: boolean | null }[];
  };
}

/** Addresses LeadOcean already knows bounce or are traps; not worth showing. */
const DEAD_EMAIL = new Set(["invalid", "spam_trap", "abuse", "disposable"]);

/** A personal LinkedIn profile URL (linkedin.com/in/…), normalised; else undefined. */
export function linkedinProfileUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    if (!/(^|\.)linkedin\.com$/i.test(u.hostname)) return undefined;
    const m = u.pathname.match(/^\/in\/([^/]+)/);
    return m ? `https://www.linkedin.com/in/${m[1]}` : undefined;
  } catch {
    return undefined;
  }
}

export function contactFromRecord(r: PersonRecord | null | undefined): PosterContact | undefined {
  const cd = r?.contact_data;
  if (!cd) return undefined;
  const emails = (cd.contact_emails ?? [])
    .filter((e) => e.email && !DEAD_EMAIL.has(e.status ?? ""))
    .map((e) => ({ email: e.email!, type: e.type ?? "unknown", status: e.status ?? "unknown" }))
    .slice(0, 4);
  const phones = (cd.contact_phones ?? [])
    .filter((p) => p.phone)
    .map((p) => ({ phone: p.phone!, doNotCall: p.dnc === true }))
    .slice(0, 3);
  if (!emails.length && !phones.length) return undefined;
  const job = cd.contact_current_experiences?.[0];
  const a = r?.profile_data?.profile_address;
  const location = [a?.city, a?.state, a?.country_code].filter(Boolean).join(", ");
  return {
    emails,
    phones,
    title: job?.job_title ?? undefined,
    company: job?.company_name ?? undefined,
    location: location || undefined,
  };
}

/** Looks up one poster. Returns undefined on no key, no match or any error. */
export async function lookupPosterContact(
  apiKey: string,
  profileUrl: string,
): Promise<{ contact?: PosterContact; billed: boolean; error?: string }> {
  try {
    const res = await fetch(ENRICH_URL, {
      method: "POST",
      headers: { "x-api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify({ linkedin_url: profileUrl, reveal_email: true }),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 404) return { billed: false };
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      return { billed: false, error: `LeadOcean ${res.status}: ${body.error?.message ?? "request failed"}` };
    }
    const body = (await res.json()) as { data?: PersonRecord };
    return { contact: contactFromRecord(body.data), billed: true };
  } catch (err) {
    return { billed: false, error: `LeadOcean: ${err instanceof Error ? err.message : String(err)}` };
  }
}
