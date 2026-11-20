-- CreateEnum
CREATE TYPE "VideoStatus" AS ENUM ('QUALIFIED', 'PLANNED', 'RENDERING', 'RENDERED', 'PUBLISHED', 'SKIPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "VideoFormat" AS ENUM ('WALKTHROUGH', 'FACELESS', 'AVATAR_HYBRID');

-- CreateEnum
CREATE TYPE "VideoAssetKind" AS ENUM ('MASTER', 'THUMBNAIL', 'CAPTIONS');

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "allowPlatformRender" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "VideoProject" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "sourceTitle" TEXT NOT NULL,
    "status" "VideoStatus" NOT NULL DEFAULT 'QUALIFIED',
    "format" "VideoFormat" NOT NULL DEFAULT 'WALKTHROUGH',
    "grade" TEXT,
    "skipReason" TEXT,
    "plan" JSONB,
    "routeId" TEXT,
    "routeVersion" INTEGER,
    "durationSec" INTEGER,
    "runId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VideoProject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoAsset" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "videoProjectId" TEXT NOT NULL,
    "kind" "VideoAssetKind" NOT NULL,
    "objectKey" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "durationSec" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VideoAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalkthroughRoute" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "routeKey" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "module" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "entryPath" TEXT NOT NULL,
    "steps" JSONB NOT NULL,
    "lastVerifiedAt" TIMESTAMP(3),
    "lastVerifyError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WalkthroughRoute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublishTarget" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "videoProjectId" TEXT NOT NULL,
    "platform" "SocialPlatform" NOT NULL,
    "copy" JSONB NOT NULL,
    "status" "SocialPostStatus" NOT NULL DEFAULT 'DRAFT',
    "platformPostId" TEXT,
    "publishedAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublishTarget_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoMetric" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "videoProjectId" TEXT NOT NULL,
    "platform" "SocialPlatform" NOT NULL,
    "day" DATE NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "watchTimeSec" INTEGER NOT NULL DEFAULT 0,
    "avgViewPct" DECIMAL(5,2),
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clickThruPct" DECIMAL(5,2),
    "linkClicks" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VideoMetric_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VideoProject_workspaceId_status_idx" ON "VideoProject"("workspaceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "VideoProject_workspaceId_sourceUrl_key" ON "VideoProject"("workspaceId", "sourceUrl");

-- CreateIndex
CREATE INDEX "VideoAsset_workspaceId_idx" ON "VideoAsset"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "VideoAsset_videoProjectId_kind_key" ON "VideoAsset"("videoProjectId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "WalkthroughRoute_workspaceId_routeKey_version_key" ON "WalkthroughRoute"("workspaceId", "routeKey", "version");

-- CreateIndex
CREATE INDEX "PublishTarget_workspaceId_status_idx" ON "PublishTarget"("workspaceId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PublishTarget_videoProjectId_platform_key" ON "PublishTarget"("videoProjectId", "platform");

-- CreateIndex
CREATE INDEX "VideoMetric_workspaceId_day_idx" ON "VideoMetric"("workspaceId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "VideoMetric_videoProjectId_platform_day_key" ON "VideoMetric"("videoProjectId", "platform", "day");

-- AddForeignKey
ALTER TABLE "VideoProject" ADD CONSTRAINT "VideoProject_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoAsset" ADD CONSTRAINT "VideoAsset_videoProjectId_fkey" FOREIGN KEY ("videoProjectId") REFERENCES "VideoProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalkthroughRoute" ADD CONSTRAINT "WalkthroughRoute_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PublishTarget" ADD CONSTRAINT "PublishTarget_videoProjectId_fkey" FOREIGN KEY ("videoProjectId") REFERENCES "VideoProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VideoMetric" ADD CONSTRAINT "VideoMetric_videoProjectId_fkey" FOREIGN KEY ("videoProjectId") REFERENCES "VideoProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

