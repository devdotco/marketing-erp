-- Enum values only, alone in their own migration.
--
-- Postgres forbids USING a value added by ALTER TYPE inside the same
-- transaction that adds it. Nothing here uses them, but the next migration
-- does, and start.sh tolerates a failed `migrate deploy` ("continuing
-- anyway") — so a migration that fails here would leave the app serving
-- against a schema it thinks it has. Splitting costs one file.

-- AlterEnum
ALTER TYPE "IntegrationProvider" ADD VALUE 'CLOUDFLARE_R2';

-- AlterEnum
ALTER TYPE "SocialPlatform" ADD VALUE 'YOUTUBE';
