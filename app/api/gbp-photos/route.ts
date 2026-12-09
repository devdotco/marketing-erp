import { NextRequest, NextResponse } from "next/server";
import sharp, { type OutputInfo } from "sharp";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { requireWorkspaceAccess, resolveWorkspaceId } from "@/lib/actions/workspace";
import { GBP_PHOTO_CATEGORIES, gbpPhotoUrl, newPhotoToken } from "@/lib/agent-handlers/gbp-publish";

export const dynamic = "force-dynamic";

const MAX_UPLOAD = 25 * 1024 * 1024;

/** The active workspace's GBP photo library. */
export async function GET() {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspaceId = await resolveWorkspaceId();
  if (!workspaceId) return NextResponse.json({ error: "No workspace" }, { status: 400 });
  await requireWorkspaceAccess(workspaceId);
  const photos = await prisma.gbpPhoto.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true, caption: true, category: true, publicToken: true, width: true, height: true,
      postCount: true, lastPostedAt: true, galleryUploadedAt: true, archived: true, createdAt: true,
    },
  });
  return NextResponse.json(photos.map(({ publicToken, ...p }) => ({ ...p, url: gbpPhotoUrl(publicToken) })));
}

/**
 * Upload one photo (multipart: file, caption, category). Normalised to a JPEG
 * no larger than 2048px on the long side: Google wants JPG/PNG between 10 KB
 * and 5 MB, at least 250×250, and EXIF (GPS, device) is stripped on the way.
 */
export async function POST(req: NextRequest) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspaceId = await resolveWorkspaceId();
  if (!workspaceId) return NextResponse.json({ error: "No workspace" }, { status: 400 });
  await requireWorkspaceAccess(workspaceId, "OPERATOR");

  const form = await req.formData();
  const file = form.get("file");
  const caption = String(form.get("caption") ?? "").trim();
  const categoryIn = String(form.get("category") ?? "ADDITIONAL").toUpperCase();
  const category = (GBP_PHOTO_CATEGORIES as readonly string[]).includes(categoryIn) ? categoryIn : "ADDITIONAL";

  if (!(file instanceof File)) return NextResponse.json({ error: "Choose a photo to upload." }, { status: 400 });
  if (file.size > MAX_UPLOAD) return NextResponse.json({ error: "Photos must be under 25 MB." }, { status: 400 });
  if (caption.length < 5) {
    return NextResponse.json({ error: "Add a caption saying what the photo shows — the post is written around it." }, { status: 400 });
  }

  let out: { data: Buffer; info: OutputInfo };
  try {
    out = await sharp(Buffer.from(await file.arrayBuffer()))
      .rotate()
      .resize({ width: 2048, height: 2048, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 86, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
  } catch {
    return NextResponse.json({ error: "That file isn't an image we can read. Use JPG, PNG, WebP or HEIC." }, { status: 400 });
  }
  if (out.info.width < 250 || out.info.height < 250) {
    return NextResponse.json({ error: "Google needs photos at least 250×250 pixels." }, { status: 400 });
  }

  const photo = await prisma.gbpPhoto.create({
    data: {
      workspaceId,
      mimeType: "image/jpeg",
      bytes: out.data,
      width: out.info.width,
      height: out.info.height,
      caption: caption.slice(0, 500),
      category,
      publicToken: newPhotoToken(),
    },
    select: { id: true },
  });
  return NextResponse.json(photo, { status: 201 });
}
