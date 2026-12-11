-- Data lifecycle and completion delivery: signing deadlines, file deletion and
-- anonymisation dates per envelope (src/lib/lifecycle.ts), the separate signature
-- certificate, workspace retention choices, envelope legal holds and email
-- attachments read at send time. Generated with `prisma migrate diff`.

-- AlterTable
ALTER TABLE "MailOutbox" ADD COLUMN     "attachments" TEXT,
ADD COLUMN     "bodyClearedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Envelope" ADD COLUMN     "anonymiseAt" TIMESTAMP(3),
ADD COLUMN     "anonymisedAt" TIMESTAMP(3),
ADD COLUMN     "certificateKey" TEXT,
ADD COLUMN     "certificateSha256" TEXT,
ADD COLUMN     "deadlineReminders" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "endedAt" TIMESTAMP(3),
ADD COLUMN     "filesDeleteAt" TIMESTAMP(3),
ADD COLUMN     "filesDeletedAt" TIMESTAMP(3),
ADD COLUMN     "filesWarnedAt" TIMESTAMP(3),
ADD COLUMN     "signingDeadline" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "fileDeletedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "EsignPreferences" ADD COLUMN     "attachFilesToEmail" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "deadlineDays" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "draftDays" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "endedEvidenceYears" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "endedFilesDays" INTEGER NOT NULL DEFAULT 7,
ADD COLUMN     "evidenceYears" INTEGER NOT NULL DEFAULT 10,
ADD COLUMN     "signedFilesDays" INTEGER NOT NULL DEFAULT 7;

-- AlterTable
ALTER TABLE "LegalHold" ADD COLUMN     "envelopeId" TEXT;

-- CreateIndex
CREATE INDEX "Envelope_status_signingDeadline_idx" ON "Envelope"("status", "signingDeadline");

-- CreateIndex
CREATE INDEX "Envelope_filesDeleteAt_idx" ON "Envelope"("filesDeleteAt");

-- CreateIndex
CREATE INDEX "Envelope_anonymiseAt_idx" ON "Envelope"("anonymiseAt");


-- Envelopes sealed before the split carry the certificate as the last page of
-- their signed PDF: mark them, so nothing produces a second certificate.
UPDATE "Envelope" SET "certificateKey" = 'EMBEDDED' WHERE "signedPdfKey" IS NOT NULL;
