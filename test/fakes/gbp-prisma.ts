// In-memory stand-in for the two Prisma models gbp-publish.ts touches.
export interface FakePhoto {
  id: string; workspaceId: string; publicToken: string; caption: string; category: string;
  postCount: number; lastPostedAt: Date | null; galleryUploadedAt: Date | null; galleryMediaName: string | null;
  archived: boolean; createdAt: Date;
}
export const db = { photos: [] as FakePhoto[], integration: { id: "int1" } as unknown };

function match(p: FakePhoto, where: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(where)) {
    const val = (p as unknown as Record<string, unknown>)[k];
    if (v && typeof v === "object" && !(v instanceof Date)) {
      const o = v as { gte?: Date };
      if (o.gte) { if (!(val instanceof Date) || val < o.gte) return false; continue; }
    }
    if (val !== v) return false;
  }
  return true;
}

export const prisma = {
  integration: { findUnique: async () => db.integration },
  gbpPhoto: {
    findFirst: async ({ where, orderBy }: { where: Record<string, unknown>; orderBy?: unknown }) => {
      const rows = db.photos.filter((p) => match(p, where));
      // Mirrors the two orderings gbp-publish.ts uses: gallery = oldest first; post = least used.
      const byCreated = !Array.isArray(orderBy) && orderBy && "createdAt" in (orderBy as object);
      rows.sort((a, b) => (byCreated ? 0 : a.postCount - b.postCount) || +a.createdAt - +b.createdAt);
      return rows[0] ?? null;
    },
    update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const p = db.photos.find((x) => x.id === where.id)!;
      for (const [k, v] of Object.entries(data)) {
        if (v && typeof v === "object" && "increment" in (v as object)) {
          (p as unknown as Record<string, number>)[k] += (v as { increment: number }).increment;
        } else (p as unknown as Record<string, unknown>)[k] = v;
      }
      return p;
    },
  },
};
