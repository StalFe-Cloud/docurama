-- Signing order (src/lib/routing.ts): everyone at once, one after another, or
-- custom steps with "everyone" or "any one of" rules; approvers; saved presets;
-- delegation.

-- AlterTable
ALTER TABLE "Envelope" ADD COLUMN     "routing" TEXT NOT NULL DEFAULT 'SEQUENTIAL',
ADD COLUMN     "stepRules" TEXT;

-- AlterTable
ALTER TABLE "Recipient" ADD COLUMN     "invitedAt" TIMESTAMP(3),
ADD COLUMN     "step" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "EsignPreferences" ADD COLUMN     "allowDelegation" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "defaultRouting" TEXT NOT NULL DEFAULT 'SEQUENTIAL';

-- CreateTable
CREATE TABLE "RoutingPreset" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "routing" TEXT NOT NULL,
    "definition" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RoutingPreset_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RoutingPreset_tenantId_idx" ON "RoutingPreset"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "RoutingPreset_tenantId_name_key" ON "RoutingPreset"("tenantId", "name");

-- AddForeignKey
ALTER TABLE "RoutingPreset" ADD CONSTRAINT "RoutingPreset_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Envelopes sent before signing order existed went one after another by
-- recipient order: each recipient's step is their order.
UPDATE "Recipient" SET "step" = "order";
