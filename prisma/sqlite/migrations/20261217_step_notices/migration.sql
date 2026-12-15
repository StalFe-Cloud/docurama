-- Step notices: the sender's email as each step completes, and copy
-- recipients who may view the document from a given step. Written as ADD
-- COLUMN (no table rebuild) so columns of other release lines survive.

-- AlterTable
ALTER TABLE "Envelope" ADD COLUMN "notifyEachStep" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Recipient" ADD COLUMN "viewFromStep" INTEGER;

-- AlterTable
ALTER TABLE "EsignPreferences" ADD COLUMN "defaultNotifyEachStep" BOOLEAN NOT NULL DEFAULT false;
