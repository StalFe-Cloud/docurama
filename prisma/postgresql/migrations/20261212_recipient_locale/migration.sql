-- The language a recipient switched to (src/lib/locale.ts). Its own migration
-- because docurama.eu's 2026-10-12 build already has this column: the cloud
-- bridge (prisma/bridges/cloud-20261012.ts) records it as applied there.

-- AlterTable
ALTER TABLE "Recipient" ADD COLUMN     "locale" TEXT;
