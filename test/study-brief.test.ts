import { describe, expect, test } from "bun:test";
import {
  MAX_FOCUS_POINTS,
  MAX_WIKI_FACTS_CHARS,
  briefToPromptText,
  emptyBrief,
  goalGuidance,
  isBriefUsable,
  normalizeBrief,
} from "../src/lib/study/brief";
import {
  detectCategory,
  questionsForCategory,
  questionsForSubject,
  questionsAreTrivia,
  questionsLookOffTopic,
} from "../src/lib/study/question-bank";
import { guessSubjectLocal, tidySubject } from "../src/lib/study/subject";

describe("study brief normalization", () => {
  test("coerces junk into a safe default brief", () => {
    const brief = normalizeBrief(null);
    expect(brief.subject).toBe("");
    expect(brief.outputFormat).toBe("summary");
    expect(brief.depth).toBe("standard");
    expect(isBriefUsable(brief)).toBe(false);
  });

  test("keeps valid fields and drops invalid enums", () => {
    const brief = normalizeBrief({
      subject: "  Modern Indian History  ",
      goal: "exam" as never,
      outputFormat: "quiz" as never,
      depth: "exhaustive" as never,
      includeAnswerKey: false,
      focusPoints: ["Acts", "", "Governor-Generals"],
      wikiFacts: "x".repeat(MAX_WIKI_FACTS_CHARS + 500),
    });
    expect(brief.subject).toBe("Modern Indian History");
    expect(brief.category).toBe("history");
    expect(brief.goal).toBe("exam");
    expect(brief.outputFormat).toBe("quiz");
    expect(brief.includeAnswerKey).toBe(false);
    expect(brief.focusPoints).toEqual(["Acts", "Governor-Generals"]);
    expect(brief.wikiFacts.length).toBe(MAX_WIKI_FACTS_CHARS);
    expect(isBriefUsable(brief)).toBe(true);
  });

  test("falls back to safe enums for unknown values", () => {
    const brief = normalizeBrief({ subject: "x", goal: "banana" as never, outputFormat: "pdf" as never });
    expect(brief.goal).toBe("general");
    expect(brief.outputFormat).toBe("summary");
  });

  test("caps focus points", () => {
    const points = Array.from({ length: 20 }, (_, i) => `point ${i}`);
    const brief = normalizeBrief({ subject: "x", focusPoints: points });
    expect(brief.focusPoints.length).toBe(MAX_FOCUS_POINTS);
  });

  test("prompt text stays compact and includes scope", () => {
    const brief = normalizeBrief({
      subject: "Polity",
      goal: "exam",
      exam: "SSC CGL",
      level: "college-exam",
      region: "India",
      era: "modern",
      outputFormat: "quiz",
      includeAnswerKey: true,
    });
    const text = briefToPromptText(brief);
    expect(text).toContain("SUBJECT: Polity");
    expect(text).toContain("SSC CGL");
    expect(text).toContain("REGION: India");
    expect(text).toContain("answer key");
    expect(text.length).toBeLessThan(400);
  });

  test("goal guidance differs by goal", () => {
    expect(goalGuidance("exam")).toContain("exam");
    expect(goalGuidance("research")).toContain("research");
    expect(goalGuidance("revision")).toContain("revis");
  });

  test("emptyBrief is usable shape", () => {
    const brief = emptyBrief();
    expect(brief.createdAt).toBeGreaterThan(0);
    expect(brief.wikiSources).toEqual([]);
  });
});

