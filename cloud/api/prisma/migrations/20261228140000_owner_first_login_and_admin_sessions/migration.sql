-- Additive only. Existing passwords, keys, registrations and transaction data stay intact.
ALTER TABLE "User" ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "firstLoginChallengeHash" TEXT,
  ADD COLUMN "firstLoginChallengeExpiresAt" TIMESTAMP(3);
ALTER TABLE "Restaurant" ADD COLUMN "adminActivatedAt" TIMESTAMP(3),
  ADD COLUMN "adminActivationKeyId" TEXT;
ALTER TABLE "TenantRefreshToken" ADD COLUMN "adminSession" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ActivationKey" ADD COLUMN "neverExpires" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Device" ADD COLUMN "adminSessionRequired" BOOLEAN NOT NULL DEFAULT false;
-- Existing Admin registrations/keys stay intact; their next sign-in uses a revocable
-- management session. A saved device credential alone must no longer open Admin APIs.
UPDATE "Device" SET "adminSessionRequired"=true WHERE type='POS_ADMIN';

-- Previously activated management access remains activated. No device/token is replaced.
UPDATE "Restaurant" r SET "adminActivatedAt" = CURRENT_TIMESTAMP
WHERE EXISTS (SELECT 1 FROM "Device" d WHERE d."restaurantId"=r.id AND d.type='POS_ADMIN' AND d.status='ACTIVE');
UPDATE "Restaurant" r SET "adminActivationKeyId" = (
  SELECT k.id FROM "ActivationKey" k JOIN "Device" d ON d.id=k."redeemedByDeviceId"
  WHERE d."restaurantId"=r.id AND d.type='POS_ADMIN' AND d.status='ACTIVE' AND k.status='REDEEMED'
  ORDER BY k."redeemedAt" DESC NULLS LAST LIMIT 1
) WHERE r."adminActivatedAt" IS NOT NULL;
