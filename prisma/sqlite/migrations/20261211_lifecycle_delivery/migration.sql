-- Data lifecycle and completion delivery: signing deadlines, file deletion and
-- anonymisation dates per envelope (src/lib/lifecycle.ts), the separate signature
-- certificate, workspace retention choices, envelope legal holds and email
-- attachments read at send time.
--
-- Written as ADD COLUMN statements, not the table rebuild `prisma migrate diff`
-- proposes for SQLite: a rebuild copies only the columns this schema knows, and
-- databases from other release lines carry more (the cloud line's
-- Envelope.contractSnapshot), which a rebuild would drop.

-- AlterTable
ALTER TABLE "MailOutbox" ADD COLUMN "attachments" TEXT;
ALTER TABLE "MailOutbox" ADD COLUMN "bodyClearedAt" DATETIME;

-- AlterTable
ALTER TABLE "Envelope" ADD COLUMN "certificateKey" TEXT;
ALTER TABLE "Envelope" ADD COLUMN "certificateSha256" TEXT;
ALTER TABLE "Envelope" ADD COLUMN "signingDeadline" DATETIME;
ALTER TABLE "Envelope" ADD COLUMN "deadlineReminders" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Envelope" ADD COLUMN "endedAt" DATETIME;
ALTER TABLE "Envelope" ADD COLUMN "filesDeleteAt" DATETIME;
ALTER TABLE "Envelope" ADD COLUMN "filesWarnedAt" DATETIME;
ALTER TABLE "Envelope" ADD COLUMN "filesDeletedAt" DATETIME;
ALTER TABLE "Envelope" ADD COLUMN "anonymiseAt" DATETIME;
ALTER TABLE "Envelope" ADD COLUMN "anonymisedAt" DATETIME;

-- AlterTable
ALTER TABLE "Document" ADD COLUMN "fileDeletedAt" DATETIME;

-- AlterTable
ALTER TABLE "EsignPreferences" ADD COLUMN "draftDays" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "EsignPreferences" ADD COLUMN "deadlineDays" INTEGER NOT NULL DEFAULT 30;
ALTER TABLE "EsignPreferences" ADD COLUMN "endedFilesDays" INTEGER NOT NULL DEFAULT 7;
ALTER TABLE "EsignPreferences" ADD COLUMN "signedFilesDays" INTEGER NOT NULL DEFAULT 7;
ALTER TABLE "EsignPreferences" ADD COLUMN "evidenceYears" INTEGER NOT NULL DEFAULT 10;
ALTER TABLE "EsignPreferences" ADD COLUMN "endedEvidenceYears" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "EsignPreferences" ADD COLUMN "attachFilesToEmail" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "LegalHold" ADD COLUMN "envelopeId" TEXT;

-- CreateIndex
CREATE INDEX "Envelope_status_signingDeadline_idx" ON "Envelope"("status", "signingDeadline");
CREATE INDEX "Envelope_filesDeleteAt_idx" ON "Envelope"("filesDeleteAt");
CREATE INDEX "Envelope_anonymiseAt_idx" ON "Envelope"("anonymiseAt");

-- Envelopes sealed before the split carry the certificate as the last page of
-- their signed PDF: mark them, so nothing produces a second certificate.
UPDATE "Envelope" SET "certificateKey" = 'EMBEDDED' WHERE "signedPdfKey" IS NOT NULL;
