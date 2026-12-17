import { randomBytes } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { withBase } from "@/lib/base-path";
import { appUrlFor, connectElsewhereMessage, customOrigin } from "@/lib/custom-domain";
import { TIKTOK_STATE_COOKIE, tiktokAuthUrl, tiktokScopes } from "@/lib/integrations/tiktok";
import { integrationAdmin } from "@/lib/integrations/route-auth";

export const dynamic = "force-dynamic";

/** Top-level navigation from the Connect button → TikTok's consent screen. */
export async function GET(req: NextRequest) {
  // `appUrlFor`: these redirects answer a click on this host, so on an agency's
  // custom domain they stay there (lib/custom-domain.ts).
  const back = (error: string) =>
    NextResponse.redirect(appUrlFor(req.headers, `/integrations?error=${encodeURIComponent(error)}`));

  const provider = (req.nextUrl.searchParams.get("provider") ?? "").toUpperCase();
  if (!tiktokScopes(provider)) return back("Unknown TikTok integration");

  // Defence in depth for the hidden button: on an agency custom domain this
  // flow cannot complete (the redirect URI is registered on app.erp.io), so
  // refuse before any state cookie is set and send them back to the page.
  if (customOrigin(req.headers)) {
    const page = `/integrations/connect/${provider.toLowerCase()}?error=${encodeURIComponent(connectElsewhereMessage("TikTok"))}`;
    return NextResponse.redirect(appUrlFor(req.headers, page));
  }

  const who = await integrationAdmin();
  if (!who.ok) return back(who.error);

  const nonce = randomBytes(24).toString("base64url");
  let url: string;
  try {
    url = tiktokAuthUrl(provider, nonce);
  } catch (err) {
    return back((err as Error).message);
  }

  const res = NextResponse.redirect(url);
  // Binds the callback to this browser, this provider and this workspace —
  // switching workspace mid-consent must not land the grant on the other one.
  res.cookies.set(TIKTOK_STATE_COOKIE, `${nonce}.${provider}.${who.workspaceId}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: withBase("/api/integrations/tiktok"),
    maxAge: 600,
  });
  return res;
}
