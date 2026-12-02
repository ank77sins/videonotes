import { detectCategory } from "./question-bank";

export interface SubjectGuess {
  subject: string;
  category: string;
  /** True when this came from the local keyword heuristic rather than the AI. */
  local: boolean;
}

const KNOWN_SUBJECTS: { pattern: RegExp; subject: string }[] = [
  { pattern: /polity|constitution|civics|राजव्यवस्था|संविधान/i, subject: "Polity" },
  { pattern: /medieval|मध्यकालीन/i, subject: "Medieval History" },
  { pattern: /ancient|प्राचीन/i, subject: "Ancient History" },
  { pattern: /modern history|आधुनिक इतिहास/i, subject: "Modern History" },
  { pattern: /history|इतिहास/i, subject: "History" },
  { pattern: /geography|भूगोल/i, subject: "Geography" },
  { pattern: /econom|अर्थव्यवस्था|अर्थशास्त्र/i, subject: "Economics" },
  { pattern: /physics|भौतिकी/i, subject: "Physics" },
  { pattern: /chemistry|रसायन/i, subject: "Chemistry" },
  { pattern: /biology|जीव विज्ञान/i, subject: "Biology" },
  { pattern: /math|गणित/i, subject: "Mathematics" },
  { pattern: /science|विज्ञान/i, subject: "Science" },
  { pattern: /coding|programming|javascript|python|react|प्रोग्रामिंग/i, subject: "Programming" },
  { pattern: /ssc|upsc|bank|railway|exam/i, subject: "Competitive Exam Prep" },
];

/**
 * A cheap, offline subject guess from the video title/channel. Used as a
 * fallback when the AI guess is unavailable, and as the initial value the
 * user can correct.
 */
export function guessSubjectLocal(
  title: string,
  channel = "",
  excerpt = "",
): SubjectGuess {
  const haystack = `${title} ${channel} ${excerpt.slice(0, 400)}`;
  for (const known of KNOWN_SUBJECTS) {
    if (known.pattern.test(haystack)) {
      return { subject: known.subject, category: detectCategory(known.subject), local: true };
    }
  }
  const cleaned = (title || "")
    .replace(/\b(complete|full|lecture|class|course|video|part|episode)\b/gi, " ")
    .replace(/[|:–—\-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const subject = cleaned.split(" ").slice(0, 6).join(" ") || "General Study";
  return { subject, category: detectCategory(subject), local: true };
}
