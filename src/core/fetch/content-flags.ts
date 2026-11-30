import type { ContentFlag } from "../types";

const MATH_SYMBOLS = /[=+×÷∑∫√π∞≈≠≤≥^_]/g;
const MATH_EXPRESSION = /\b[\p{L}]\s*=\s*[-−]?\d|\d\s*[+\-×÷*/]\s*\d|\\frac|\\sqrt|\\sum/gu;

const CODE_KEYWORDS =
  /\b(function|const|let|var|return|def|class|import|export|from|for|while|if|else|elif|console|print|public|private|static|void|int|string|float|double|async|await|try|catch|throw|new|this|self|struct|enum|lambda|interface|boolean|npm|git|sudo|SELECT|INSERT|UPDATE|DELETE|CREATE)\b/g;
const CODE_PUNCTUATION = /=>|::|\{\s*\}|\w+\([^)]*\)\s*[{;]|\w+;\s*$/gm;

const HINGLISH_MARKERS = new Set([
  "hai", "hain", "nahi", "nahin", "kya", "kyu", "kyun", "aap", "hum", "tum", "karna", "karte",
  "karo", "kiya", "raha", "rahi", "rahe", "bhi", "aur", "matlab", "bhai", "log", "ke", "ki",
  "ka", "mein", "kuch", "sab", "bahut", "accha", "thik", "hoga", "hogi", "wala", "wali", "yeh",
  "woh", "iska", "uska", "hamara", "tumhara", "samajh", "batao", "dekho", "suno", "abhi", "phir",
  "lekin", "agar", "toh", "bas", "yaar", "dost", "bilkul", "zaroor", "chalo", "theek",
]);

function countWords(text: string): number {
  return (text.match(/[\p{L}\p{N}']+/gu) ?? []).length || 1;
}

function countLetters(text: string): number {
  return (text.match(/[\p{L}]/gu) ?? []).length || 1;
}

export function mathDensity(text: string): number {
  const hits = (text.match(MATH_SYMBOLS) ?? []).length + (text.match(MATH_EXPRESSION) ?? []).length;
  return hits / countLetters(text);
}

export function codeDensity(text: string): number {
  const words = countWords(text);
  const keywords = (text.match(CODE_KEYWORDS) ?? []).length;
  const punctuation = (text.match(CODE_PUNCTUATION) ?? []).length;
  return (keywords + punctuation * 2) / words;
}

export function hinglishDensity(text: string): number {
  const words = (text.toLowerCase().match(/[a-z']+/g) ?? []);
  if (!words.length) return 0;
  const hits = words.filter((word) => HINGLISH_MARKERS.has(word)).length;
  return hits / words.length;
}

export function detectContentFlags(text: string, sourceLang = "en"): ContentFlag[] {
  const sample = text.slice(0, 60_000);
  const flags: ContentFlag[] = [];

  if (mathDensity(sample) > 0.05) flags.push("math_heavy");
  if (codeDensity(sample) > 0.03) flags.push("code_heavy");

  const latin = sourceLang === "en" || sourceLang === "unknown" || !sourceLang;
  if (latin && hinglishDensity(sample) > 0.03) flags.push("hinglish");

  return flags;
}
