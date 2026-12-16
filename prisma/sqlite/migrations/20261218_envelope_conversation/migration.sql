-- Envelope conversation: team notes, signer questions and answers, and the
-- optional signer mobile for SMS reminders. ADD COLUMN and new tables only.

-- AlterTable
ALTER TABLE "Recipient" ADD COLUMN "phone" TEXT;
ALTER TABLE "Recipient" ADD COLUMN "smsRemindedAt" DATETIME;

-- CreateTable
CREATE TABLE "EnvelopeNote" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "envelopeId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "authorId" TEXT,
    "authorName" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "mentions" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "EnvelopeNote_envelopeId_fkey" FOREIGN KEY ("envelopeId") REFERENCES "Envelope" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "EnvelopeMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "envelopeId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "questionId" TEXT,
    "body" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" DATETIME,
    CONSTRAINT "EnvelopeMessage_envelopeId_fkey" FOREIGN KEY ("envelopeId") REFERENCES "Envelope" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "EnvelopeNote_envelopeId_createdAt_idx" ON "EnvelopeNote"("envelopeId", "createdAt");

-- CreateIndex
CREATE INDEX "EnvelopeMessage_envelopeId_createdAt_idx" ON "EnvelopeMessage"("envelopeId", "createdAt");

-- CreateIndex
CREATE INDEX "EnvelopeMessage_recipientId_idx" ON "EnvelopeMessage"("recipientId");
