import { describe, expect, test } from "bun:test";
import { POST } from "../src/app/api/study/start/route";

function request(body: unknown): Request {
  return new Request("http://localhost/api/study/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("study start route", () => {
  test("guesses a subject and returns questions without an LLM", async () => {
    const res = await POST(
      request({
        title: "Environmental Science Lecture 1 - Basics",
        channel: "Study Channel",
        excerpt: "Today we start environmental science, ecosystems and energy transfer.",
      }),
    );
    const data = (await res.json()) as {
      ok: boolean;
      subject: string;
      category: string;
      questions: { question: string; options: string[] }[];
      local: boolean;
    };
    expect(data.ok).toBe(true);
    expect(data.subject.toLowerCase()).toContain("science");
    expect(data.questions.length).toBeGreaterThan(0);
    expect(data.local).toBe(true);
  });

  test("returns a usable fallback for a bare title", async () => {
    const res = await POST(request({ title: "Indian Polity - Constitution" }));
    const data = (await res.json()) as { ok: boolean; subject: string; questions: unknown[] };
    expect(data.ok).toBe(true);
    expect(data.subject.length).toBeGreaterThan(0);
    expect(data.questions.length).toBeGreaterThan(0);
  });

  test("rejects an invalid body", async () => {
    const res = await POST(
      new Request("http://localhost/api/study/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "not json",
      }),
    );
    expect(res.status).toBe(400);
  });
});
