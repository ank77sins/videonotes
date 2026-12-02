import type { Block } from "../types";

const COMMON = `a about above after again against all almost along already also although always am among an and another any anyone anything are around as at back be became because become been before began begin behind being below best better between both but by came can cannot could did didn different do does doing done down during each early either else enough even ever every few find first for found from further get gets getting give given go goes going gone good got great had has have having he hear heard her here herself him himself his how however if in into is it its itself just keep kind know known large last later least less let like little long look looking made make makes making many may maybe me mean means might mine more most much must my myself near need needs never new next nice no none nor not nothing now of off often oh ok okay on once one only or other others our out over own part per perhaps place point put quite rather really right said same saw say says see seem seems seen she should show shows side since small so some something still such sure take taken takes tell than that the their them themselves then there these they thing things think this those though through thus time times to together too took toward two under until up upon us use used uses using very want wants was way ways we well went were what when where whether which while who whole why will with within without work would year years yet you your yours yourself`.split(
  /\s+/,
);

const STOPWORDS = new Set(COMMON.filter(Boolean));

/**
 * Words that dominate raw ASR transcripts (greetings, classroom chatter,
 * generic nouns) but are never topic names. Without this, entity clustering
 * produces headings like "Coming", "Everyone" or "Voice".
 */
const NOISE = `coming everyone everybody voice voices please shall class classes three four five horses horse questions question answer answers medieval history ancient modern polity economics mains students student sir brother girl bank video videos yesterday uploaded analysis subject subjects total topic topics important full complete static hot cool loudly quickly quiet quietly sit sitting turned started today tomorrow days day hello hey thank thanks welcome alright yeah hmm lets actually basically simply thing things sort lot lots bit little want wanted needed saying talk talking discuss discussing tell told ask asked asking gave making getting going went gone knew known think thought see saw seen look looked watch watched listen listening read reading write writing starting finish finished begin beginning ended part parts point points next second third number numbers also again still just even much many more most less least very really quite rather almost enough around here there where when what which who whom whose why how this that these those some any all both each every few none other another such same own only also too well now then than because since while during before after above below over under between among through across into onto from with without about against along behind beyond toward towards upon within`.split(
  /\s+/,
);
for (const word of NOISE) STOPWORDS.add(word);

/**
 * Hindi/Hinglish classroom filler. Devanagari has no capitalisation signal, so
 * these function words and greetings must be filtered explicitly or they become
 * chapter titles ("आवाज चलिए", "टॉपर्स बैच").
 */
const HI_NOISE = `है हैं था थे थी को में से का की के और ये यह वो वह क्या कि तो भी नहीं हाँ हां पर अब आज हम आप तुम मैं कर करने करते करता हुआ हुई हो होता होती वाले वाली वाला जो कौन कितना कितने बताओ बताओ बता दूं रहा रही रहे सकते सकता गया गई गए दिया दी लिया ली हमें आपको इसे उसे इसका उसका जैसे वैसे फिर भाई सर मैडम दोस्तों सभी सबको आवाज़ आवाज चलिए हेलो नमस्कार नमस्ते धन्यवाद कृपया ठीक अच्छा बढ़िया गुड गुड मॉर्निंग मॉर्निंग शुभ क्लास क्लासेस बैच टॉपर्स टॉपिक टॉपिक्स स्टार्टिंग स्टार्ट करते हैं आते हैं वाले हैं देखते हैं समझते हैं पढ़ते हैं बोलते हैं सुनते हैं प्रॉपर कंफर्म ऑफर ऑफर्स दिवाली वीडियो चैनल सब्सक्राइब लाइक शेयर कमेंट`.split(
  /\s+/,
);
for (const word of HI_NOISE) {
  if (word) STOPWORDS.add(word.normalize("NFC"));
}

const FILLER_SUFFIX = /(?:ly)$/i;

