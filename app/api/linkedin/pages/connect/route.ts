import { randomBytes } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { withBase } from "@/lib/base-path";
import { appUrlFor, connectElsewhereMessage, customOrigin } from "@/lib/custom-domain";
import { integrationAdmin } from "@/lib/integrations/route-auth";
import { LI_PAGES_STATE_COOKIE, linkedinPagesAuthUrl, linkedinPagesConfigured } from "@/lib/social/linkedin-pages";

export const dynamic = "force-dynamic";

/** Connect button → LinkedIn consent on the Community Management app. */
export async function GET(req: NextRequest) {
  // On an agency custom domain this flow cannot complete (its redirect URI is
  // registered on app.erp.io): refuse before any state cookie is set.
  if (customOrigin(req.headers)) {
    return NextResponse.redirect(
      appUrlFor(req.headers, `/social/accounts?error=${encodeURIComponent(connectElsewhereMessage("LinkedIn"))}`),
    );
  }
  // `appUrlFor`: these redirects answer a click on this host, so on an agency's
  // custom domain they stay there (lib/custom-domain.ts).
  const back = (error: string) => NextResponse.redirect(appUrlFor(req.headers, `/social/accounts?error=${encodeURIComponent(error)}`));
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
