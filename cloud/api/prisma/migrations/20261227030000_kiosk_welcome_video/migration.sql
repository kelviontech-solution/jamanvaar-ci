-- CreateTable
CREATE TABLE "KioskWelcomeVideo" (
    "id" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "durationSeconds" DOUBLE PRECISION NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "KioskWelcomeVideo_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "KioskWelcomeVideo_restaurantId_deletedAt_idx" ON "KioskWelcomeVideo"("restaurantId", "deletedAt");

-- CreateIndex
CREATE UNIQUE INDEX "KioskWelcomeVideo_restaurantId_hash_key" ON "KioskWelcomeVideo"("restaurantId", "hash");

-- AddForeignKey
ALTER TABLE "KioskWelcomeVideo" ADD CONSTRAINT "KioskWelcomeVideo_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
