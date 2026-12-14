-- Organisation or individual (src/lib/settings-handlers.ts save-org): how the
-- workspace presents itself to signers. ADD COLUMN only.

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN "accountType" TEXT NOT NULL DEFAULT 'ORGANIZATION';
