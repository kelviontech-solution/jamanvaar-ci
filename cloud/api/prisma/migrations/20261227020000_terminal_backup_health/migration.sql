ALTER TABLE "Device"
  ADD COLUMN "backupPendingSince" TIMESTAMP(3),
  ADD COLUMN "backupIssue" TEXT;
