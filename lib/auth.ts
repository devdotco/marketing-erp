import NextAuth from "next-auth";
import { headers } from "next/headers";
import { PrismaAdapter } from "@auth/prisma-adapter";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider from "next-auth/providers/google";
import { googleProofAction } from "@/lib/security/google-proof";
import SendGridProvider from "next-auth/providers/sendgrid";
import bcrypt from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { verifyShellToken } from "@/lib/shell-token";
import { provisionFromShell } from "@/lib/shell-provision";
import { writeActiveWorkspaceCookie } from "@/lib/active-workspace";
import { customHostRedirect, customOrigin, sharedCookieDomain } from "@/lib/custom-domain";
import { $Enums } from "@prisma/client";
type MemberRole = $Enums.MemberRole;

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      name?: string | null;
      email?: string | null;
      image?: string | null;
      isSuperAdmin: boolean;
    };
  }
}

/**
 * The request's custom-domain origin, or null on our own hosts.
 *
 * NextAuth calls the lazy config with the request when it has one (route
 * handlers, the proxy) and with `undefined` from `auth()`/`signIn()`/`signOut()`
 * in server components and actions — there `headers()` is the same request.
 * Outside any request (a script, the worker) there is no host: platform
 * behaviour, which is what every caller got before this was lazy.
 */
async function requestOrigin(req: Request | undefined): Promise<string | null> {
  if (req) return customOrigin(req.headers);
  try {
    return customOrigin(await headers());
  } catch {
    return null;
  }
}

/**
 * Lazy (`NextAuth(req => config)`, next-auth 5.0.0-beta.32) rather than a
 * static object: two things depend on the host the request arrived on, and a
 * static config is fixed at module load.
 *
 *  - the session cookie's Domain. `.erp.io` is what lets every erp.io host
 *    share it; on an agency's custom domain (lib/custom-domain.ts) a browser
 *    DROPS a cookie with that Domain, so there it is host-only.
 *  - where sign-in lands afterwards. See customHostRedirect.
 *
 * On our own hosts `origin` is null and the config is exactly what it was.
 */
