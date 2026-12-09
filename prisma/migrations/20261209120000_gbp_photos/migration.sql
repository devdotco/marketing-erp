-- Local SEO / GBP photo library (lib/agent-handlers/gbp-publish.ts).
CREATE TABLE "GbpPhoto" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "caption" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'ADDITIONAL',
    "publicToken" TEXT NOT NULL,
    "postCount" INTEGER NOT NULL DEFAULT 0,
    "lastPostedAt" TIMESTAMP(3),
    "galleryUploadedAt" TIMESTAMP(3),
    "galleryMediaName" TEXT,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GbpPhoto_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "GbpPhoto_publicToken_key" ON "GbpPhoto"("publicToken");
CREATE INDEX "GbpPhoto_workspaceId_archived_idx" ON "GbpPhoto"("workspaceId", "archived");
ALTER TABLE "GbpPhoto" ADD CONSTRAINT "GbpPhoto_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
