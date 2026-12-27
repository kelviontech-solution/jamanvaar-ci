ALTER TABLE "Device" ADD COLUMN "lastLocalRecoveryAt" TIMESTAMP(3), ADD COLUMN "lastClosingRecoveryAt" TIMESTAMP(3), ADD COLUMN "localRecoveryIssue" BOOLEAN;