export const { handlers, auth, signIn, signOut } = NextAuth(async (req) => {
  const origin = await requestOrigin(req);
  return {
    adapter: PrismaAdapter(prisma),
    // The app is mounted at /marketing, and NextAuth builds its own callback URLs
    // from this rather than from Next's basePath. Left at the default it would
    // send providers to app.erp.io/api/auth/callback/… — the SHELL's origin, which
    // has no such route.
    basePath: "/marketing/api/auth",
    // Required when running behind Cloudflare / Traefik — without this NextAuth v5
    // throws UntrustedHost on every session check
    trustHost: true,
    // JWT strategy is required for CredentialsProvider — database sessions don't
    // support credentials-based auth in NextAuth v5
    session: { strategy: "jwt" },

    // Shared .erp.io cookie so all subdomains share a single session — host-only
    // on a custom domain, where `.erp.io` would be rejected by the browser.
    cookies: {
      sessionToken: {
        name:
          process.env.NODE_ENV === "production"
            ? "__Secure-next-auth.session-token"
            : "next-auth.session-token",
        options: {
          httpOnly: true,
          sameSite: "lax",
          path: "/",
          secure: process.env.NODE_ENV === "production",
          domain: sharedCookieDomain(origin),
        },
      },
    },

    providers: [
      CredentialsProvider({
        name: "credentials",
        credentials: {
          email: { label: "Email", type: "email" },
          password: { label: "Password", type: "password" },
        },
        async authorize(credentials) {
          if (!credentials?.email || !credentials?.password) return null;
          try {
            const user = await prisma.user.findUnique({
              where: { email: credentials.email as string },
            });
            if (!user?.passwordHash) return null;
            const valid = await bcrypt.compare(
              credentials.password as string,
              user.passwordHash
            );
            if (!valid) return null;
            return { id: user.id, email: user.email, name: user.name, image: user.image };
          } catch (err) {
            console.error("[auth] authorize error:", err);
            return null;
          }
        },
      }),

      /**
       * Arriving from app.erp.io.
       *
       * A provider rather than a bespoke route because NextAuth owns session
       * creation here: minting a session cookie by hand beside it is how two
       * notions of "signed in" start to disagree. The token is the credential —
       * short-lived, single-audience, signed by the shell — and it is verified
       * before anything is written.
       *
       * Local password and Google sign-in keep working alongside this. Somebody
       * who already has an account here is matched on their email rather than
       * given a second one.
       */
      CredentialsProvider({
        id: "shell",
        name: "erp.io",
        credentials: { token: { label: "Shell token", type: "text" } },
        async authorize(credentials) {
          const token = credentials?.token;
          if (typeof token !== "string" || !token) return null;
          try {
            const claims = await verifyShellToken(token);
            const { user, workspaceId } = await provisionFromShell(claims);
            // Land in the workspace of the org the person is acting as in the
            // shell. Without this, someone in two orgs who switched in the shell
            // and opened Marketing saw whichever workspace the cookie last named.
            // The membership was just ensured above, so the cookie names one they
            // belong to; getActiveWorkspaceId re-checks membership on every read.
            if (workspaceId) {
              await writeActiveWorkspaceCookie(workspaceId).catch((err) =>
                console.warn("[auth] could not set active workspace:", (err as Error).message),
              );
            }
            return { id: user.id, email: user.email, name: user.name, image: user.image };
          } catch (err) {
            // Never surfaced to the browser: the reason a signature failed is a
            // signature oracle. Logged so a real misconfiguration is findable.
            console.error("[auth] shell hand-off rejected:", (err as Error).message);
            return null;
          }
        },
      }),

      // Not offered on an agency custom domain (email-only there, 2026-12-17):
      // Google's redirect URI is registered on app.erp.io, so a flow started
      // on the custom host cannot complete. The sign-in pages hide the button;
      // this makes /api/auth/signin/google refuse too.
      ...(origin
        ? []
        : [
            GoogleProvider({
              clientId: process.env.GOOGLE_CLIENT_ID ?? "",
              clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
              allowDangerousEmailAccountLinking: true,
            }),
          ]),

      // SendGrid email provider for magic links — no nodemailer required
      SendGridProvider({
        apiKey: process.env.SENDGRID_API_KEY ?? "",
        from: process.env.EMAIL_FROM ?? "noreply@erp.io",
      }),
    ],

    callbacks: {
      // Custom domain only: keep post-sign-in redirects on that host instead of
      // NEXTAUTH_URL's. Absent on our own hosts, so Auth.js's default applies.
      ...(origin ? { redirect: customHostRedirect(origin) } : {}),

      async jwt({ token, user }) {
        if (user) {
          token.sub = user.id;
        }
        return token;
      },

      async session({ session, token }) {
        if (session.user && token?.sub) {
          session.user.id = token.sub;
          try {
            const superAdminMembership = await prisma.workspaceMember.findFirst({
              where: { userId: token.sub, role: "SUPER_ADMIN" as MemberRole },
            });
            session.user.isSuperAdmin = !!superAdminMembership;
          } catch {
            session.user.isSuperAdmin = false;
          }
        }
        return session;
      },
    },

    events: {
      // A Google sign-in with a verified matching address proves the inbox: mark
      // the account verified and void any password set before it was proven.
      // See lib/security/google-proof.ts. Never blocks the sign-in itself.
      async signIn({ user, account, profile }) {
        try {
          if (!user?.id) return;
          const current = await prisma.user.findUnique({
            where: { id: user.id },
            select: { email: true, emailVerified: true },
          });
          if (!current) return;
          const action = googleProofAction({
            provider: account?.provider,
            profileEmail: profile?.email,
            profileEmailVerified: (profile as { email_verified?: unknown } | undefined)?.email_verified,
            accountEmail: current.email,
            alreadyVerified: Boolean(current.emailVerified),
          });
          if (action === "verify") {
            await prisma.user.update({
              where: { id: user.id },
              data: { emailVerified: new Date(), passwordHash: null },
            });
          }
        } catch (err) {
          console.error("[auth] google proof update failed:", (err as Error).message);
        }
      },
    },

    // Mount-prefixed. NextAuth resolves these against the site ORIGIN, not
    // against Next's basePath, so a bare "/login" sends people to app.erp.io/login
    // — the shell's sign-in, a different application. Nothing warns about it: the
    // redirect is well formed, it just arrives somewhere else.
    pages: {
      signIn: "/marketing/login",
      error: "/marketing/login",
      verifyRequest: "/marketing/verify-request",
    },
  };
});
