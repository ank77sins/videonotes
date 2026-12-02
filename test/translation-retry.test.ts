import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { formatMasterpack, resetApiCallCount } from "../src/core/api/inferbase-client";
import { DEFAULT_CONFIG, type Config } from "../src/core/config/defaults";
import type { Masterpack } from "../src/core/types";

const SPANISH =
  "Esta es una nota muy importante sobre el tema y queremos leerla con cuidado para entender todo mucho mejor. " +
  "La explicación incluye varios ejemplos claros y también algunas advertencias útiles para el estudiante. ";
const HINDI =
  "यह विषय बहुत महत्वपूर्ण है और हमें इसे ध्यान से पढ़ना चाहिए ताकि हम सब कुछ बेहतर तरीके से समझ सकें। " +
  "इस व्याख्या में कई स्पष्ट उदाहरण और छात्र के लिए कुछ उपयोगी चेतावनियाँ भी शामिल हैं। ";

let server: Server;
let baseUrl = "";
let calls = 0;
let responder: (call: number) => string = () => SPANISH;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      calls++;
      const reply = responder(calls);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}/v1`;
});

afterAll(() => {
  server.close();
});

function makeMasterpack(): Masterpack {
  return {
    videoId: "retryvid001",
    title: "Translation retry test",
    duration: 600,
    sourceLang: "en",
    targetLang: "hi",
    depth: "brief",
    compression: {
      originalChars: 1000,
      masterpackChars: 500,
      estimatedTokens: 100,
      savings: "50%",
      breakdown: { originalTokens: 200, masterpackTokens: 100, savingsPct: 50, apiTargetTokens: 1500 },
    },
    outline: [
      {
        chapter: "Chapter 1",
        timeRange: [0, 600],
        subtopics: [{ title: "Intro", timeRange: [0, 600], keyPoints: ["A key point"], allMentions: [] }],
      },
    ],
    droppedFluff: { sponsorSegments: 0, fillerWordsRemoved: 0, duplicateLines: 0, passingMentions: 0 },
  };
}

function makeConfig(): Config {
  return {
    ...DEFAULT_CONFIG,
    apiKey: "test-key",
    apiProvider: "custom",
    apiBaseUrl: baseUrl,
    apiModel: "mock-model",
    enableLocalLLM: false,
  };
}

describe("translation retry", () => {
  test("re-asks the model when it answers in the wrong language", async () => {
    calls = 0;
    resetApiCallCount();
    responder = (call) => (call === 1 ? SPANISH : HINDI);

    const result = await formatMasterpack({
      config: makeConfig(),
      masterpack: makeMasterpack(),
      depth: "brief",
      targetLang: "hi",
    });

    expect(calls).toBe(2);
    expect(result.translationRetried).toBe(true);
    expect(result.apiCalls).toBe(2);
    expect(result.languageMismatch).toBe(false);
    expect(result.prose).toContain("यह");
  });

  test("rejects the output when the retry is still in the wrong language", async () => {
    calls = 0;
    resetApiCallCount();
    responder = () => SPANISH;

    let threw = false;
    try {
      await formatMasterpack({
        config: makeConfig(),
        masterpack: makeMasterpack(),
        depth: "brief",
        targetLang: "hi",
      });
    } catch {
      threw = true;
    }

    expect(threw).toBe(true);
    // One original call plus one compact translation retry.
    expect(calls).toBe(2);
  });

  test("does not retry when the target language is undetectable", async () => {
    calls = 0;
    resetApiCallCount();
    responder = () => SPANISH;

    const result = await formatMasterpack({
      config: makeConfig(),
      masterpack: makeMasterpack(),
      depth: "brief",
      targetLang: "it",
    });

    expect(calls).toBe(1);
    expect(result.translationRetried).toBe(false);
    expect(result.apiCalls).toBe(1);
  });

  test("uses a compact retry that fits the cap even for a huge document", async () => {
    calls = 0;
    resetApiCallCount();
    responder = () => SPANISH.repeat(40);

    // A 12.5k-token input used to make the retry exceed the 14k cap and be
    // skipped, shipping untranslated notes. The compact retry only resends a
    // short excerpt, so it now runs — and rejects the still-wrong answer.
    const bigText = Array.from({ length: 12500 }, () => "palabra").join(" ");
    let threw = false;
    try {
      await formatMasterpack({
        config: makeConfig(),
        masterpack: makeMasterpack(),
        text: bigText,
        depth: "brief",
        targetLang: "hi",
      });
    } catch {
      threw = true;
    }

    expect(threw).toBe(true);
    expect(calls).toBe(2);
  });
});
