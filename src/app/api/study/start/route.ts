import { NextResponse } from "next/server";
import { complete, isConfigured } from "@/lib/llm";
import {
  detectCategory,
  questionsForCategory,
  questionsLookOffTopic,
  type StudyQuestion,
} from "@/lib/study/question-bank";
import { guessSubjectLocal, tidySubject } from "@/lib/study/subject";
import type { LlmConfig } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  title?: string;
  channel?: string;
  excerpt?: string;
  llm?: LlmConfig;
}

const MAX_QUESTIONS = 4;

const SYSTEM_PROMPT =
  "You prepare a YouTube lecture for tailored study notes in ONE reply. " +
  "First name the lecture's academic subject the way a student would (an Indian constitution lecture is " +
  '\"Indian Polity\", not \"Political Science\"). ' +
  "Then read the transcript to learn what topics it actually covers and ask the STUDENT about their needs — " +
  "never quiz them on the lecture. Do NOT ask comprehension or trivia questions (no \"according to the lecture\", " +
  '\"which chapter\", \"what is the origin of…\"). ' +
  "Ask instead: which of the covered topics they want notes on (use the lecture's real topic names as options), " +
  "which exam or purpose the notes are for, and what depth or focus helps them most. " +
  "Stay inside the lecture's own course and country — never propose a different curriculum. " +
  'Reply with STRICT JSON only: {"subject":string,"questions":[{"question":string,"options":string[],"placeholder"?:string}]}. ' +
  `Give 3-${MAX_QUESTIONS} questions with 2-6 short options each. No prose.`;

function extractJson(raw: string): { subject?: string; questions?: StudyQuestion[] } {
  const cleaned = raw.replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  const candidate = first !== -1 && last !== -1 ? cleaned.slice(first, last + 1) : cleaned;
  try {
    const parsed = JSON.parse(candidate) as { subject?: unknown; questions?: unknown };
    const questions = Array.isArray(parsed.questions)
      ? parsed.questions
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
          .slice(0, MAX_QUESTIONS)
      : [];
    return {
      subject: typeof parsed.subject === "string" ? tidySubject(parsed.subject) : undefined,
      questions,
    };
  } catch {
    return {};
  }
}

export async function POST(req: Request) {
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request body." }, { status: 400 });
  }

  const title = body.title?.trim() ?? "";
  const channel = body.channel?.trim() ?? "";
  const excerpt = body.excerpt?.trim() ?? "";

  const local = guessSubjectLocal(title, channel, excerpt);
  const fallback = (subject: string) => questionsForCategory(detectCategory(subject));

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
              `Lecture title: ${title}`,
              channel ? `Channel: ${channel}` : "",
              excerpt ? `Transcript start: ${excerpt.slice(0, 1200)}` : "",
            ]
              .filter(Boolean)
              .join("\n"),
          },
        ],
        { temperature: 0.2, maxTokens: 600, timeoutMs: 22000 },
      );
      const parsed = extractJson(reply);
      const subject = parsed.subject || local.subject;
      const category = detectCategory(subject);
      const context = { subject, title, channel, excerpt };
      if (parsed.questions?.length && !questionsLookOffTopic(parsed.questions, context)) {
        return NextResponse.json({
          ok: true,
          subject,
          category,
          questions: parsed.questions,
          local: false,
        });
      }
      return NextResponse.json({ ok: true, subject, category, questions: fallback(subject), local: true });
    } catch {
      // fall through to the offline guess
    }
  }

  return NextResponse.json({
    ok: true,
    subject: local.subject,
    category: local.category,
    questions: fallback(local.subject),
    local: true,
  });
}
