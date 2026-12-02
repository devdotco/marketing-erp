import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { decryptCredentials } from "@/lib/crypto";
import { withBase } from "@/lib/base-path";
import { integrationAdmin } from "@/lib/integrations/route-auth";
import { LI_PAGES_PICKER_COOKIE, listAdminPages, type AdminPage } from "@/lib/social/linkedin-pages";

export const dynamic = "force-dynamic";
export const metadata = { title: "Choose a LinkedIn Page — Social" };

type Held = { workspaceId: string; accessToken: string; refreshToken: string | null; expiresAt: string; scope: string };

/** The token the callback left, if it is still this workspace's. */
async function held(): Promise<Held | null> {
  const raw = (await cookies()).get(LI_PAGES_PICKER_COOKIE)?.value;
  if (!raw) return null;
  const h = await decryptCredentials<Held>(raw).catch(() => null);
  const who = await integrationAdmin();
  return h && who.ok && who.workspaceId === h.workspaceId ? h : null;
}

async function connectPage(formData: FormData) {
  "use server";
  const h = await held();
  if (!h) redirect("/social/accounts?error=" + encodeURIComponent("The LinkedIn sign-in expired — connect again"));
  const urn = String(formData.get("urn") ?? "");
  // Re-list rather than trust the form: only a Page this token administers can be saved.
  const page = (await listAdminPages(h.accessToken)).find((p) => p.urn === urn);
  if (!page) redirect("/social/accounts?error=" + encodeURIComponent("That Page is not one you administer"));
  const token = { accessToken: h.accessToken, refreshToken: h.refreshToken, expiresAt: new Date(h.expiresAt), scopes: h.scope };
  await prisma.socialAccount.upsert({
    where: { workspaceId_platform_platformAccountId: { workspaceId: h.workspaceId, platform: "LINKEDIN", platformAccountId: page.urn } },
    create: {
      workspaceId: h.workspaceId,
      platform: "LINKEDIN",
      accountType: "COMPANY",
      platformAccountId: page.urn,
      organizationUrn: page.urn,
      companyName: page.name,
      displayName: page.name,
      username: page.vanityName ?? null,
      ...token,
    },
    update: { companyName: page.name, displayName: page.name, ...token },
  });
  (await cookies()).set(LI_PAGES_PICKER_COOKIE, "", { path: withBase("/social/accounts"), maxAge: 0 });
  redirect("/social/accounts?success=1");
}

export default async function LinkedInPagesPicker() {
  const h = await held();
  if (!h) redirect("/social/accounts?error=" + encodeURIComponent("The LinkedIn sign-in expired — connect again"));
  let pages: AdminPage[] = [];
  let error: string | null = null;
  try {
    pages = await listAdminPages(h.accessToken);
  } catch (err) {
    error = (err as Error).message;
  }
  const workspace = await prisma.workspace.findUnique({ where: { id: h.workspaceId }, select: { name: true } });

  return (
    <div className="scrollable" style={{ maxWidth: 640 }}>
      <div style={{ marginBottom: 6 }}>
        <Link href="/social/accounts" style={{ fontSize: 12, color: "var(--text-muted)", textDecoration: "none" }}>
          ← Connected Accounts
        </Link>
      </div>
      <h1 style={{ fontSize: 22, fontWeight: 700, letterSpacing: "-0.02em", marginBottom: 4 }}>Choose a LinkedIn Page</h1>
      <p style={{ fontSize: 13, color: "var(--text-muted)", marginBottom: 20 }}>
        Posts from the <strong>{workspace?.name}</strong> workspace will go to the Page you pick. Connect each brand&apos;s Page in its own workspace.
      </p>
      {error && <p style={{ fontSize: 13, color: "var(--danger, #dc2626)" }}>{error}</p>}
      {!error && pages.length === 0 && (
        <p style={{ fontSize: 13, color: "var(--text-muted)" }}>This LinkedIn account is not an admin of any Page.</p>
      )}
      <div style={{ display: "grid", gap: 8 }}>
        {pages.map((p) => (
          <form key={p.urn} action={connectPage} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "12px 16px", border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface-1, transparent)" }}>
            <div>
              <div style={{ fontSize: 14, fontWeight: 600 }}>{p.name}</div>
              {p.vanityName && <div style={{ fontSize: 12, color: "var(--text-muted)" }}>linkedin.com/company/{p.vanityName}</div>}
            </div>
            <input type="hidden" name="urn" value={p.urn} />
            <button type="submit" style={{ padding: "6px 14px", borderRadius: 6, border: "1px solid var(--border)", background: "var(--surface-2)", color: "var(--text)", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
              Connect
            </button>
          </form>
        ))}
      </div>
    </div>
  );
}
