import { NextResponse } from "next/server";
import { isConfigured } from "@/lib/llm";
import { probeModels } from "@/lib/llm/health";
import type { LlmConfig } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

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
      { ok: false, error: "No model is configured, so there is nothing to check." },
      { status: 400 },
    );
  }

  try {
    const result = await probeModels(cfg);
    return NextResponse.json(result, { status: result.ok ? 200 : 200 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not reach the provider.";
    return NextResponse.json({ ok: false, error: message, tested: [], fallbacks: [] }, { status: 502 });
  }
}
