-- AlterTable
ALTER TABLE "RestaurantPayout" ADD COLUMN     "approvedAt" TIMESTAMP(3);
ALTER TABLE "RestaurantPayout" ADD COLUMN     "approvedByPlatformUserId" TEXT;
