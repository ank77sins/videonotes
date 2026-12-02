export interface ResolvedLanguage {
  /** ISO 639-1 code when we recognise the input, otherwise null. */
  code: string | null;
  /** Human-readable name handed to the model and shown in warnings. */
  label: string;
  /** True when we mapped the input to a known code. */
  recognized: boolean;
}

/**
 * Names and aliases → ISO 639-1 code. Covers the common study languages so a
 * user typing "Italian" is translated instead of silently getting English.
 */
export const LANGUAGE_NAME_TO_CODE: Record<string, string> = {
  english: "en",
  hindi: "hi",
  urdu: "ur",
  bengali: "bn",
  marathi: "mr",
  tamil: "ta",
  telugu: "te",
  gujarati: "gu",
  kannada: "kn",
  malayalam: "ml",
  punjabi: "pa",
  nepali: "ne",
  sinhala: "si",
  spanish: "es",
  french: "fr",
  german: "de",
  portuguese: "pt",
  italian: "it",
  dutch: "nl",
  swedish: "sv",
  norwegian: "no",
  danish: "da",
  finnish: "fi",
  polish: "pl",
  czech: "cs",
  slovak: "sk",
  hungarian: "hu",
  romanian: "ro",
  greek: "el",
  turkish: "tr",
  russian: "ru",
  ukrainian: "uk",
  arabic: "ar",
  hebrew: "he",
  persian: "fa",
  farsi: "fa",
  swahili: "sw",
  indonesian: "id",
  malay: "ms",
  filipino: "tl",
  tagalog: "tl",
  vietnamese: "vi",
  thai: "th",
  chinese: "zh",
  mandarin: "zh",
  cantonese: "yue",
  japanese: "ja",
  korean: "ko",
};

/** ISO code → display name, used when only a code was supplied. */
export const CODE_TO_LANGUAGE_LABEL: Record<string, string> = Object.entries(
  LANGUAGE_NAME_TO_CODE,
).reduce<Record<string, string>>((acc, [name, code]) => {
  if (!acc[code]) acc[code] = name.charAt(0).toUpperCase() + name.slice(1);
  return acc;
}, {});

/**
 * Languages our local detector can identify with reasonable confidence.
 * Keep this in sync with `detectLanguageWithConfidence`: it only recognises
 * these scripts/word sets, so anything else would be misread as English and
 * trigger a false mismatch/retry loop.
 */
export const DETECTABLE_LANGUAGES = new Set([
  "en",
  "hi",
  "ar",
  "ru",
  "zh",
  "ja",
  "ko",
  "th",
  "es",
  "fr",
  "de",
  "pt",
]);

const LABEL_OVERRIDES: Record<string, string> = {
  zh: "Chinese",
  yue: "Cantonese",
  tl: "Filipino",
  fa: "Persian",
};

export function resolveTargetLanguage(input: string | undefined | null): ResolvedLanguage {
  const raw = (input ?? "").trim();
  if (!raw) return { code: "en", label: "English", recognized: true };

  const lower = raw.toLowerCase();
  if (LANGUAGE_NAME_TO_CODE[lower]) {
    const code = LANGUAGE_NAME_TO_CODE[lower];
    return { code, label: LABEL_OVERRIDES[code] ?? titleCase(lower), recognized: true };
  }

  const codeMatch = lower.match(/^([a-z]{2,3})(?:-[a-z0-9]{2,})?$/);
  if (codeMatch) {
    const code = codeMatch[1];
    const label = LABEL_OVERRIDES[code] ?? CODE_TO_LANGUAGE_LABEL[code] ?? code.toUpperCase();
    return { code, label, recognized: Boolean(CODE_TO_LANGUAGE_LABEL[code]) };
  }

  // A name we do not map (e.g. "Klingon"): pass it through verbatim so the
  // model still receives a usable instruction instead of falling back to English.
  return { code: null, label: raw, recognized: false };
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
