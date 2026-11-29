const SCRIPTS: { lang: string; re: RegExp }[] = [
  { lang: "hi", re: /[\u0900-\u097F]/g },
  { lang: "ar", re: /[\u0600-\u06FF]/g },
  { lang: "ru", re: /[\u0400-\u04FF]/g },
  { lang: "zh", re: /[\u4E00-\u9FFF]/g },
  { lang: "ja", re: /[\u3040-\u30FF]/g },
  { lang: "ko", re: /[\uAC00-\uD7AF]/g },
  { lang: "th", re: /[\u0E00-\u0E7F]/g },
];

const LATIN_HINTS: { lang: string; words: Set<string> }[] = [
  {
    lang: "es",
    words: new Set(["que", "de", "la", "el", "los", "las", "para", "con", "una", "pero", "como", "por"]),
  },
  {
    lang: "fr",
    words: new Set(["que", "les", "des", "est", "une", "pour", "avec", "dans", "nous", "vous", "mais"]),
  },
  {
    lang: "de",
    words: new Set(["und", "der", "die", "das", "ist", "nicht", "mit", "ein", "eine", "wir", "aber"]),
  },
  {
    lang: "pt",
    words: new Set(["que", "não", "uma", "para", "com", "isso", "você", "mais", "como", "por"]),
  },
];

export function detectLanguage(text: string): string {
  const sample = text.slice(0, 6000);
  if (!sample.trim()) return "en";

  const letters = (sample.match(/[\p{L}]/gu) ?? []).length || 1;

  for (const { lang, re } of SCRIPTS) {
    const hits = (sample.match(re) ?? []).length;
    if (hits / letters > 0.15) return lang;
  }

  const words = sample.toLowerCase().match(/[a-zà-ÿ']+/g) ?? [];
  if (words.length >= 20) {
    let best = { lang: "en", score: 0 };
    for (const { lang, words: hints } of LATIN_HINTS) {
      const score = words.filter((w) => hints.has(w)).length / words.length;
      if (score > best.score) best = { lang, score };
    }
    if (best.score > 0.12) return best.lang;
  }

  return "en";
}

export function normalizeLang(code: string): string {
  const base = (code || "en").toLowerCase().split("-")[0];
  return base || "en";
}
