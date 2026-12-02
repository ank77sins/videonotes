import { NextResponse } from "next/server";
import { complete, isConfigured } from "@/lib/llm";
import {
  detectCategory,
  questionsForCategory,
  questionsLookOffTopic,
  type StudyQuestion,
} from "@/lib/study/question-bank";
import type { LlmConfig } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  subject?: string;
  category?: string;
  title?: string;
  channel?: string;
  excerpt?: string;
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

const SYSTEM_PROMPT =
  "You help a student tailor study notes for ONE YouTube lecture. Read the lecture title and transcript to learn " +
  "what topics it actually covers, then ask the STUDENT about their needs — never quiz them on the lecture. " +
  "Do NOT ask comprehension or trivia questions (no \"according to the lecture\", \"which chapter\", \"what is the origin of…\"). " +
  "Ask instead: which of the covered topics they want notes on (list the lecture's real topic names as options), " +
  "which exam or purpose the notes are for, and what depth or focus helps them most. " +
  "Stay inside the lecture's own course and country — never propose a different curriculum. " +
  'Reply with STRICT JSON only: an array like [{"question":string,"options":string[],"placeholder"?:string}]. ' +
  "Ask 3-4 questions. Each question has 2-6 short options, or an empty options array for free text. No prose.";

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
  const title = body.title?.trim() ?? "";
  const channel = body.channel?.trim() ?? "";
  const excerpt = body.excerpt?.trim() ?? "";
  const category = body.category?.trim() || detectCategory(subject);
  const fallback = questionsForCategory(category);
  const context = { subject, title, channel, excerpt };

  const llm = body.llm;
  if (llm && isConfigured(llm)) {
    try {
      const reply = await complete(
        llm,
        [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: [
              `Subject: ${subject}`,
              `Category: ${category}`,
              title ? `Lecture title: ${title}` : "",
              channel ? `Channel: ${channel}` : "",
              excerpt ? `Transcript start: ${excerpt.slice(0, 1200)}` : "",
              `Reference questions for this category (match this level of specificity, but adapt to the lecture):\n${JSON.stringify(fallback)}`,
            ]
              .filter(Boolean)
              .join("\n"),
          },
        ],
        { temperature: 0.2, maxTokens: 450, timeoutMs: 20000 },
      );
      const questions = parseQuestions(reply);
      if (questions.length && !questionsLookOffTopic(questions, context)) {
        return NextResponse.json({ ok: true, questions, category, local: false });
      }
    } catch {
      // fall through to the static bank
    }
  }

  return NextResponse.json({ ok: true, questions: fallback, category, local: true });
}
