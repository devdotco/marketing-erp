"use client";

import { createContext, useContext } from "react";
import { platformAppUrl, productLabel } from "@/lib/custom-domain";

/**
 * The request's custom-domain origin for client components (null on our own
 * hosts). Worked out on the server from the request (lib/custom-domain.ts) and
 * handed down, so server and client render the same thing — never read from
 * `window.location`, which would differ on the first render and mismatch.
 */
const CustomOriginContext = createContext<string | null>(null);

export function CustomOriginProvider({ origin, children }: { origin: string | null; children: React.ReactNode }) {
  return <CustomOriginContext.Provider value={origin}>{children}</CustomOriginContext.Provider>;
}

export function useCustomOrigin(): string | null {
  return useContext(CustomOriginContext);
}

/** "marketing.erp.io" on our hosts, "Marketing" on an agency's domain. */
export function ProductLabel() {
  return <>{productLabel(useCustomOrigin())}</>;
}

/**
 * A link that starts a third-party OAuth flow — or, on a custom domain, where
 * that flow cannot complete (its redirect URI is registered on app.erp.io),
 * a note sending the person to the same page on app.erp.io instead.
 */
export function OAuthStart({
  href, className, provider, page, children,
}: {
  href: string;
  className?: string;
  provider: string;
  /** This app's path (unmounted) for the page the button is on. */
  page: string;
  children: React.ReactNode;
}) {
  const origin = useCustomOrigin();
  if (!origin) {
    return <a href={href} className={className}>{children}</a>;
  }
  return <PlatformOnlyNote provider={provider} page={page} />;
}

/** "Connect <provider> from app.erp.io", linking to the same page there. */
export function PlatformOnlyNote({ provider, page }: { provider: string; page: string }) {
  return (
    <p style={{ fontSize: 13, color: "var(--text-muted)", margin: 0, alignSelf: "center" }}>
      <a href={platformAppUrl(page)} style={{ color: "var(--text)", textDecoration: "underline" }}>
        Connect {provider} from app.erp.io
      </a>
    </p>
  );
}