function normalise(word: string): string {
  return word
    .toLowerCase()
    .replace(/['’]s$/, "")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

interface Token {
  norm: string;
  raw: string;
  capitalized: boolean;
  sentenceStart: boolean;
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let atSentenceStart = true;
  for (const raw of text.split(/\s+/)) {
    const norm = normalise(raw);
    if (!norm) {
      if (/[.!?]$/.test(raw)) atSentenceStart = true;
      continue;
    }
    const first = raw.replace(/^[^\p{L}]/u, "").charAt(0);
    const capitalized = first !== first.toLowerCase() && first === first.toUpperCase();
    tokens.push({ norm, raw, capitalized, sentenceStart: atSentenceStart });
    atSentenceStart = /[.!?]$/.test(raw);
  }
  return tokens;
}

export interface BlockEntities {
  blockIdx: number;
  entities: string[];
}

interface Candidate {
  term: string;
  freq: number;
  blocks: Set<number>;
  length: number;
  capitalised: boolean;
}

const MIN_UNIGRAM = 4;
const MAX_TERM_LENGTH = 3;

function isUsable(word: string, size: number): boolean {
  if (!word) return false;
  const base = word.replace(/['’].*$/, "");
  if (STOPWORDS.has(word) || STOPWORDS.has(base)) return false;
  if (!/[\p{L}\p{N}]/u.test(word)) return false;
  if (/^\d+$/.test(word)) return word.length >= 2;
  if (size === 1 && word.length < MIN_UNIGRAM) return false;
  if (size === 1 && FILLER_SUFFIX.test(word)) return false;
  // Verb forms ("coming", "asked") are chatter, not topic names.
  if (size === 1 && /(?:ing|ed)$/.test(word) && word.length < 9) return false;
  if (word.length < 3) return false;
  return true;
}

export function extractEntities(blocks: Block[], topPerBlock = 6): BlockEntities[] {
  const blockTerms: string[][] = [];
  const candidates = new Map<string, Candidate>();

  blocks.forEach((block, blockIdx) => {
    const tokens = tokenize(block.text);
    const terms: string[] = [];

    for (let i = 0; i < tokens.length; i++) {
      for (let size = 1; size <= MAX_TERM_LENGTH && i + size <= tokens.length; size++) {
        const slice = tokens.slice(i, i + size);
        if (!slice.every((token) => isUsable(token.norm, size))) break;
        if (size > 1 && slice[0].sentenceStart) continue;

        const term = slice.map((token) => token.norm).join(" ");
        terms.push(term);

        const existing = candidates.get(term);
        if (existing) {
          existing.freq++;
          existing.blocks.add(blockIdx);
          if (slice.some((token) => token.capitalized && !token.sentenceStart)) existing.capitalised = true;
        } else {
          candidates.set(term, {
            term,
            freq: 1,
            blocks: new Set([blockIdx]),
            length: size,
            capitalised: slice.some((token) => token.capitalized && !token.sentenceStart),
          });
        }
      }
    }

    blockTerms.push([...new Set(terms)]);
  });

  const blockCount = Math.max(1, blocks.length);
  const maxDocumentFrequency = blockCount >= 20 ? blockCount * 0.45 : blockCount + 1;

  const scored = new Map<string, number>();
  for (const candidate of candidates.values()) {
    if (candidate.freq < 2) continue;
    // A lone common word is not a topic. ASR keeps proper nouns capitalised
    // mid-sentence ("Akbar", "Iltutmish", "Delhi"), so require that signal.
    if (candidate.length === 1 && !candidate.capitalised) continue;
    if (candidate.blocks.size > maxDocumentFrequency) continue;

    const lengthBonus = 1 + (candidate.length - 1) * 0.75;
    const capitalBonus = candidate.capitalised ? 1.5 : 1;
    const specificity = 1 + (1 - candidate.blocks.size / blockCount) * 0.5;
    scored.set(candidate.term, candidate.freq * lengthBonus * capitalBonus * specificity);
  }

  return blockTerms.map((terms, blockIdx) => {
    const ranked = terms
      .filter((term) => scored.has(term))
      .sort((a, b) => (scored.get(b) ?? 0) - (scored.get(a) ?? 0));

    const picked: string[] = [];
    for (const term of ranked) {
      if (picked.length >= topPerBlock) break;
      if (picked.some((existing) => existing.includes(term) || term.includes(existing))) continue;
      picked.push(term);
    }
    return { blockIdx, entities: picked };
  });
}

export function extractYears(text: string): string[] {
  return [...new Set(text.match(/\b(?:1[0-9]{3}|20[0-9]{2})\b/g) ?? [])];
}
