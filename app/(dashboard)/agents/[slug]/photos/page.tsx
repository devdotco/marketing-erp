import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { getServerSession } from "@/lib/session";
import { resolveWorkspaceId, requireWorkspaceAccess } from "@/lib/actions/workspace";
import PhotoLibrary from "./PhotoLibrary";

export const metadata = {
  title: "GBP photo library",
  description: "Real photos the Local SEO / GBP agent posts with and adds to the profile gallery.",
};

export default async function GbpPhotosPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (slug !== "local-seo-gbp") notFound();
  const session = await getServerSession();
  if (!session?.user) redirect("/login");
  const workspaceId = await resolveWorkspaceId();
  if (!workspaceId) redirect("/onboarding");
  await requireWorkspaceAccess(workspaceId);

  return (
    <div style={{ maxWidth: 1100, margin: "0 auto", display: "flex", flexDirection: "column", gap: 20 }}>
      <div>
        <Link href="/agents/local-seo-gbp" style={{ fontSize: 12, color: "var(--text-dim)", textDecoration: "none" }}>
          ← Local SEO / GBP
        </Link>
        <h1 style={{ fontSize: 22, fontWeight: 600, marginTop: 8 }}>Photo library</h1>
        <p style={{ fontSize: 13, color: "var(--text-muted)", marginTop: 6, maxWidth: 720 }}>
          Every post goes out with one of these photos, least-used first, and about once a week one that
          hasn&apos;t been used yet is added to the profile&apos;s photo gallery. Use real photos of the business:
          Google requires profile photos to show the actual place, so this agent never uses AI images. The
          caption tells the agent what&apos;s in the photo, and the post is written around it.
        </p>
      </div>
      <PhotoLibrary />
    </div>
  );
}
