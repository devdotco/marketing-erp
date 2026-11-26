import { randomBytes } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { appUrl, withBase } from "@/lib/base-path";
import { TIKTOK_STATE_COOKIE, tiktokAuthUrl, tiktokScopes } from "@/lib/integrations/tiktok";
import { integrationAdmin } from "@/lib/integrations/route-auth";

export const dynamic = "force-dynamic";

/** Top-level navigation from the Connect button → TikTok's consent screen. */
export async function GET(req: NextRequest) {
  const back = (error: string) =>
    NextResponse.redirect(appUrl(`/integrations?error=${encodeURIComponent(error)}`));

  const provider = (req.nextUrl.searchParams.get("provider") ?? "").toUpperCase();
  if (!tiktokScopes(provider)) return back("Unknown TikTok integration");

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
