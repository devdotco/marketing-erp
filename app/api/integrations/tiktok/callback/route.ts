import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { IntegrationProvider } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { encryptCredentials } from "@/lib/crypto";
import { appUrl, withBase } from "@/lib/base-path";
import {
  TIKTOK_STATE_COOKIE,
  exchangeTiktokCode,
  hasTiktokScopes,
  tiktokScopes,
  type TiktokCredentials,
} from "@/lib/integrations/tiktok";
import { integrationAdmin } from "@/lib/integrations/route-auth";

export const dynamic = "force-dynamic";

function sameString(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export async function GET(req: NextRequest) {
  const done = (path: string) => {
    const res = NextResponse.redirect(appUrl(path));
    res.cookies.set(TIKTOK_STATE_COOKIE, "", { path: withBase("/api/integrations/tiktok"), maxAge: 0 });
    return res;
  };
  const fail = (error: string) => done(`/integrations?error=${encodeURIComponent(error)}`);

  const params = req.nextUrl.searchParams;
  // The person pressed Cancel on TikTok's screen.
  if (params.get("error")) {
    const code = params.get("error");
    return fail(code === "access_denied" ? "TikTok access was not granted" : `TikTok returned: ${params.get("error_description") || code}`);
  }

  const [nonce, provider, workspaceId] = (req.cookies.get(TIKTOK_STATE_COOKIE)?.value ?? "").split(".");
  const state = params.get("state") ?? "";
  const code = params.get("code") ?? "";
  if (!nonce || !state || !code || !sameString(nonce, state) || !tiktokScopes(provider)) {
    return fail("That TikTok sign-in expired or didn't start here. Try connecting again.");
  }

  const who = await integrationAdmin();
  if (!who.ok) return fail(who.error);
  if (who.workspaceId !== workspaceId) {
    return fail("You switched workspace while connecting. Try again from the workspace you want to connect.");
  }

  let creds: TiktokCredentials;
  try {
    creds = await exchangeTiktokCode(code);
  } catch (err) {
    console.error("[integrations/tiktok] code exchange failed:", (err as Error).message);
    return fail((err as Error).message);
  }

  if (!hasTiktokScopes(provider, creds.scope)) {
    return fail("TikTok connected without the upload permission. Connect again and allow every requested permission.");
  }

  const encryptedCredentials = await encryptCredentials(creds);
  const typedProvider = provider as IntegrationProvider;
  const label = creds.display_name ? `TikTok · ${creds.display_name}` : provider;
  const scopes = creds.scope.split(/[,\s]+/);
  await prisma.integration.upsert({
    where: { workspaceId_provider: { workspaceId, provider: typedProvider } },
    create: { workspaceId, provider: typedProvider, encryptedCredentials, scopes, expiresAt: new Date(creds.expires_at), label },
    update: { encryptedCredentials, scopes, expiresAt: new Date(creds.expires_at), label },
  });

  return done(`/integrations/connect/${provider.toLowerCase()}?connected=1`);
}
