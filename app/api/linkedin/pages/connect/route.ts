import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { appUrl, withBase } from "@/lib/base-path";
import { integrationAdmin } from "@/lib/integrations/route-auth";
import { LI_PAGES_STATE_COOKIE, linkedinPagesAuthUrl, linkedinPagesConfigured } from "@/lib/social/linkedin-pages";

export const dynamic = "force-dynamic";

/** Connect button → LinkedIn consent on the Community Management app. */
export async function GET() {
  const back = (error: string) => NextResponse.redirect(appUrl(`/social/accounts?error=${encodeURIComponent(error)}`));
  if (!linkedinPagesConfigured()) return back("LinkedIn Pages is not configured on this server");
  const who = await integrationAdmin();
  if (!who.ok) return back(who.error);

  const nonce = randomBytes(24).toString("base64url");
  const res = NextResponse.redirect(linkedinPagesAuthUrl(nonce));
  // Binds the callback to this browser and this workspace.
  res.cookies.set(LI_PAGES_STATE_COOKIE, `${nonce}.${who.workspaceId}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: withBase("/api/linkedin/pages"),
    maxAge: 600,
  });
  return res;
}
