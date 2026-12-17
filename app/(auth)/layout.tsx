import { headers } from "next/headers";
import { customOrigin } from "@/lib/custom-domain";
import { CustomOriginProvider } from "@/components/custom-domain/CustomOrigin";

/**
 * The sign-in pages, told whether they are on an agency's custom domain
 * (lib/custom-domain.ts) so the client-rendered ones (forgot/reset password)
 * can name the product neutrally there. Renders nothing of its own: on our
 * hosts the pages are unchanged.
 */
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  return <CustomOriginProvider origin={customOrigin(await headers())}>{children}</CustomOriginProvider>;
}
