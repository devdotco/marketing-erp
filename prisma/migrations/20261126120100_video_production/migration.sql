-- DropIndex
DROP INDEX "PublishTarget_videoProjectId_platform_key";

-- DropIndex
DROP INDEX "VideoAsset_videoProjectId_kind_key";

-- AlterTable
ALTER TABLE "PublishTarget" ADD COLUMN     "blockedReason" TEXT,
ADD COLUMN     "platformUrl" TEXT,
ADD COLUMN     "videoShortId" TEXT;

-- AlterTable: status moves from SocialPostStatus to PublishStatus, converted in
-- place rather than dropped, so any row that exists keeps its state.
ALTER TABLE "PublishTarget" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "PublishTarget" ALTER COLUMN "status" TYPE "PublishStatus" USING (
  CASE "status"::text
    WHEN 'PUBLISHED' THEN 'PUBLISHED'
    WHEN 'FAILED' THEN 'FAILED'
    ELSE 'PENDING'
  END
)::"PublishStatus";
ALTER TABLE "PublishTarget" ALTER COLUMN "status" SET DEFAULT 'PENDING';

-- AlterTable
ALTER TABLE "VideoAsset" ADD COLUMN     "height" INTEGER,
ADD COLUMN     "videoShortId" TEXT,
ADD COLUMN     "width" INTEGER;

-- AlterTable
ALTER TABLE "VideoProject" ADD COLUMN     "actualCostUsd" DECIMAL(10,4) NOT NULL DEFAULT 0,
ADD COLUMN     "avatarSeconds" DECIMAL(6,2),
ADD COLUMN     "blockedReason" TEXT,
ADD COLUMN     "currentStage" "VideoStage",
ADD COLUMN     "estimatedCostUsd" DECIMAL(10,4),
ADD COLUMN     "finalApprovedAt" TIMESTAMP(3),
ADD COLUMN     "finalApprovedBy" TEXT,
ADD COLUMN     "lastError" JSONB,
ADD COLUMN     "scheduledFor" TIMESTAMP(3),
ADD COLUMN     "scriptApprovedAt" TIMESTAMP(3),
ADD COLUMN     "scriptApprovedBy" TEXT,
ADD COLUMN     "sourceHash" TEXT,
ALTER COLUMN "status" SET DEFAULT 'DISCOVERED',
ALTER COLUMN "format" SET DEFAULT 'AVATAR_HYBRID';

