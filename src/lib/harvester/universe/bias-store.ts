/** 23an MarketBias writes (web side). One upsert per (date, symbol): a re-run of the same session changes nothing but the values it recomputes. */
import { prisma } from "@/lib/prisma";
import type { LiveBiasRow } from "./bias";

export interface BiasWriter {
  upsert(args: {
    where: { date_symbol: { date: string; symbol: string } };
    create: Omit<LiveBiasRow, never>;
    update: Omit<LiveBiasRow, "date" | "symbol">;
  }): Promise<unknown>;
}

/** Null stays null, never 0. Returns the number of rows written; a failing row is logged and skipped. */
export async function writeBiasRows(rows: readonly LiveBiasRow[], db: BiasWriter = prisma.marketBias as unknown as BiasWriter): Promise<number> {
  let stored = 0;
  for (const r of rows) {
    const { date, symbol, ...vals } = r;
    try {
      await db.upsert({ where: { date_symbol: { date, symbol } }, create: { date, symbol, ...vals }, update: vals });
      stored += 1;
    } catch (err) {
      console.warn(`[bias] ${symbol} ${date} not stored: ${err instanceof Error ? err.message : err}`);
    }
  }
  return stored;
}
