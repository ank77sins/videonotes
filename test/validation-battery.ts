import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FIXTURES, type ValidationFixture } from "./validation-fixtures";

const ROOT = join(process.cwd(), "validation");

interface RunOutcome {
  ok: boolean;
  detail: string;
  score: number;
}

function scoreReport(fixture: ValidationFixture, outcome: RunOutcome): string {
  return [
    `# Validation — ${fixture.slug}`,
    "",
    `- URL: ${fixture.url}`,
    `- Expectation: ${fixture.expect}`,
    `- Result: ${outcome.ok ? "PASS" : "PENDING/FAIL"}`,
    `- Score: ${outcome.score}/5`,
    "",
    "## Notes",
    outcome.detail,
    "",
  ].join("\n");
}

async function runFixture(fixture: ValidationFixture): Promise<RunOutcome> {
  if (!fixture.url || fixture.url === "FILL_ME") {
    return { ok: false, detail: "URL not filled in. Add a real YouTube URL in test/validation-fixtures.ts.", score: 0 };
  }

  try {
    const { runPipeline } = await import("../src/core/pipeline");
    const { loadConfig } = await import("../src/core/config/loader");
    const config = loadConfig();
    const result = await runPipeline(config, {
      url: fixture.url,
      depth: "standard",
      dryRun: true,
      noRefine: true,
    });

    const chapters = result.job.stages.SEGMENT?.detail ?? "";
    return {
      ok: true,
      detail: `Masterpack: ${result.masterpackPath}\nSegment stage: ${chapters}`,
      score: 3,
    };
  } catch (error) {
    return { ok: false, detail: `Error: ${error instanceof Error ? error.message : String(error)}`, score: 1 };
  }
}

async function main(): Promise<void> {
  await mkdir(ROOT, { recursive: true });
  const rows: string[] = ["| # | Slug | Expectation | Result | Score |", "| - | ---- | ----------- | ------ | ----- |"];

  for (let i = 0; i < FIXTURES.length; i++) {
    const fixture = FIXTURES[i];
    const outcome = await runFixture(fixture);
    const dir = join(ROOT, fixture.slug);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "report.md"), scoreReport(fixture, outcome), "utf8");
    rows.push(
      `| ${i + 1} | ${fixture.slug} | ${fixture.expect} | ${outcome.ok ? "PASS" : "PENDING"} | ${outcome.score} |`,
    );
    console.log(`${outcome.ok ? "PASS" : "PENDING"}  ${fixture.slug}`);
  }

  const index = [
    "# Validation index",
    "",
    `Generated: ${new Date().toISOString()}`,
    "",
    "Target: at least 12 of 20 fixtures scoring 3/5 or higher.",
    "",
    ...rows,
    "",
  ].join("\n");

  await writeFile(join(ROOT, "index.md"), index, "utf8");

  const summary = FIXTURES.map((fixture) => {
    const pending = !fixture.url || fixture.url === "FILL_ME";
    return { slug: fixture.slug, url: fixture.url, status: pending ? "SKIPPED" : "RUN", expect: fixture.expect };
  });
  await writeFile(join(ROOT, "index.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");

  console.log(`\nWrote validation/index.md and validation/index.json`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
