-- Referrals and the billing wallet (src/lib/referrals.ts). ADD COLUMN and new
-- tables only: nothing existing is rebuilt.

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN "referralCode" TEXT;
ALTER TABLE "Tenant" ADD COLUMN "referredByTenantId" TEXT;
ALTER TABLE "Tenant" ADD COLUMN "referredAt" DATETIME;

-- CreateTable
CREATE TABLE "WalletEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tenantId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "kind" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "ref" TEXT,
    "stripeTxnId" TEXT,
    "syncedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WalletEntry_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "Tenant_referralCode_key" ON "Tenant"("referralCode");

-- CreateIndex
CREATE UNIQUE INDEX "WalletEntry_ref_key" ON "WalletEntry"("ref");

-- CreateIndex
CREATE INDEX "WalletEntry_tenantId_createdAt_idx" ON "WalletEntry"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "WalletEntry_stripeTxnId_idx" ON "WalletEntry"("stripeTxnId");
