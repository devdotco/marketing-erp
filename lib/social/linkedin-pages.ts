/**
 * LinkedIn company Pages, through a SEPARATE LinkedIn app that carries only the
 * Community Management API (LinkedIn refuses that product on an app with any
 * other product, so the personal-profile app in linkedin-oauth.ts can't do it).
 *
 * Env: LINKEDIN_CM_CLIENT_ID, LINKEDIN_CM_CLIENT_SECRET. Redirect URI on that
 * app: {app}/api/linkedin/pages/callback.
 *
 * No openid here (also another product): the token identifies the member only
 * through the Pages they administer, which is all a Page connection needs.
 */
import { appUrl } from "@/lib/base-path";

const LI_BASE = "https://www.linkedin.com";
const REST = "https://api.linkedin.com/rest";
/** Pinned; LinkedIn retires a version about a year after release. Bump by hand. */
export const LINKEDIN_VERSION = "202510";
export const LI_PAGES_STATE_COOKIE = "li_pages_state";
/** Carries the member token from /callback to the picker page, encrypted. */
export const LI_PAGES_PICKER_COOKIE = "li_pages_picker";

const SCOPES = ["w_organization_social", "r_organization_social", "rw_organization_admin"];

export function linkedinPagesConfigured(): boolean {
  return Boolean(process.env.LINKEDIN_CM_CLIENT_ID && process.env.LINKEDIN_CM_CLIENT_SECRET);
}

export function linkedinPagesRedirectUri(): string {
  return appUrl("/api/linkedin/pages/callback");
}

export function linkedinPagesAuthUrl(state: string): string {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: process.env.LINKEDIN_CM_CLIENT_ID!,
    redirect_uri: linkedinPagesRedirectUri(),
    scope: SCOPES.join(" "),
    state,
  });
  return `${LI_BASE}/oauth/v2/authorization?${params}`;
}

export type LinkedInPagesToken = { accessToken: string; refreshToken: string | null; expiresAt: Date; scope: string };

async function tokenRequest(fields: Record<string, string>): Promise<LinkedInPagesToken> {
  const res = await fetch(`${LI_BASE}/oauth/v2/accessToken`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      ...fields,
      client_id: process.env.LINKEDIN_CM_CLIENT_ID!,
      client_secret: process.env.LINKEDIN_CM_CLIENT_SECRET!,
    }),
  });
  if (!res.ok) throw new Error(`LinkedIn token request failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  const t = (await res.json()) as { access_token: string; expires_in: number; refresh_token?: string; scope?: string };
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? fields.refresh_token ?? null,
    expiresAt: new Date(Date.now() + t.expires_in * 1000),
    scope: t.scope ?? SCOPES.join(","),
  };
}

export function exchangePagesCode(code: string): Promise<LinkedInPagesToken> {
  return tokenRequest({ grant_type: "authorization_code", code, redirect_uri: linkedinPagesRedirectUri() });
}

/** Only apps LinkedIn has enabled for refresh tokens get one; without it the Page is reconnected every 60 days. */
export function refreshPagesToken(refreshToken: string): Promise<LinkedInPagesToken> {
  return tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
}

export function restHeaders(accessToken: string): Record<string, string> {
  return { Authorization: `Bearer ${accessToken}`, "LinkedIn-Version": LINKEDIN_VERSION, "X-Restli-Protocol-Version": "2.0.0" };
}

export type AdminPage = { urn: string; name: string; vanityName?: string };

/** Pages the member administers. */
export async function listAdminPages(accessToken: string): Promise<AdminPage[]> {
  const acls = await fetch(`${REST}/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED`, { headers: restHeaders(accessToken) });
  if (!acls.ok) throw new Error(`LinkedIn Page list failed (${acls.status}): ${(await acls.text()).slice(0, 300)}`);
  const urns = ((await acls.json()) as { elements?: { organization: string }[] }).elements?.map((e) => e.organization) ?? [];
  const pages: AdminPage[] = [];
  for (const urn of urns) {
    const id = urn.split(":").pop();
    const res = await fetch(`${REST}/organizations/${id}`, { headers: restHeaders(accessToken) });
    const org = res.ok ? ((await res.json()) as { localizedName?: string; vanityName?: string }) : {};
    pages.push({ urn, name: org.localizedName ?? urn, vanityName: org.vanityName });
  }
  return pages;
}