describe("question bank routing", () => {
  test("detects common subjects", () => {
    expect(detectCategory("Modern Indian History")).toBe("history");
    expect(detectCategory("Indian Polity and Constitution")).toBe("polity");
    expect(detectCategory("Physical Geography")).toBe("geography");
    expect(detectCategory("JavaScript programming")).toBe("coding");
    expect(detectCategory("अर्थव्यवस्था")).toBe("economics");
  });

  test("falls back to general", () => {
    expect(detectCategory("Underwater basket weaving")).toBe("general");
    expect(detectCategory("")).toBe("general");
  });

  test("every category bank has questions with unique ids", () => {
    for (const category of ["history", "polity", "geography", "science", "maths", "economics", "coding", "general"]) {
      const questions = questionsForCategory(category);
      expect(questions.length).toBeGreaterThanOrEqual(3);
      const ids = questions.map((q) => q.id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  test("subject routing returns the right bank", () => {
    const questions = questionsForSubject("Medieval History");
    expect(questions.some((q) => q.id.startsWith("history-"))).toBe(true);
  });
});

describe("local subject guess", () => {
  test("recognises known topics from the title", () => {
    expect(guessSubjectLocal("Complete Medieval History for SSC CGL").subject).toBe("Medieval History");
    expect(guessSubjectLocal("Indian Polity Lecture 3").subject).toBe("Polity");
  });

  test("cleans boilerplate out of an unknown title", () => {
    const guess = guessSubjectLocal("Complete Lecture on Underwater Basket Weaving - Part 1");
    expect(guess.subject.toLowerCase()).not.toContain("complete");
    expect(guess.subject.toLowerCase()).not.toContain("lecture");
    expect(guess.local).toBe(true);
  });

  test("always returns a usable subject", () => {
    expect(guessSubjectLocal("").subject.length).toBeGreaterThan(0);
  });
});

describe("subject tidying", () => {
  test("fixes odd capitalisation from the model", () => {
    expect(tidySubject("indian Polity")).toBe("Indian Polity");
    expect(tidySubject("  modern indian history ")).toBe("Modern Indian History");
  });

  test("keeps acronyms intact", () => {
    expect(tidySubject("UPSC polity")).toBe("UPSC Polity");
  });
});

describe("off-topic question guard", () => {
  const context = {
    subject: "Indian Polity",
    title: "Indian Polity Lecture 3 - Constitution",
    channel: "Study IAS",
    excerpt: "Today we discuss fundamental rights and the constitution of India.",
  };

  test("rejects a generic US political science questionnaire", () => {
    const questions = [
      { id: "a", question: "What specific topic in political science do you need notes on?", options: ["Political Theory", "Comparative Politics"] },
      { id: "b", question: "What geographic region is most relevant?", options: ["United States", "Europe", "Latin America"] },
      { id: "c", question: "What exam or course is this for?", options: ["AP Government", "IB Politics"] },
    ];
    expect(questionsLookOffTopic(questions, context)).toBe(true);
  });

  test("accepts questions anchored in the lecture", () => {
    const questions = [
      { id: "a", question: "Which part of the Indian constitution should the notes cover?", options: ["Fundamental rights", "Amendments"] },
      { id: "b", question: "Which exam are you preparing for?", options: ["UPSC", "SSC"] },
    ];
    expect(questionsLookOffTopic(questions, context)).toBe(false);
  });

  test("keeps US markers when the lecture is actually about US civics", () => {
    const usContext = {
      subject: "US Government",
      title: "AP Government: Congress and the Senate",
      channel: "Civics Class",
      excerpt: "We cover the United States Congress and Senate powers.",
    };
    const questions = [
      { id: "a", question: "Which chamber should we focus on?", options: ["Congress", "Senate"] },
      { id: "b", question: "Is this for AP Government?", options: ["Yes", "No"] },
    ];
    expect(questionsLookOffTopic(questions, usContext)).toBe(false);
  });
});

describe("trivia question guard", () => {
  test("flags comprehension questions about the lecture", () => {
    const questions = [
      { id: "a", question: "What is the origin of the word 'environment' as mentioned in the lecture?", options: ["Greek", "Latin"] },
      { id: "b", question: "Which chapter is covered first in the book according to the lecture?", options: ["Ecosystems"] },
      { id: "c", question: "What type of content does the lecture promise to provide?", options: ["Exam facts"] },
    ];
    expect(questionsAreTrivia(questions)).toBe(true);
  });

  test("allows questions about the reader's needs", () => {
    const questions = [
      { id: "a", question: "Which of these topics should the notes cover?", options: ["Ecosystems", "Energy transfer"] },
      { id: "b", question: "Which exam are you preparing for?", options: ["SSC CGL", "UPSC"] },
      { id: "c", question: "How detailed should the notes be?", options: ["Cheatsheet", "Detailed"] },
    ];
    expect(questionsAreTrivia(questions)).toBe(false);
  });

  test("off-topic guard also rejects trivia", () => {
    const context = { subject: "Environmental Science", title: "Environment Lecture 1" };
    const questions = [
      { id: "a", question: "What is the origin of the word 'environment' as mentioned in the lecture?", options: ["Greek"] },
      { id: "b", question: "Which chapter is covered first according to the lecture?", options: ["Ecosystems"] },
    ];
    expect(questionsLookOffTopic(questions, context)).toBe(true);
  });
});
