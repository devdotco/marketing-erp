import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

/**
 * Public, unauthenticated: Google fetches GBP post and gallery photos from here
 * (lib/agent-handlers/gbp-publish.ts). The 64-hex-char token is the only key;
 * it is random per photo and never derived from an id. Archived photos still
 * serve, because posts already on Google keep pointing at them.
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[0-9a-f]{64}$/.test(token)) return new NextResponse("Not found", { status: 404 });
  const photo = await prisma.gbpPhoto.findUnique({
    where: { publicToken: token },
    select: { mimeType: true, bytes: true },
  });
  if (!photo) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(photo.bytes), {
    status: 200,
    headers: {
      "Content-Type": photo.mimeType,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Robots-Tag": "noindex",
    },
  });
}
