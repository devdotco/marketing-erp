import { NextRequest, NextResponse } from "next/server";
import { appUrlFor, connectElsewhereMessage, customOrigin } from "@/lib/custom-domain";
import { auth } from "@/lib/auth";
import { getAuthorizationUrl } from "@/lib/social/linkedin-oauth";
import crypto from "crypto";

export const dynamic = "force-dynamic";


export async function GET(req: NextRequest) {
  // On an agency custom domain this flow cannot complete (its redirect URI is
  // registered on app.erp.io): refuse before any state cookie is set.
  if (customOrigin(req.headers)) {
    return NextResponse.redirect(
      appUrlFor(req.headers, `/social/accounts?error=${encodeURIComponent(connectElsewhereMessage("LinkedIn"))}`),
    );
  }
  const session = await auth();
  // On an agency's custom domain, its own /login (lib/custom-domain.ts).
  if (!session?.user) return NextResponse.redirect(appUrlFor(req.headers, "/login"));

  const includeOrg = req.nextUrl.searchParams.get("org") === "1";
  const state = `${crypto.randomBytes(16).toString("hex")}:${includeOrg ? "1" : "0"}`;

  const res = NextResponse.redirect(getAuthorizationUrl(state, includeOrg));

  res.cookies.set("li_oauth_state", state, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    maxAge: 600,
    path: "/",
  });

  return res;
}
