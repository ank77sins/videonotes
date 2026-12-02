import { NextResponse } from "next/server";
import { isConfigured } from "@/lib/llm";
import { benchmarkModels } from "@/lib/llm/benchmark";
import type { LlmConfig } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(req: Request) {
  let cfg: LlmConfig;
  try {
    const body = (await req.json()) as { llm?: LlmConfig };
    cfg = body.llm ?? { provider: "none" };
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request body." }, { status: 400 });
  }

  if (!isConfigured(cfg)) {
    return NextResponse.json(
      { ok: false, error: "Add your provider and API key first, then test the models." },
      { status: 400 },
    );
  }

  try {
    const result = await benchmarkModels(cfg);
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not test the models.";
    return NextResponse.json({ ok: false, error: message, results: [] }, { status: 502 });
  }
}
