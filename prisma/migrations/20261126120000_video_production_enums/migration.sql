-- Enum values only, alone in their own migration.
--
-- Postgres refuses to USE an enum value inside the transaction that added it,
-- and the next migration sets VideoProject.status DEFAULT 'DISCOVERED'.

-- CreateEnum
CREATE TYPE "VideoStage" AS ENUM ('NARRATION', 'AVATAR', 'ASSETS', 'COMPOSE', 'QA', 'SHORTS', 'THUMBNAIL');

-- CreateEnum
CREATE TYPE "PublishStatus" AS ENUM ('PENDING', 'UPLOADING', 'PUBLISHED', 'READY_TO_POST', 'PUBLISH_BLOCKED', 'FAILED');

-- AlterEnum
ALTER TYPE "IntegrationProvider" ADD VALUE 'ELEVENLABS';
ALTER TYPE "IntegrationProvider" ADD VALUE 'HEYGEN';
ALTER TYPE "IntegrationProvider" ADD VALUE 'PEXELS';

-- AlterEnum
ALTER TYPE "SocialPlatform" ADD VALUE 'INSTAGRAM';
ALTER TYPE "SocialPlatform" ADD VALUE 'FACEBOOK';
ALTER TYPE "SocialPlatform" ADD VALUE 'TIKTOK';

-- AlterEnum
ALTER TYPE "VideoAssetKind" ADD VALUE 'SHORT';
ALTER TYPE "VideoAssetKind" ADD VALUE 'NARRATION';
ALTER TYPE "VideoAssetKind" ADD VALUE 'AVATAR_CLIP';

-- AlterEnum
ALTER TYPE "VideoStatus" ADD VALUE 'DISCOVERED';
ALTER TYPE "VideoStatus" ADD VALUE 'APPROVED';
ALTER TYPE "VideoStatus" ADD VALUE 'BLOCKED';
ALTER TYPE "VideoStatus" ADD VALUE 'QA_FAILED';
ALTER TYPE "VideoStatus" ADD VALUE 'PUBLISHING';
