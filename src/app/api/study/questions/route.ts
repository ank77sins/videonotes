import { NextResponse } from "next/server";
import { complete, isConfigured } from "@/lib/llm";
import {
  detectCategory,
  questionsForCategory,
  type StudyQuestion,
} from "@/lib/study/question-bank";
import type { LlmConfig } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  subject?: string;
  category?: string;
  llm?: LlmConfig;
}

const MAX_QUESTIONS = 5;

function parseQuestions(raw: string): StudyQuestion[] {
  const cleaned = raw.replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  const first = cleaned.indexOf("[");
  const last = cleaned.lastIndexOf("]");
  const candidate = first !== -1 && last !== -1 ? cleaned.slice(first, last + 1) : cleaned;
  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
      .map((item, index) => {
        const question = typeof item.question === "string" ? item.question.trim() : "";
        const options = Array.isArray(item.options)
          ? item.options.filter((o): o is string => typeof o === "string").map((o) => o.trim()).filter(Boolean)
          : [];
        const placeholder = typeof item.placeholder === "string" ? item.placeholder.trim() : undefined;
        return {
          id: typeof item.id === "string" && item.id ? item.id : `ai-${index}`,
          question,
          options: options.slice(0, 6),
          placeholder,
        };
      })
      .filter((item) => item.question.length > 4)
      .slice(0, MAX_QUESTIONS);
  } catch {
    return [];
  }
}

export async function POST(req: Request) {
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request body." }, { status: 400 });
  }

  const subject = body.subject?.trim() ?? "";
  if (!subject) {
    return NextResponse.json({ ok: false, error: "Add a subject first." }, { status: 400 });
  }
  const category = body.category?.trim() || detectCategory(subject);
  const fallback = questionsForCategory(category);

  const llm = body.llm;
  if (llm && isConfigured(llm)) {
    try {
      const reply = await complete(
        llm,
        [
          {
            role: "system",
            content:
              "You help tailor study notes. Ask up to 5 short, specific questions that pin down what the reader needs for the given subject (scope, period, region, exam, focus). " +
              'Reply with STRICT JSON only: an array like [{"question":string,"options":string[],"placeholder"?:string}]. ' +
              "Each question must have 2-6 short options, or an empty options array for free text. No prose.",
          },
          { role: "user", content: `Subject: ${subject}\nCategory: ${category}` },
        ],
        { temperature: 0.2, maxTokens: 400, timeoutMs: 20000 },
      );
      const questions = parseQuestions(reply);
      if (questions.length) {
        return NextResponse.json({ ok: true, questions, category, local: false });
      }
    } catch {
      // fall through to the static bank
    }
  }

  return NextResponse.json({ ok: true, questions: fallback, category, local: true });
}
