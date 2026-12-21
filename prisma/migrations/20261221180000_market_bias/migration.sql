-- 23an: live market and sector bias log, log only. Additive: one new table, nothing dropped or renamed.
-- CreateTable
CREATE TABLE "MarketBias" (
    "id" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "maScore" DOUBLE PRECISION,
    "htfMaScore" DOUBLE PRECISION,
    "opensScore" DOUBLE PRECISION,
    "score" DOUBLE PRECISION,
    "bias" TEXT,
    "htfFallback" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketBias_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MarketBias_symbol_date_idx" ON "MarketBias"("symbol", "date");

-- CreateIndex
CREATE UNIQUE INDEX "MarketBias_date_symbol_key" ON "MarketBias"("date", "symbol");
