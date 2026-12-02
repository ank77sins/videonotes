export interface StudyQuestion {
  id: string;
  question: string;
  /** Suggested choices; empty means free text. */
  options: string[];
  placeholder?: string;
}

interface CategoryBank {
  /** Keywords that route a subject to this category. */
  keywords: string[];
  questions: StudyQuestion[];
}

const CATEGORY_BANKS: Record<string, CategoryBank> = {
  history: {
    keywords: [
      "history", "historical", "ancient", "medieval", "modern", "dynasty", "empire",
      "mughal", "maurya", "gupta", "colonial", "revolution", "war", "civilization",
      "इतिहास", "प्राचीन", "मध्यकालीन", "आधुनिक", "वंश", "साम्राज्य",
    ],
    questions: [
      {
        id: "history-region",
        question: "Which country or region's history is this?",
        options: ["India", "World", "Europe", "USA", "Other"],
        placeholder: "e.g. India",
      },
      {
        id: "history-era",
        question: "Which period should the notes focus on?",
        options: ["Ancient", "Medieval", "Modern", "All periods"],
      },
      {
        id: "history-focus",
        question: "Any specific focus inside this history?",
        options: ["Dynasties & rulers", "Battles & wars", "Reforms & acts", "Culture & society", "Everything"],
        placeholder: "e.g. Mughal administration",
      },
    ],
  },
  polity: {
    keywords: [
      "polity", "constitution", "constitutional", "civics", "government", "parliament",
      "judiciary", "governance", "amendment", "act", "rajya sabha", "lok sabha",
      "राजव्यवस्था", "संविधान", "राजनीति", "शासन",
    ],
    questions: [
      {
        id: "polity-scope",
        question: "What should the notes cover?",
        options: ["Constitution basics", "Parliament & laws", "Judiciary", "Governance & schemes", "Everything"],
      },
      {
        id: "polity-exam",
        question: "Which exam or level are you preparing for?",
        options: ["UPSC", "SSC", "State PSC", "College", "General interest"],
        placeholder: "e.g. SSC CGL",
      },
      {
        id: "polity-focus",
        question: "Any specific chapters or acts to emphasise?",
        options: ["Fundamental rights", "Amendments", "Federal structure", "Emergency provisions", "No preference"],
      },
    ],
  },
  geography: {
    keywords: [
      "geography", "geographical", "climate", "rivers", "mountains", "monsoon",
      "soil", "maps", "physical", "human geography", "ocean",
      "भूगोल", "जलवायु", "नदियाँ", "पर्वत",
    ],
    questions: [
      {
        id: "geo-region",
        question: "Which region's geography?",
        options: ["India", "World", "Asia", "Europe", "Other"],
      },
      {
        id: "geo-focus",
        question: "Which part should be emphasised?",
        options: ["Physical features", "Climate", "Resources", "Human & economic", "Everything"],
      },
      {
        id: "geo-exam",
        question: "Is this for an exam?",
        options: ["Yes — competitive exam", "Yes — school", "No — general interest"],
        placeholder: "e.g. UPSC",
      },
    ],
  },
  science: {
    keywords: [
      "science", "physics", "chemistry", "biology", "botany", "zoology", "anatomy",
      "cell", "atom", "reaction", "energy", "force", "disease", "organism",
      "environment", "environmental", "ecology", "ecosystem", "climate change", "biodiversity",
      "विज्ञान", "भौतिकी", "रसायन", "जीव विज्ञान",
    ],
    questions: [
      {
        id: "science-branch",
        question: "Which science branch should the notes cover?",
        options: ["Physics", "Chemistry", "Biology", "Environmental science", "Mixed science", "Other"],
      },
      {
        id: "science-focus",
        question: "What should the notes prioritise?",
        options: ["Definitions & laws", "Formulas", "Diagrams & processes", "Examples & applications", "Everything"],
      },
      {
        id: "science-level",
        question: "What level are you studying at?",
        options: ["School", "Competitive exam", "College", "General interest"],
      },
    ],
  },
  maths: {
    keywords: [
      "math", "maths", "mathematics", "algebra", "geometry", "calculus", "trigonometry",
      "arithmetic", "probability", "statistics", "equation",
      "गणित", "बीजगणित", "ज्यामिति",
    ],
    questions: [
      {
        id: "maths-topic",
        question: "Which maths area?",
        options: ["Arithmetic", "Algebra", "Geometry", "Calculus", "Statistics", "Mixed"],
      },
      {
        id: "maths-focus",
        question: "What helps you most?",
        options: ["Formulas", "Solved examples", "Shortcut tricks", "Theory & proofs", "Everything"],
      },
      {
        id: "maths-exam",
        question: "Is this for an exam?",
        options: ["Yes — competitive exam", "Yes — school/college", "No — general interest"],
      },
    ],
  },
  economics: {
    keywords: [
      "economics", "economy", "gdp", "inflation", "budget", "banking", "trade",
      "tax", "market", "finance", "monetary", "fiscal",
      "अर्थशास्त्र", "अर्थव्यवस्था", "बजट", "मुद्रास्फीति",
    ],
    questions: [
      {
        id: "econ-focus",
        question: "Which part of economics?",
        options: ["Indian economy", "Microeconomics", "Macroeconomics", "Banking & finance", "Everything"],
      },
      {
        id: "econ-exam",
        question: "Which exam or level?",
        options: ["UPSC", "SSC", "College", "General interest"],
        placeholder: "e.g. RBI Grade B",
      },
      {
        id: "econ-priority",
        question: "What should the notes emphasise?",
        options: ["Definitions & terms", "Data & indicators", "Policies & schemes", "Current affairs", "Everything"],
      },
    ],
  },
  coding: {
    keywords: [
      "coding", "programming", "javascript", "python", "typescript", "react", "java",
      "algorithm", "data structure", "sql", "backend", "frontend", "software",
      "प्रोग्रामिंग", "कोडिंग",
    ],
    questions: [
      {
        id: "coding-language",
        question: "Which language or stack?",
        options: ["Python", "JavaScript / TypeScript", "Java", "C / C++", "Other"],
        placeholder: "e.g. React + Node",
      },
      {
        id: "coding-focus",
        question: "What do you want from the notes?",
        options: ["Concepts explained", "Code snippets", "Interview prep", "Cheatsheet reference", "Everything"],
      },
      {
        id: "coding-level",
        question: "What level?",
        options: ["Beginner", "Intermediate", "Advanced / interview"],
      },
    ],
  },
  general: {
    keywords: [],
    questions: [
      {
        id: "general-scope",
        question: "What should the notes focus on?",
        options: ["Core concepts", "Key facts & figures", "Examples & applications", "Exam-ready summary", "Everything"],
      },
      {
        id: "general-level",
        question: "What level should the notes target?",
        options: ["High school", "Competitive exam", "University", "General interest"],
      },
      {
        id: "general-extra",
        question: "Anything specific you want included or skipped?",
        options: ["No preference"],
        placeholder: "e.g. skip the history part, focus on definitions",
      },
    ],
  },
};

