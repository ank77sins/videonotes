import { NextResponse } from "next/server";
import { normalizeBrief } from "@/lib/study/brief";
import { researchSubject } from "@/lib/study/research";
import type { LlmConfig, StudyBrief } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface Body {
  brief?: Partial<StudyBrief>;
  llm?: LlmConfig;
}

export async function POST(req: Request) {
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request body." }, { status: 400 });
  }

  const brief = normalizeBrief(body.brief);
  if (!brief.subject) {
    return NextResponse.json({ ok: false, error: "Add a subject first." }, { status: 400 });
  }

  const { facts, sources } = await researchSubject(brief, { llm: body.llm });
  return NextResponse.json({ ok: true, facts, sources });
}
