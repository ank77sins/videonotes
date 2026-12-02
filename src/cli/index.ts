#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ArgsError, HELP_TEXT, parseArgs } from "./args";
import { loadConfig, writeDefaultConfig } from "../core/config/loader";
import { configPath } from "../core/config/paths";
import type { Config } from "../core/config/defaults";
import { runPipeline, type PipelineResult } from "../core/pipeline";
import { ensureModel, MODEL_FILE, modelPath } from "../core/local-llm/model-loader";
import { formatEta } from "../core/job/progress";
import { summarizeCosts, estimateCost, formatUsd, PRICING } from "../core/api/cost";
import { checkApiBudget } from "../core/api/budget-guard";
import { estimateJob } from "../core/api/preflight-estimate";
import { fetchVideo } from "../core/fetch";
import { planChunks, shouldChunk } from "../core/long-video";
import { DEPTHS } from "../core/types";
import { getDepthTier, formatDepthTable } from "../core/config/depth-tiers";
import { formatTimestamp } from "../lib/youtube/url";

const VERSION = "0.2.0";

const SECRET_KEYS = new Set(["apiKey"]);

const PROVIDER_ENV_KEYS: Partial<Record<Config["apiProvider"], string[]>> = {
  inferbase: ["INFERBASE_API_KEY"],
  custom: ["CUSTOM_API_KEY"],
  groq: ["GROQ_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  nvidia: ["NVIDIA_API_KEY"],
  gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  freellmapi: ["FREELLMAPI_API_KEY"],
};

function envKeyForProvider(provider: Config["apiProvider"]): string | undefined {
  for (const name of PROVIDER_ENV_KEYS[provider] ?? []) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

function envOverrides(): Partial<Config> {
  const overrides: Partial<Config> = {};
  if (process.env.INFERBASE_API_KEY) overrides.apiKey = process.env.INFERBASE_API_KEY;
  if (process.env.INFERBASE_BASE_URL) overrides.apiBaseUrl = process.env.INFERBASE_BASE_URL;
  if (process.env.INFERBASE_MODEL) overrides.apiModel = process.env.INFERBASE_MODEL;
  if (process.env.FREELLMAPI_API_KEY && !overrides.apiKey) overrides.apiKey = process.env.FREELLMAPI_API_KEY;
  if (process.env.VIDEONOTES_PROVIDER) {
    const provider = process.env.VIDEONOTES_PROVIDER.toLowerCase();
    if (["inferbase", "custom", "groq", "openrouter", "nvidia", "gemini", "freellmapi", "none"].includes(provider)) {
      overrides.apiProvider = provider as Config["apiProvider"];
      const key = envKeyForProvider(provider as Config["apiProvider"]);
      if (key) overrides.apiKey = key;
    }
  }
  if (process.env.VIDEONOTES_ENRICHMENT_PASSES) {
    const passes = Number(process.env.VIDEONOTES_ENRICHMENT_PASSES);
    if (Number.isFinite(passes) && passes >= 0) overrides.enrichmentPasses = Math.floor(passes);
  }
  const depths = ["cheatsheet", "brief", "standard", "deep", "exhaustive"];
  if (depths.includes(process.env.VIDEONOTES_DEPTH ?? "")) {
    overrides.defaultDepth = process.env.VIDEONOTES_DEPTH as Config["defaultDepth"];
  }
  return overrides;
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return true;
  process.stdout.write(`${question} [Y/n] `);
  const answer = await new Promise<string>((resolve) => {
    process.stdin.setEncoding("utf8");
    process.stdin.once("data", (chunk: string) => resolve(chunk.trim()));
  });
  return answer === "" || /^y(es)?$/i.test(answer);
}

function maskSecret(key: string, value: unknown): unknown {
  if (!SECRET_KEYS.has(key)) return value;
  if (typeof value !== "string" || !value) return value;
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

function runConfig(action: string | undefined, key?: string, value?: string): number {
  const file = writeDefaultConfig();
  if (action === "path") {
    console.log(file);
    return 0;
  }
  if (action === "list" || !action) {
    const config = loadConfig();
    for (const [k, v] of Object.entries(config)) {
      console.log(`${k}: ${JSON.stringify(maskSecret(k, v))}`);
    }
    return 0;
  }
  if (action === "get") {
    if (!key) throw new ArgsError("[CLI] config get needs a key → run videonotes config get <key>.");
    const config = loadConfig() as unknown as Record<string, unknown>;
    if (!(key in config)) throw new ArgsError(`[CLI] Unknown config key: ${key} → run videonotes config list to see valid keys.`);
    console.log(JSON.stringify(maskSecret(key, config[key])));
    return 0;
  }
  if (action === "set") {
    if (!key || value === undefined) throw new ArgsError("[CLI] config set needs a key and a value → run videonotes config set <key> <value>.");
    const defaults = loadConfig() as unknown as Record<string, unknown>;
    if (!(key in defaults)) throw new ArgsError(`[CLI] Unknown config key: ${key} → run videonotes config list to see valid keys.`);
    let parsed: unknown = value;
    if (/^-?\d+$/.test(value)) parsed = Number(value);
    else if (value === "true") parsed = true;
    else if (value === "false") parsed = false;
    else if (value === "null") parsed = null;

    let stored: Record<string, unknown> = {};
    if (existsSync(configPath())) {
      try {
        stored = JSON.parse(readFileSync(configPath(), "utf8")) as Record<string, unknown>;
      } catch {
        stored = {};
      }
    }
    stored[key] = parsed;
    writeFileSync(configPath(), `${JSON.stringify(stored, null, 2)}\n`, "utf8");
    console.log(`Set ${key}.`);
    return 0;
  }
  throw new ArgsError(`[CLI] Unknown config action: ${action} → use list, get, set or path.`);
}

async function runModels(): Promise<number> {
  const config = loadConfig(envOverrides());
  const target = modelPath(config);
  if (existsSync(target)) {
    console.log(`Model already present: ${target}`);
    return 0;
  }
  console.log(`Downloading ${MODEL_FILE} to ${config.modelsDir} ...`);
  let lastPct = -1;
  await ensureModel(config, (received, total) => {
    if (!total) return;
    const pct = Math.floor((received / total) * 100);
    if (pct !== lastPct && pct % 5 === 0) {
      lastPct = pct;
      process.stdout.write(`\r  ${pct}% (${(received / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} MB)`);
    }
  });
  process.stdout.write("\n");
  console.log(`Done: ${target}`);
  return 0;
}

function printProgress(info: { stage: string; overallPct: number; etaSeconds: number | null }): void {
  const bar = "█".repeat(Math.round(info.overallPct / 4)).padEnd(25, "·");
  const eta = info.overallPct >= 100 ? "done" : formatEta(info.etaSeconds);
  process.stdout.write(`\r${bar} ${String(Math.round(info.overallPct)).padStart(3)}%  ${info.stage.padEnd(8)} ${eta}   `);
}

async function runJob(parsed: ReturnType<typeof parseArgs>): Promise<number> {
  if (!parsed.url) throw new ArgsError("[CLI] No URL given → run videonotes <youtube-url>, or videonotes --help.");

  const config = loadConfig(envOverrides());
  if (parsed.chunkMinutes !== undefined) config.chunkMinutes = parsed.chunkMinutes;
  if (parsed.maxChunks !== undefined) config.maxChunks = parsed.maxChunks;
  if (parsed.enrichmentPass !== undefined) config.enrichmentPasses = parsed.enrichmentPass;
  if (parsed.provider) {
    const provider = parsed.provider.toLowerCase();
    const allowed: Config["apiProvider"][] = ["inferbase", "custom", "groq", "openrouter", "nvidia", "gemini", "freellmapi", "none"];
    if (!allowed.includes(provider as Config["apiProvider"])) {
      throw new ArgsError(`[CLI] Unknown provider "${parsed.provider}" → use one of: ${allowed.join(", ")}.`);
    }
    config.apiProvider = provider as Config["apiProvider"];
    const providerKey = envKeyForProvider(config.apiProvider);
    if (providerKey) config.apiKey = providerKey;
    if (provider === "freellmapi") {
      config.apiBaseUrl = process.env.FREELLMAPI_BASE_URL || config.apiBaseUrl;
      config.apiModel = process.env.FREELLMAPI_MODEL || config.apiModel;
    }
  }
  if (!config.apiKey && config.apiProvider !== "none") {
    config.apiKey = envKeyForProvider(config.apiProvider) ?? null;
  }
  const isTty = process.stdout.isTTY;

  console.log(formatDepthTable(parsed.depth, 0));
  console.log(`Provider selected: ${config.apiProvider}`);
  if (!isTty || parsed.json) {
    // non-interactive: continue without a prompt
  } else {
    const ok = await confirm("Continue?");
    if (!ok) {
      console.log("Cancelled.");
      return 0;
    }
  }

  const result = await runPipeline(config, {
    url: parsed.url,
    depth: parsed.depth,
    targetLang: parsed.lang,
    dryRun: parsed.dryRun,
    force: parsed.force,
    noRefine: parsed.noRefine,
    outputDir: parsed.out,
    cookiesPath: parsed.cookies,
    resume: parsed.resume,
    allowLong: parsed.allowLong,
    sourceLang: parsed.sourceLang,
    debugEntities: parsed.debugEntities,
    onLog: isTty && !parsed.json ? (message) => process.stderr.write(`\r${" ".repeat(70)}\r${message}\n`) : undefined,
    onProgress: isTty && !parsed.json ? printProgress : undefined,
  });

  if (isTty && !parsed.json) process.stdout.write("\n");

  if (parsed.json) {
    console.log(
      JSON.stringify(
        {
          jobDir: result.jobDir,
          masterpack: result.masterpackPath,
          masterpackText: result.masterpackTextPath,
          prose: result.prosePath ?? null,
          pdf: result.pdfPath ?? null,
          stages: result.job.stages,
          chunks: result.job.chunks ?? null,
          notes: result.notes,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  console.log(`\nDone.`);
  console.log(`  Masterpack : ${result.masterpackPath}`);
  console.log(`  Masterpack : ${result.masterpackTextPath} (what the API saw)`);
  if (result.prosePath) console.log(`  Notes      : ${result.prosePath}`);
  if (result.pdfPath) console.log(`  PDF        : ${result.pdfPath}`);
  for (const note of result.notes) console.log(`  Note       : ${note}`);
  if (parsed.dryRun) console.log(`  (--dry-run: API and PDF were skipped)`);
  return 0;
}

interface BatchEntry {
  url: string;
  status: "done" | "failed" | "skipped";
  jobDir?: string;
  pdf?: string | null;
  error?: string;
  ms: number;
}

async function runBatch(parsed: ReturnType<typeof parseArgs>): Promise<number> {
  const file = parsed.batch;
  if (!file) throw new ArgsError("[CLI] --batch needs a path: give a text file with one URL per line → e.g. videonotes --batch urls.txt.");
  if (!existsSync(file)) {
    throw new ArgsError(`[CLI] Batch file not found: ${file} → create a text file with one YouTube URL per line.`);
  }

  const urls = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));

  if (!urls.length) {
    throw new ArgsError(`[CLI] Batch file is empty: ${file} → add one YouTube URL per line.`);
  }

  const config = loadConfig(envOverrides());
  if (parsed.chunkMinutes !== undefined) config.chunkMinutes = parsed.chunkMinutes;
  if (parsed.maxChunks !== undefined) config.maxChunks = parsed.maxChunks;
  const results: BatchEntry[] = [];
  const outDir = parsed.out ?? join(process.cwd(), "outputs");

  console.log(`Batch: ${urls.length} URL(s), sequential, output under ${outDir}\n`);

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    const label = `[${i + 1}/${urls.length}] ${url}`;
    console.log(label);
    const started = Date.now();
    try {
      const result = await runPipeline(config, {
        url,
        depth: parsed.depth,
        targetLang: parsed.lang,
        dryRun: parsed.dryRun,
        force: parsed.force,
        noRefine: parsed.noRefine,
        outputDir: parsed.out,
        cookiesPath: parsed.cookies,
        resume: parsed.resume,
        allowLong: parsed.allowLong,
        debugEntities: parsed.debugEntities,
        onLog: (message) => process.stderr.write(`    ${message}\n`),
      });
      results.push({
        url,
        status: "done",
        jobDir: result.jobDir,
        pdf: result.pdfPath ?? null,
        ms: Date.now() - started,
      });
      console.log(`    done in ${((Date.now() - started) / 1000).toFixed(1)}s\n`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      results.push({ url, status: "failed", error: message, ms: Date.now() - started });
      console.log(`    FAILED: ${message}\n`);
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    depth: parsed.depth,
    total: results.length,
    done: results.filter((entry) => entry.status === "done").length,
    failed: results.filter((entry) => entry.status === "failed").length,
    results,
  };

  mkdirSync(outDir, { recursive: true });
  const reportPath = join(outDir, "batch-report.json");
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log(`Batch report: ${reportPath}`);
  console.log(`  ${report.done} done, ${report.failed} failed, ${report.total} total`);
  return report.failed > 0 ? 1 : 0;
}

async function runEstimate(parsed: ReturnType<typeof parseArgs>): Promise<number> {
  if (!parsed.url) throw new ArgsError("[CLI] --estimate-tokens needs a URL → run videonotes --estimate-tokens <youtube-url>.");

  const config = loadConfig(envOverrides());
  if (parsed.chunkMinutes !== undefined) config.chunkMinutes = parsed.chunkMinutes;
  if (parsed.maxChunks !== undefined) config.maxChunks = parsed.maxChunks;

  console.log("Fetching metadata and transcript to measure the video...");
  const video = await fetchVideo(parsed.url, {
    cookiesPath: parsed.cookies,
    maxVideoMinutes: config.maxVideoMinutes,
    allowLong: true,
  });

  const chunked = shouldChunk(video, config, parsed.allowLong);
  const chunkMinutes = config.chunkMinutes > 0 ? config.chunkMinutes : 90;

  if (!chunked) {
    const tokens = Math.round((video.duration / 60) * 110) + 900;
    const rows = (["brief", "standard", "deep"] as const).map((d) => {
      const out = DEPTHS[d].apiTargetTokens;
      return `  ${d.padEnd(8)} in ~${tokens.toLocaleString().padStart(7)}  out ~${out.toLocaleString().padStart(5)}  cost ${formatUsd(estimateCost(tokens, out))}`;
    });
    console.log(`\nVideo: ${formatTimestamp(video.duration)} — short enough for ONE API call.`);
    console.log(rows.join("\n"));
    return 0;
  }

  const plan = planChunks(video, config);
  const estimate = estimateJob(video.duration, chunkMinutes, PRICING.inputPerMillion, PRICING.outputPerMillion);
  const budget = checkApiBudget(plan.length, config.apiProvider);
  const hours = (video.duration / 3600).toFixed(1);

  console.log(
    `\nThis video is ${hours} hours → ${plan.length} chunks (${chunkMinutes} min each).`,
  );
  console.log(`Estimated total input tokens:  ~${estimate.estimatedInputTokens.toLocaleString()}`);
  console.log(`Estimated total output tokens: ~${estimate.estimatedOutputTokens.toLocaleString()}`);
  console.log(`Estimated total cost:          ~${formatUsd(estimate.estimatedCostUsd)} (at current model rates)`);
  console.log(`Provider: ${config.apiProvider}${budget.dailyLimit !== null ? ` (${budget.dailyLimit} requests/day limit)` : " (no daily cap)"}`);
  console.log(
    `Budget check: ${plan.length} calls / ${budget.dailyLimit ?? "∞"} → ${budget.safe ? "SAFE" : "OVER LIMIT"}`,
  );
  if (!budget.safe && budget.warning) console.log(`Warning: ${budget.warning}`);
  return 0;
}

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2));

  if (parsed.command === "help") {
    console.log(HELP_TEXT);
    return 0;
  }
  if (parsed.command === "version") {
    console.log(VERSION);
    return 0;
  }
  if (parsed.command === "config") {
    return runConfig(parsed.configAction, parsed.configKey, parsed.configValue);
  }
  if (parsed.command === "models") {
    return runModels();
  }
  if (parsed.command === "costs") {
    console.log(summarizeCosts());
    return 0;
  }
  if (parsed.estimateTokens) {
    return runEstimate(parsed);
  }
  if (parsed.batch) {
    return runBatch(parsed);
  }
  return runJob(parsed);
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    if (error instanceof ArgsError) {
      process.stderr.write(`\n${error.message}\n`);
      process.exit(2);
    }
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`\nError: ${message}\n`);
    process.exit(1);
  });
