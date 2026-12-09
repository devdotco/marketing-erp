import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requireWorkspaceAccess } from "@/lib/actions/workspace";
import { GBP_PHOTO_CATEGORIES } from "@/lib/agent-handlers/gbp-publish";

export const dynamic = "force-dynamic";

async function load(id: string) {
  return prisma.gbpPhoto.findUnique({
    where: { id },
    select: { id: true, workspaceId: true, postCount: true, galleryUploadedAt: true },
  });
}

/** Edit caption / category, or archive (stop using) a photo. */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const photo = await load(id);
  if (!photo) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await requireWorkspaceAccess(photo.workspaceId, "OPERATOR");

  const body = (await req.json().catch(() => ({}))) as { caption?: string; category?: string; archived?: boolean };
  const data: { caption?: string; category?: string; archived?: boolean } = {};
  if (typeof body.caption === "string" && body.caption.trim().length >= 5) data.caption = body.caption.trim().slice(0, 500);
  if (typeof body.category === "string" && (GBP_PHOTO_CATEGORIES as readonly string[]).includes(body.category)) data.category = body.category;
  if (typeof body.archived === "boolean") data.archived = body.archived;
  await prisma.gbpPhoto.update({ where: { id }, data });
  return NextResponse.json({ ok: true });
}

/**
 * Delete a photo that has never been used. A photo already on Google (in a
 * post or the gallery) is archived instead, so its public URL keeps working.
 */
export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const photo = await load(id);
  if (!photo) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await requireWorkspaceAccess(photo.workspaceId, "OPERATOR");
  if (photo.postCount > 0 || photo.galleryUploadedAt) {
    await prisma.gbpPhoto.update({ where: { id }, data: { archived: true } });
    return NextResponse.json({ archived: true });
  }
  await prisma.gbpPhoto.delete({ where: { id } });
  return NextResponse.json({ deleted: true });
}
