-- AlterTable
ALTER TABLE "PlatformNotification" ADD COLUMN     "resolvedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PlatformNotificationRead" ADD COLUMN     "snoozedUntil" TIMESTAMP(3);