-- CreateTable
CREATE TABLE "VideoSegment" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "videoProjectId" TEXT NOT NULL,
    "segmentId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "textHash" TEXT NOT NULL,
    "audioKey" TEXT,
    "durationMs" INTEGER,
    "characters" INTEGER,
    "alignment" JSONB,
    "providerRequestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VideoSegment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoStageRun" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "videoProjectId" TEXT NOT NULL,
    "stage" "VideoStage" NOT NULL,
    "attempt" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "cacheKey" TEXT NOT NULL,
    "outputKeys" TEXT[],
    "error" JSONB,
    "wallMs" INTEGER,
    "peakRssMb" INTEGER,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "VideoStageRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoShort" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "videoProjectId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "segmentIds" TEXT[],
    "hook" TEXT NOT NULL,
    "durationSec" INTEGER,
    "objectKey" TEXT,
    "qa" JSONB,
    "copy" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VideoShort_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MediaAsset" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerId" TEXT,
    "sourceUrl" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "durationMs" INTEGER,
    "license" TEXT NOT NULL,
    "licenseUrl" TEXT,
    "attribution" TEXT,
    "useCount" INTEGER NOT NULL DEFAULT 0,
    "downloadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoCostEntry" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "videoProjectId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "units" DECIMAL(14,4) NOT NULL,
    "unit" TEXT NOT NULL,
    "amountUsd" DECIMAL(10,4) NOT NULL,
    "kind" TEXT NOT NULL,
    "providerRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VideoCostEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoBrandProfile" (
    "workspaceId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "sourceHosts" TEXT[],
    "sourcePathPrefixes" TEXT[] DEFAULT ARRAY['/blog/', '/graphics/']::TEXT[],
    "sitemapUrls" TEXT[],
    "elevenVoiceId" TEXT,
    "elevenModelId" TEXT,
    "voiceSettings" JSONB,
    "heygenAvatarGroupId" TEXT,
    "heygenAvatarId" TEXT,
    "heygenEngine" TEXT,
    "heygenFallbackEngine" TEXT,
    "likenessOf" TEXT,
    "likenessConfirmedBy" TEXT,
    "likenessConfirmedAt" TIMESTAMP(3),
    "theme" JSONB NOT NULL DEFAULT '{}',
    "ctaText" TEXT,
    "ctaUrl" TEXT,
    "targetDurationSec" INTEGER NOT NULL DEFAULT 480,
    "maxAvatarSeconds" INTEGER NOT NULL DEFAULT 30,
    "shortsPerVideo" INTEGER NOT NULL DEFAULT 2,
    "perVideoCapUsd" DECIMAL(10,2) NOT NULL DEFAULT 20,
    "monthlyCapUsd" DECIMAL(10,2) NOT NULL DEFAULT 400,
    "autoApproveScript" BOOLEAN NOT NULL DEFAULT false,
    "autoApproveFinal" BOOLEAN NOT NULL DEFAULT false,
    "platformsEnabled" "SocialPlatform"[],
    "youtubeChannelId" TEXT,
    "youtubePlaylistId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VideoBrandProfile_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "ApiToken" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "scopes" TEXT[],
    "createdBy" TEXT NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VideoSegment_workspaceId_textHash_idx" ON "VideoSegment"("workspaceId", "textHash");

-- CreateIndex
CREATE UNIQUE INDEX "VideoSegment_videoProjectId_segmentId_key" ON "VideoSegment"("videoProjectId", "segmentId");

-- CreateIndex
CREATE INDEX "VideoStageRun_workspaceId_cacheKey_idx" ON "VideoStageRun"("workspaceId", "cacheKey");

-- CreateIndex
CREATE UNIQUE INDEX "VideoStageRun_videoProjectId_stage_attempt_key" ON "VideoStageRun"("videoProjectId", "stage", "attempt");

-- CreateIndex
CREATE INDEX "VideoShort_workspaceId_idx" ON "VideoShort"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "VideoShort_videoProjectId_ordinal_key" ON "VideoShort"("videoProjectId", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "MediaAsset_workspaceId_provider_providerId_key" ON "MediaAsset"("workspaceId", "provider", "providerId");

-- CreateIndex
CREATE INDEX "VideoCostEntry_workspaceId_createdAt_idx" ON "VideoCostEntry"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "VideoCostEntry_videoProjectId_kind_idx" ON "VideoCostEntry"("videoProjectId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "ApiToken_hash_key" ON "ApiToken"("hash");

-- CreateIndex
CREATE INDEX "ApiToken_workspaceId_idx" ON "ApiToken"("workspaceId");

-- CreateIndex
CREATE INDEX "PublishTarget_videoProjectId_platform_idx" ON "PublishTarget"("videoProjectId", "platform");

-- CreateIndex
CREATE INDEX "VideoAsset_videoProjectId_kind_idx" ON "VideoAsset"("videoProjectId", "kind");

-- AddForeignKey
ALTER TABLE "VideoSegment" ADD CONSTRAINT "VideoSegment_videoProjectId_fkey" FOREIGN KEY ("videoProjectId") REFERENCES "VideoProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoStageRun" ADD CONSTRAINT "VideoStageRun_videoProjectId_fkey" FOREIGN KEY ("videoProjectId") REFERENCES "VideoProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoShort" ADD CONSTRAINT "VideoShort_videoProjectId_fkey" FOREIGN KEY ("videoProjectId") REFERENCES "VideoProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MediaAsset" ADD CONSTRAINT "MediaAsset_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoCostEntry" ADD CONSTRAINT "VideoCostEntry_videoProjectId_fkey" FOREIGN KEY ("videoProjectId") REFERENCES "VideoProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoBrandProfile" ADD CONSTRAINT "VideoBrandProfile_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiToken" ADD CONSTRAINT "ApiToken_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublishTarget" ADD CONSTRAINT "PublishTarget_videoShortId_fkey" FOREIGN KEY ("videoShortId") REFERENCES "VideoShort"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One target per platform for the master, and one per platform per short.
-- Partial, because Postgres treats NULLs as distinct: a plain unique on
-- (videoProjectId, videoShortId, platform) would let the master be targeted twice.
CREATE UNIQUE INDEX "PublishTarget_master_platform_key" ON "PublishTarget"("videoProjectId", "platform") WHERE "videoShortId" IS NULL;
CREATE UNIQUE INDEX "PublishTarget_short_platform_key" ON "PublishTarget"("videoShortId", "platform") WHERE "videoShortId" IS NOT NULL;
