/**
 * Custom domains (wla.ai): browser-facing URLs and cookie domains on an
 * agency's own host vs our own. No network, no database.
 * Run with `npm run test:custom-domain`.
 *
 * The invariant under test is two-sided: on a custom host every URL the
 * browser follows stays on that host, and on app.erp.io / *.vb.co / localhost
 * nothing changes at all.
 */
import {
  requestHost, isPlatformHost, customOrigin, domainRailLinks, appUrlFor,
  shellOriginFor, sharedCookieDomain, customHostRedirect,
  platformAppUrl, connectElsewhereMessage, productLabel, pageTitle,
} from "@/lib/custom-domain";
import { shellHandoffUrl } from "@/lib/shell-handoff";

let failures = 0;
const check = (name: string, cond: boolean, got?: unknown) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : `  got: ${JSON.stringify(got)}`}`);
  if (!cond) failures += 1;
};
const h = (o: Record<string, string>) => new Headers(o);

process.env.NEXT_PUBLIC_APP_URL = "https://app.erp.io/marketing";
process.env.SHELL_URL = "https://app.erp.io";

const CUSTOM = h({ host: "portal.acme-agency.com" });
const PLATFORM = h({ host: "app.erp.io" });

// ── host detection ───────────────────────────────────────────────────────
check("requestHost prefers x-forwarded-host, first value, no port, lowercased",
  requestHost(h({ host: "internal:3000", "x-forwarded-host": "Portal.Acme.com:443, proxy" })) === "portal.acme.com",
  requestHost(h({ host: "internal:3000", "x-forwarded-host": "Portal.Acme.com:443, proxy" })));
check("requestHost falls back to host", requestHost(h({ host: "app.erp.io:3000" })) === "app.erp.io");
for (const host of ["", "localhost", "127.0.0.1", "marketing.localhost", "erp.io", "app.erp.io", "vb.co", "app.vb.co"]) {
  check(`platform host: ${JSON.stringify(host)}`, isPlatformHost(host));
}
for (const host of ["portal.acme-agency.com", "erp.io.evil.com", "notvb.co", "xerp.io"]) {
  check(`custom host: ${host}`, !isPlatformHost(host));
}
check("customOrigin on a custom host", customOrigin(CUSTOM) === "https://portal.acme-agency.com", customOrigin(CUSTOM));
check("customOrigin null on app.erp.io", customOrigin(PLATFORM) === null);
check("customOrigin null with no host header", customOrigin(h({})) === null);

// ── callback origin: the hand-off failure / login redirect ───────────────
check("appUrlFor on app.erp.io is exactly appUrl",
  appUrlFor(PLATFORM, "/login") === "https://app.erp.io/marketing/login", appUrlFor(PLATFORM, "/login"));
check("appUrlFor on a custom host keeps the host and the mount",
  appUrlFor(CUSTOM, "/login") === "https://portal.acme-agency.com/marketing/login", appUrlFor(CUSTOM, "/login"));

// ── Auth.js redirect after sign-in (custom host only) ────────────────────
await (async () => {
  const redirect = customHostRedirect("https://portal.acme-agency.com");
  const baseUrl = "https://app.erp.io"; // NEXTAUTH_URL's origin
  check("redirect: relative path lands on the custom host",
    (await redirect({ url: "/marketing/agents", baseUrl })) === "https://portal.acme-agency.com/marketing/agents");
  check("redirect: an app.erp.io URL is moved to the custom host",
    (await redirect({ url: "https://app.erp.io/marketing/x?y=1#z", baseUrl })) === "https://portal.acme-agency.com/marketing/x?y=1#z");
  check("redirect: a same-host URL is kept",
    (await redirect({ url: "https://portal.acme-agency.com/marketing/x", baseUrl })) === "https://portal.acme-agency.com/marketing/x");
  check("redirect: a foreign URL falls back to the custom root (never followed)",
    (await redirect({ url: "https://evil.example/steal", baseUrl })) === "https://portal.acme-agency.com");
})();

// ── shell hand-off redirect ──────────────────────────────────────────────
{
  const platform = shellHandoffUrl("/agents?x=1");
  check("hand-off on app.erp.io is unchanged",
    platform.toString() === "https://app.erp.io/api/shell/auth/module-token?aud=marketing&next=%2Fagents%3Fx%3D1", platform.toString());
  const custom = shellHandoffUrl("/agents?x=1", customOrigin(CUSTOM));
  check("hand-off on a custom host goes to the shell on that host",
    custom.toString() === "https://portal.acme-agency.com/api/shell/auth/module-token?aud=marketing&next=%2Fagents%3Fx%3D1", custom.toString());
  check("shellOriginFor platform = SHELL_URL", shellOriginFor(null) === "https://app.erp.io");
  check("shellOriginFor custom = custom origin", shellOriginFor("https://portal.acme-agency.com") === "https://portal.acme-agency.com");
}

// ── cookies ──────────────────────────────────────────────────────────────
{
  const env = process.env as Record<string, string | undefined>;
  const prev = env.NODE_ENV;
  env.NODE_ENV = "production";
  check("cookie domain .erp.io in production on our hosts", sharedCookieDomain(null) === ".erp.io");
  check("cookie host-only in production on a custom host", sharedCookieDomain("https://portal.acme-agency.com") === undefined);
  env.NODE_ENV = "development";
  check("cookie host-only in development", sharedCookieDomain(null) === undefined);
  env.NODE_ENV = prev;
}

// ── rail ─────────────────────────────────────────────────────────────────
{
  const rail = domainRailLinks("https://portal.acme-agency.com");
  check("rail: the five client-facing modules on the custom host",
    rail.urls.marketing === "https://portal.acme-agency.com/marketing" && rail.urls.sdr === "https://portal.acme-agency.com/phony"
      && rail.urls.salesdev === "https://portal.acme-agency.com/sdr" && rail.urls.crm === "https://portal.acme-agency.com/crm"
      && rail.urls.agency === "https://portal.acme-agency.com/agency", rail.urls);
  check("rail: a domain module is linked directly", rail.handoff("crm", rail.urls.crm) === "https://portal.acme-agency.com/crm");
  check("rail: any other module goes through the shell hand-off on this host",
    rail.handoff("pm", "https://app.erp.io/pm") === "https://portal.acme-agency.com/api/shell/auth/module-token?aud=pm&next=%2F");
  check("rail: shell pages on this host",
    rail.homeHref === "https://portal.acme-agency.com/home" && rail.signOutHref === "https://portal.acme-agency.com/sign-out"
      && rail.notificationsHref === "https://portal.acme-agency.com/notifications");
}

// ── email-only / platform-only connections, neutral copy ─────────────────
{
  check("platformAppUrl is app.erp.io/marketing regardless of NEXT_PUBLIC_APP_URL",
    platformAppUrl("/integrations/connect/google_analytics") === "https://app.erp.io/marketing/integrations/connect/google_analytics");
  check("connectElsewhereMessage names the provider and app.erp.io",
    connectElsewhereMessage("LinkedIn").startsWith("Connect LinkedIn from app.erp.io"));
  check("productLabel unchanged on our hosts", productLabel(null) === "marketing.erp.io");
  check("productLabel neutral on a custom host", productLabel("https://portal.acme-agency.com") === "Marketing");
  check("pageTitle uses the root template on our hosts", pageTitle(null, "Sign in") === "Sign in");
  const t = pageTitle("https://portal.acme-agency.com", "Sign in");
  check("pageTitle names no erp.io on a custom host",
    typeof t === "object" && t.absolute === "Sign in | Marketing" && !/erp/i.test(t.absolute), t);
}

console.log(failures ? `\n${failures} failure(s)` : "\nall passed");
if (failures) process.exit(1);
