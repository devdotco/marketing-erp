-- A target uploaded to its platform as a draft (YouTube private, Facebook Reel
-- draft, TikTok inbox): it exists there, and a person makes it public there.
ALTER TYPE "PublishStatus" ADD VALUE IF NOT EXISTS 'DRAFTED' AFTER 'UPLOADING';

-- Each platform gets its own render of a short (safe zones differ), so the file
-- a target uploads belongs to the target, not the short.
ALTER TABLE "PublishTarget" ADD COLUMN "objectKey" TEXT;

-- TikTok inbox drafts (lib/integrations/tiktok.ts).
ALTER TYPE "IntegrationProvider" ADD VALUE IF NOT EXISTS 'TIKTOK';
