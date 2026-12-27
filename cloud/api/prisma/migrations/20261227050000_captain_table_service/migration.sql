-- Restaurant-wide choice: does the Captain app serve table orders, or does the kitchen/counter?
-- Additive; true keeps the previous behaviour. Rollback: ALTER TABLE "Restaurant" DROP COLUMN "captainServesTables";
ALTER TABLE "Restaurant" ADD COLUMN "captainServesTables" BOOLEAN NOT NULL DEFAULT true;
