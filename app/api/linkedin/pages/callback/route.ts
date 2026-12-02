import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { appUrl, withBase } from "@/lib/base-path";
import { encryptCredentials } from "@/lib/crypto";
import { integrationAdmin } from "@/lib/integrations/route-auth";
import { LI_PAGES_PICKER_COOKIE, LI_PAGES_STATE_COOKIE, exchangePagesCode } from "@/lib/social/linkedin-pages";

export const dynamic = "force-dynamic";

function sameString(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Consent granted → hold the token in an encrypted cookie while the person picks the Page for this workspace. */
export async function GET(req: NextRequest) {
  const done = (path: string) => {
    const res = NextResponse.redirect(appUrl(path));
    res.cookies.set(LI_PAGES_STATE_COOKIE, "", { path: withBase("/api/linkedin/pages"), maxAge: 0 });
    return res;
  };
  const fail = (error: string) => done(`/social/accounts?error=${encodeURIComponent(error)}`);

  const params = req.nextUrl.searchParams;
  if (params.get("error")) return fail(`LinkedIn returned: ${params.get("error_description") || params.get("error")}`);

  const [nonce, workspaceId] = (req.cookies.get(LI_PAGES_STATE_COOKIE)?.value ?? "").split(".");
  const state = params.get("state") ?? "";
  const code = params.get("code") ?? "";
  if (!nonce || !state || !code || !sameString(nonce, state)) return fail("The LinkedIn sign-in expired — try again");

  const who = await integrationAdmin();
  if (!who.ok) return fail(who.error);
  if (who.workspaceId !== workspaceId) return fail("The workspace changed during sign-in — try again");

  let token;
  try {
    token = await exchangePagesCode(code);
  } catch (err) {
    return fail((err as Error).message);
  }
  const res = done("/social/accounts/linkedin-pages");
  res.cookies.set(
    LI_PAGES_PICKER_COOKIE,
    await encryptCredentials({ workspaceId, ...token, expiresAt: token.expiresAt.toISOString() }),
    { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: withBase("/social/accounts"), maxAge: 600 },
  );
  return res;
}
