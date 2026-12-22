-- CreateEnum
CREATE TYPE "ModuleCategory" AS ENUM ('CORE', 'ADDON', 'DIGITAL');

-- CreateTable
CREATE TABLE "ProductModule" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" "ModuleCategory" NOT NULL DEFAULT 'ADDON',
    "priceMonthly" INTEGER NOT NULL,
    "priceYearly" INTEGER,
    "appCodes" "AppCode"[],
    "isRequired" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "status" "PlanStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProductModule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProductModule_code_key" ON "ProductModule"("code");
