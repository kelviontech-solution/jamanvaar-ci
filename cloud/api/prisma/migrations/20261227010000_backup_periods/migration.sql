ALTER TYPE "BackupCadence" ADD VALUE IF NOT EXISTS 'HOURLY';
ALTER TYPE "BackupCadence" ADD VALUE IF NOT EXISTS 'MONTHLY';
ALTER TABLE "Device" ADD COLUMN "backupRequestedAt" TIMESTAMP(3),
  ADD COLUMN "backupCheckedAt" TIMESTAMP(3), ADD COLUMN "backupPending" INTEGER;
ALTER TABLE "Backup" ADD COLUMN "periodKey" TEXT, ADD COLUMN "sourceKind" TEXT;
CREATE UNIQUE INDEX "Backup_periodKey_key" ON "Backup"("periodKey");
CREATE INDEX "Backup_restaurantId_cadence_createdAt_idx" ON "Backup"("restaurantId","cadence","createdAt");
