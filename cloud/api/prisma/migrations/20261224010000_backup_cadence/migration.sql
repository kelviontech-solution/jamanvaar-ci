-- Which automatic cadence produced a Backup row (null for MANUAL): DAILY is the existing
-- "no completed backup in the last 24h" sweep; WEEKLY is a new, independent sweep with a
-- longer retention.
CREATE TYPE "BackupCadence" AS ENUM ('DAILY', 'WEEKLY');

ALTER TABLE "Backup" ADD COLUMN "cadence" "BackupCadence";
