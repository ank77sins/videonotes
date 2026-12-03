import { describe, expect, test } from "bun:test";
import { extractQuestions, lineToQuestion, questionToLine } from "../src/core/segment/question-bank";

const block = (text: string, start: number) => ({ text, start, end: start + 3 });

describe("extractQuestions", () => {
  test("keeps a question, its options and its answer together", () => {
    const blocks = [
      block("सबसे पहला क्वेश्चन है, हु वाज़ दी कॉन्स्टिट्यूशनल एडवाइज़र टू दी कॉन्स्टिट्यूंट असेंबली?", 100),
      block("संविधान सभा का संवैधानिक सलाहकार कौन था?", 104),
      block("बी. एन. राव, राजेंद्र प्रसाद, अंबेडकर या फिर पंडित जवाहरलाल नेहरू।", 108),
      block("बी. एन. राव वुड बी दी करेक्ट आंसर, ऑप्शन नंबर ए।", 130),
    ];
    const questions = extractQuestions(blocks);
    expect(questions).toHaveLength(1);
    expect(questions[0].q).toContain("संवैधानिक सलाहकार");
    expect(questions[0].options[0]).toContain("बी. एन. राव");
    expect(questions[0].answer).toContain("करेक्ट आंसर");
    expect(questions[0].start).toBe(104);
  });

  test("ignores the teacher's filler questions", () => {
    const blocks = [
      block("अभी स्क्रीन दिख रही है?", 10),
      block("ठीक है?", 12),
      block("है?", 14),
      block("टेलीग्राम पे मिल गया होगा?", 16),
    ];
    expect(extractQuestions(blocks)).toHaveLength(0);
  });

  test("does not turn 'ठीक है?' into a question", () => {
    const blocks = [
      block("ड्राफ्टिंग कमेटी में कितने मेंबर थे, ठीक है?", 100),
      block("सात मेंबर थे।", 104),
    ];
    const questions = extractQuestions(blocks);
    expect(questions).toHaveLength(1);
    expect(questions[0].q).toContain("कितने मेंबर");
    expect(questions[0].q).not.toContain("ठीक है");
  });

  test("keeps spoken order and does not merge distinct questions", () => {
    const blocks = [
      block("पहला प्रश्न: रेजिडुअरी पावर किस आर्टिकल के तहत आती है?", 10),
      block("आर्टिकल 248 ठीक है?", 14),
      block("दूसरा प्रश्न: लोकसभा के पहले स्पीकर कौन थे?", 50),
      block("गणेश वासुदेव मावलंकर।", 54),
    ];
    const questions = extractQuestions(blocks);
    expect(questions).toHaveLength(2);
    expect(questions[0].q).toContain("रेजिडुअरी");
    expect(questions[1].q).toContain("स्पीकर");
  });

  test("round-trips through questionToLine and lineToQuestion", () => {
    const line = questionToLine({
      q: "संविधान सभा का संवैधानिक सलाहकार कौन था?",
      options: ["बी. एन. राव", "राजेंद्र प्रसाद", "अंबेडकर"],
      answer: "ऑप्शन ए, बी. एन. राव",
      start: 381,
    });
    const parsed = lineToQuestion(line, 381);
    expect(parsed?.q).toBe("संविधान सभा का संवैधानिक सलाहकार कौन था?");
    expect(parsed?.options).toEqual(["बी. एन. राव", "राजेंद्र प्रसाद", "अंबेडकर"]);
    expect(parsed?.answer).toBe("ऑप्शन ए, बी. एन. राव");
  });
});
