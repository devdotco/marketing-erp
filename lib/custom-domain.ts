/**
 * Custom domains (wla.ai): an agency's own hostname serving this module at the
 * same mount. Traefik on erp-platform-02 routes only hostnames the shell has
 * verified (exact Host() routers, no catch-all — app-erp-io
 * lib/shell/custom-domain.ts), so a request on a host that is not ours IS a
 * verified custom domain and is used as the public origin.
 *
 * Used ONLY to build URLs the browser follows and to choose host-only cookies.
 * Nothing here is ever an input to an authorization decision. Server-to-server
 * calls (shell nav, JWKS, webhooks, CRM) keep their platform URLs: the
 * `__vibe_session` value is valid whatever host it arrived on.
 *
 * Pure (no next/* imports) so the proxy, route handlers, the NextAuth config
 * and the tests can all share it.
 */
import { appUrl, withBase } from "@/lib/base-path";

type HeaderBag = { get(name: string): string | null };

export function requestHost(headers: HeaderBag): string {
  const raw = headers.get("x-forwarded-host") ?? headers.get("host") ?? "";
  return raw.split(",")[0].trim().toLowerCase().replace(/:\d+$/, "");
}

export function isPlatformHost(host: string): boolean {
  if (!host || host === "localhost" || host === "127.0.0.1" || host.endsWith(".localhost")) return true;
  return host === "erp.io" || host.endsWith(".erp.io") || host === "vb.co" || host.endsWith(".vb.co");
}

/** `https://<host>` on a custom domain, else null. */
export function customOrigin(headers: HeaderBag): string | null {
  const host = requestHost(headers);
  return isPlatformHost(host) ? null : `https://${host}`;
}

/** Client-facing modules served on a custom domain, by erp-ui registry key → mount. */
export const DOMAIN_MOUNTS: Record<string, string> = {
  agency: "/agency", crm: "/crm", sdr: "/phony", marketing: "/marketing", salesdev: "/sdr",
};

/**
 * Props for the erp-ui rail on a custom domain: the five client-facing modules
 * on the same host, every other module through the shell's hand-off on this
 * host (its token signs them in on the module's own host), and the shell's
 * pages on this host. Spread into buildRailItems(...) / AppRail.
 */
export function domainRailLinks(origin: string) {
  const urls: Record<string, string> = {};
  for (const [key, mount] of Object.entries(DOMAIN_MOUNTS)) urls[key] = `${origin}${mount}`;
  return {
    urls,
    handoff: (key: string, url: string) =>
      DOMAIN_MOUNTS[key] ? url : `${origin}/api/shell/auth/module-token?aud=${encodeURIComponent(key)}&next=%2F`,
    homeHref: `${origin}/home`,
    notificationsHref: `${origin}/notifications`,
    signOutHref: `${origin}/sign-out`,
  };
}

/**
 * `appUrl` for the host the request arrived on: the custom origin plus the
 * mount on an agency domain, exactly `appUrl(path)` everywhere else.
 */
export function appUrlFor(headers: HeaderBag, path = "/"): string {
  const origin = customOrigin(headers);
  return origin ? `${origin}${withBase(path)}` : appUrl(path);
}

/**
 * The shell's public origin as the browser should see it: the custom host
 * (the shell serves `/` there) or SHELL_URL.
 */
export function shellOriginFor(origin: string | null): string {
  return origin ?? (process.env.SHELL_URL ?? "https://app.erp.io").replace(/\/$/, "");
}

/**
 * The Domain attribute for cookies shared across the suite: `.erp.io` in
 * production on our own hosts, host-only (undefined) on a custom domain —
 * a browser drops a cookie whose Domain does not cover the host that set it.
 */
export function sharedCookieDomain(origin: string | null): string | undefined {
  if (origin) return undefined;
  return process.env.NODE_ENV === "production" ? ".erp.io" : undefined;
}

/**
 * Auth.js `redirect` callback for a custom host.
 *
 * Auth.js resolves every post-sign-in redirect against its `baseUrl`, which is
 * NEXTAUTH_URL's origin (app.erp.io) when that is set — so a hand-off completed
 * on portal.acme.com would land the person on app.erp.io, where their host-only
 * session does not exist. Same rules as Auth.js's default (relative paths and
 * same-origin URLs only, anything else falls back to the root), with the
 * custom origin standing in for `baseUrl`.
 */
export function customHostRedirect(origin: string) {
  return async ({ url, baseUrl }: { url: string; baseUrl: string }): Promise<string> => {
    if (url.startsWith("/")) return `${origin}${url}`;
    try {
      const u = new URL(url);
      if (u.origin === origin || u.origin === new URL(baseUrl).origin) {
        return `${origin}${u.pathname}${u.search}${u.hash}`;
      }
    } catch {
      // not a URL — fall through to the default
    }
    return origin;
  };
}
