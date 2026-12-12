-- Customer invitations (src/lib/customer-invite.ts): a platform admin invites
-- a customer with a plan (free for N months, or complimentary) or without one.

-- CreateTable
CREATE TABLE "CustomerInvitation" (
    "id" TEXT NOT NULL,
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
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "resendCount" INTEGER NOT NULL DEFAULT 0,
    "lastSentAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedAt" TIMESTAMP(3),
    "tenantId" TEXT,

    CONSTRAINT "CustomerInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CustomerInvitation_tokenHash_key" ON "CustomerInvitation"("tokenHash");

-- CreateIndex
CREATE INDEX "CustomerInvitation_email_idx" ON "CustomerInvitation"("email");

-- CreateIndex
CREATE INDEX "CustomerInvitation_status_createdAt_idx" ON "CustomerInvitation"("status", "createdAt");
