-- Customer invitations (src/lib/customer-invite.ts): a platform admin invites
-- a customer with a plan (free for N months, or complimentary) or without one
-- (they choose, an attached coupon pre-applied). New table only.

-- CreateTable
CREATE TABLE "CustomerInvitation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "company" TEXT,
    "language" TEXT NOT NULL DEFAULT 'en',
    "access" TEXT NOT NULL DEFAULT 'PLAN',
    "planCode" TEXT,
    "seats" INTEGER,
    "freeMonths" INTEGER NOT NULL DEFAULT 0,
    "complimentary" BOOLEAN NOT NULL DEFAULT false,
    "promoCodeId" TEXT,
    "message" TEXT,
    "tokenHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "expiresAt" DATETIME NOT NULL,
    "resendCount" INTEGER NOT NULL DEFAULT 0,
    "lastSentAt" DATETIME,
    "createdById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" DATETIME,
    "tenantId" TEXT
);

-- CreateIndex
CREATE UNIQUE INDEX "CustomerInvitation_tokenHash_key" ON "CustomerInvitation"("tokenHash");
CREATE INDEX "CustomerInvitation_email_idx" ON "CustomerInvitation"("email");
CREATE INDEX "CustomerInvitation_status_createdAt_idx" ON "CustomerInvitation"("status", "createdAt");