export const CATEGORIES = Object.keys(CATEGORY_BANKS);

/** Routes a free-text subject to the closest question bank. */
export function detectCategory(subject: string): string {
  const haystack = (subject || "").toLowerCase();
  if (!haystack.trim()) return "general";
  let best = "general";
  let bestScore = 0;
  for (const [category, bank] of Object.entries(CATEGORY_BANKS)) {
    let score = 0;
    for (const keyword of bank.keywords) {
      if (haystack.includes(keyword.toLowerCase())) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = category;
    }
  }
  return best;
}

/** Static fallback questions used when the AI cannot generate any. */
export function questionsForCategory(category: string): StudyQuestion[] {
  const bank = CATEGORY_BANKS[category] ?? CATEGORY_BANKS.general;
  return bank.questions.map((question) => ({ ...question, options: [...question.options] }));
}

/** Builds the category bank for a subject, e.g. "Modern Indian History" -> history. */
export function questionsForSubject(subject: string): StudyQuestion[] {
  return questionsForCategory(detectCategory(subject));
}

/**
 * Curriculum markers that only make sense for a different course than the
 * source. If the model drifts into a generic syllabus (e.g. US civics for an
 * Indian polity video) these show up; we then fall back to the static bank.
 */
const FOREIGN_CURRICULUM_MARKERS = [
  "united states",
  "american politics",
  "ap government",
  "ap us government",
  "ib politics",
  "comparative politics",
  "political theory",
  "political economy",
  "latin america",
  "african politics",
  "european union",
  "us constitution",
  "congress",
  "senate",
];

export interface QuestionContext {
  subject: string;
  title?: string;
  channel?: string;
  excerpt?: string;
}

/**
 * Phrasings that turn a needs question into a comprehension quiz about the
 * lecture ("what is the origin of the word…", "which chapter comes first…").
 * We want the reader's requirements, not a memory test.
 */
const TRIVIA_MARKERS = [
  "according to the lecture",
  "as mentioned in the lecture",
  "in the lecture",
  "does the lecture",
  "the lecture promise",
  "the lecture cover",
  "which chapter",
  "what is the origin",
  "what does the word",
  "who said",
  "in the video",
  "according to the video",
];

/** True when a question is quizzing the viewer on lecture content. */
export function questionsAreTrivia(questions: StudyQuestion[]): boolean {
  return questions.some((question) => {
    const text = question.question.toLowerCase();
    return TRIVIA_MARKERS.some((marker) => text.includes(marker));
  });
}

/**
 * Guards against generic, off-topic questions. The generated questions must
 * belong to the same course as the source; if they mention curriculum markers
 * that never appear in the subject/title/transcript, we treat the set as
 * off-topic and fall back to the static bank.
 */
export function questionsLookOffTopic(questions: StudyQuestion[], context: QuestionContext): boolean {
  if (questionsAreTrivia(questions)) return true;
  const source = [context.subject, context.title, context.channel, context.excerpt]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  let strikes = 0;
  for (const question of questions) {
    const text = `${question.question} ${question.options.join(" ")}`.toLowerCase();
    for (const marker of FOREIGN_CURRICULUM_MARKERS) {
      if (text.includes(marker) && !source.includes(marker)) strikes += 1;
    }
  }
  return strikes >= 2;
}
