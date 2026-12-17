import { NextRequest, NextResponse } from "next/server";
import { signIn } from "@/lib/auth";
import { withBase } from "@/lib/base-path";
import { appUrlFor } from "@/lib/custom-domain";

/**
 * Where the shell hands off.
 *
 *   app.erp.io/api/shell/auth/module-token?aud=marketing&next=/
 *     → app.erp.io/marketing/api/auth/shell?token=…&next=/
 *
 * Deliberately NOT under `/api/auth/callback`. That path belongs to NextAuth,
 * which routes it by provider — a bare `/api/auth/callback?token=…` is not a
 * route it has, so it answered `/login?error=Configuration` and a new customer's
 * first impression of the product was a login error. This is the app's own
 * path, and it hands the token to the provider that knows what to do with it.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get("token");
  const next = safeNext(req.nextUrl.searchParams.get("next"));

  if (!token) return fail(req, "missing token");

  try {
    // `withBase`, because Auth.js resolves redirectTo against the site ORIGIN.
    // A bare "/" is app.erp.io/, which is the shell — so a successful hand-off
    // signed the person in and then dropped them in a different application.
    await signIn("shell", { token, redirectTo: withBase(next) });
    return fail(req, "sign in did not complete");
  } catch (err) {
    // NextAuth signals its redirect by throwing; anything with a digest is that
    // and must be rethrown or the person never leaves this route.
    if (isRedirect(err)) throw err;
    console.error("[auth] shell hand-off failed:", (err as Error).message);
    return fail(req, "hand-off failed");
  }
}

/** A path inside this app, never a URL — an open redirect on a sign-in route is a way out with a session. */
function safeNext(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "/";
  return raw;
}

function isRedirect(err: unknown): boolean {
  return typeof (err as { digest?: unknown } | null)?.digest === "string"
    && ((err as { digest: string }).digest.startsWith("NEXT_REDIRECT"));
}

/**
 * Back to the login page with something a person can act on.
 *
 * The reason is a fixed short string, never the verification error: why a
 * signature failed is information an attacker is asking for.
 */
function fail(req: NextRequest, reason: string): NextResponse {
  // `appUrl` carries the mount. NEXTAUTH_URL alone would drop it and send the
  // person to the shell's /login, which is a different application. On an
  // agency's custom domain, the same /login on that host (lib/custom-domain.ts).
  const url = new URL(appUrlFor(req.headers, "/login"));
  url.searchParams.set("error", "ShellHandoff");
  url.searchParams.set("detail", reason);
  return NextResponse.redirect(url);
}
