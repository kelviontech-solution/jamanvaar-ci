-- AlterTable
ALTER TABLE "PlatformIncident" ALTER COLUMN "createdById" DROP NOT NULL;
ALTER TABLE "PlatformIncident" ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'MANUAL';
ALTER TABLE "PlatformIncident" ADD COLUMN     "checkKey" TEXT;

-- CreateIndex
CREATE INDEX "PlatformIncident_checkKey_idx" ON "PlatformIncident"("checkKey");
