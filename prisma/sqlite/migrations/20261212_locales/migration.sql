-- French everywhere (src/lib/locale.ts): the language of a person, of a
-- workspace's documents, of each envelope and of a recipient who switched.
-- ADD COLUMN only, so columns of other release lines survive.

-- AlterTable
ALTER TABLE "User" ADD COLUMN "locale" TEXT NOT NULL DEFAULT 'en';

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN "locale" TEXT NOT NULL DEFAULT 'en';

-- AlterTable
ALTER TABLE "Envelope" ADD COLUMN "locale" TEXT NOT NULL DEFAULT 'en';

-- AlterTable
ALTER TABLE "Recipient" ADD COLUMN "locale" TEXT;
