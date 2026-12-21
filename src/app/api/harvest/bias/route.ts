import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { checkHarvestKey } from "@/lib/harvest-auth";
import { handleApiError } from "@/lib/api-error";
import { writeBiasRows } from "@/lib/harvester/universe/bias-store";

/** Live market and sector bias rows (23an, log only): SPY and the sector SPDRs at the latest completed session. */
const score = z.number().finite().min(-1.0001).max(1.0001).nullable();
const schema = z.object({
  rows: z
    .array(
      z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        symbol: z.string().min(1).max(20),
        maScore: score,
        htfMaScore: score,
        opensScore: score,
        score,
        bias: z.enum(["UP", "CHOP", "DOWN"]).nullable(),
        htfFallback: z.boolean(),
      }),
    )
    .min(1)
    .max(30),
});

export async function POST(req: NextRequest) {
  try {
    const denied = checkHarvestKey(req, "harvest/bias");
    if (denied) return denied;
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return NextResponse.json({ error: "Invalid bias payload", issues: parsed.error.issues.slice(0, 5) }, { status: 400 });
    const stored = await writeBiasRows(parsed.data.rows);
    return NextResponse.json({ stored });
  } catch (err) {
    return handleApiError(err, "harvest/bias POST");
  }
}
