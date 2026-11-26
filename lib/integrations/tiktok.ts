/**
 * TikTok OAuth (Login Kit v2) for the video agent's inbox drafts.
 *
 * Scopes: user.info.basic (to label the connection with the account's name) and
 * video.upload (send a video to the creator's inbox as a draft). Not
 * video.publish: Direct Post needs TikTok's audit, and posts from an unaudited
 * app are forced private. Inbox drafts are posted by the creator from the app,
 * so they are public like any other post.
 *
 * Access tokens last 24 h, refresh tokens a year; refreshed here on use, like
 * google.ts. The app's redirect URI, registered on developers.tiktok.com:
 *
 *   https://app.erp.io/marketing/api/integrations/tiktok/callback
 *
 * Env: TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET.
 */
import type { Integration } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { decryptCredentials, encryptCredentials } from "@/lib/crypto";
import { appUrl } from "@/lib/base-path";
import { CONNECT_METHODS } from "./catalog";

export const TIKTOK_STATE_COOKIE = "tiktok_integration_state";

const AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/";
const TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
const USER_URL = "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name";

export type TiktokCredentials = {
  access_token: string;
  refresh_token: string;
  /** Epoch ms. */
  expires_at: number;
  scope: string;
  open_id: string;
  display_name?: string;
};

export function tiktokRedirectUri(): string {
  return appUrl("/api/integrations/tiktok/callback");
}

export function tiktokScopes(provider: string): string[] | null {
  const method = CONNECT_METHODS[provider]?.method;
  return method?.kind === "tiktok" ? method.scopes : null;
}

function clientConfig() {
  const clientKey = process.env.TIKTOK_CLIENT_KEY;
  const clientSecret = process.env.TIKTOK_CLIENT_SECRET;
  if (!clientKey || !clientSecret) throw new Error("TikTok OAuth is not configured on this server");
  return { clientKey, clientSecret };
}

export function tiktokAuthUrl(provider: string, state: string): string {
  const scopes = tiktokScopes(provider);
  if (!scopes) throw new Error(`${provider} is not a TikTok integration`);
  const params = new URLSearchParams({
    client_key: clientConfig().clientKey,
    redirect_uri: tiktokRedirectUri(),
    response_type: "code",
    // TikTok wants commas, not spaces.
    scope: scopes.join(","),
    state,
  });
  return `${AUTH_URL}?${params}`;
}

type TokenResponse = {
  access_token: string;
  expires_in: number;
  refresh_token: string;
  scope: string;
  open_id: string;
  error?: string;
  error_description?: string;
};

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const { clientKey, clientSecret } = clientConfig();
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_key: clientKey, client_secret: clientSecret, ...body }),
  });
  const data = (await res.json().catch(() => ({}))) as TokenResponse;
  if (!res.ok || data.error) {
    const err = new Error(data.error_description || data.error || `TikTok token endpoint ${res.status}`);
    (err as Error & { code?: string }).code = data.error;
    throw err;
  }
  return data;
}

export async function exchangeTiktokCode(code: string): Promise<TiktokCredentials> {
  const t = await tokenRequest({ code, grant_type: "authorization_code", redirect_uri: tiktokRedirectUri() });
  const creds: TiktokCredentials = {
    access_token: t.access_token,
    refresh_token: t.refresh_token,
    expires_at: Date.now() + t.expires_in * 1000,
    scope: t.scope,
    open_id: t.open_id,
  };
  // Only a label: a failure here must not lose the grant.
  const me = await fetch(USER_URL, { headers: { Authorization: `Bearer ${t.access_token}` } })
    .then((r) => r.json() as Promise<{ data?: { user?: { display_name?: string } } }>)
    .catch(() => null);
  creds.display_name = me?.data?.user?.display_name;
  return creds;
}

export function hasTiktokScopes(provider: string, granted: string): boolean {
  const have = new Set(granted.split(/[,\s]+/));
  return (tiktokScopes(provider) ?? []).every((s) => have.has(s));
}

/** Decrypt, refreshing and persisting the access token when it is within a minute of expiry. */
export async function tiktokCredentials(integration: Integration): Promise<TiktokCredentials> {
  const creds = await decryptCredentials<TiktokCredentials>(integration.encryptedCredentials);
  if (creds.expires_at > Date.now() + 60_000) return creds;
  let t: TokenResponse;
  try {
    t = await tokenRequest({ refresh_token: creds.refresh_token, grant_type: "refresh_token" });
  } catch (err) {
    if ((err as Error & { code?: string }).code === "invalid_grant") {
      throw new Error("TikTok access was revoked or expired — reconnect it on the Integrations page");
    }
    throw err;
  }
  const next: TiktokCredentials = {
    ...creds,
    access_token: t.access_token,
    refresh_token: t.refresh_token ?? creds.refresh_token,
    expires_at: Date.now() + t.expires_in * 1000,
    scope: t.scope ?? creds.scope,
  };
  await prisma.integration.update({
    where: { id: integration.id },
    data: { encryptedCredentials: await encryptCredentials(next), expiresAt: new Date(next.expires_at) },
  });
  return next;
}
