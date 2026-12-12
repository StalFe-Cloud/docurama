-- Signing order (src/lib/routing.ts): everyone at once, one after another, or
-- custom steps with "everyone" or "any one of" rules; approvers; saved presets;
-- delegation. Written as ADD COLUMN (no table rebuild) so columns of other
-- release lines survive.

-- AlterTable
ALTER TABLE "Envelope" ADD COLUMN "routing" TEXT NOT NULL DEFAULT 'SEQUENTIAL';
ALTER TABLE "Envelope" ADD COLUMN "stepRules" TEXT;

-- AlterTable
ALTER TABLE "Recipient" ADD COLUMN "step" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "Recipient" ADD COLUMN "invitedAt" DATETIME;

-- AlterTable
ALTER TABLE "EsignPreferences" ADD COLUMN "defaultRouting" TEXT NOT NULL DEFAULT 'SEQUENTIAL';
ALTER TABLE "EsignPreferences" ADD COLUMN "allowDelegation" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "RoutingPreset" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "routing" TEXT NOT NULL,
    "definition" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RoutingPreset_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "RoutingPreset_tenantId_idx" ON "RoutingPreset"("tenantId");
CREATE UNIQUE INDEX "RoutingPreset_tenantId_name_key" ON "RoutingPreset"("tenantId", "name");

-- Envelopes sent before signing order existed went one after another by
-- recipient order: each recipient's step is their order, so they keep
-- behaving exactly as before.
UPDATE "Recipient" SET "step" = "order";
