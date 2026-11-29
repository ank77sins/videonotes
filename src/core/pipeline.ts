import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config/defaults";
import type { Depth, EmbeddedBlock, FetchedVideo, ScrubResult } from "./types";
import { fetchVideo } from "./fetch";
import { scrub } from "./scrub";
import { embedBlocks } from "./embed/embedder";
import { readCache, writeCache } from "./embed/cache";
import { buildOutline } from "./segment/outline-builder";
import type { DraftChapter } from "./segment/cluster";
import { buildMasterpack, masterpackToText, readMasterpack, writeMasterpack } from "./emit/masterpack";
import { formatMasterpack, TokenBudgetError } from "./api/inferbase-client";
import { renderMasterpackPdf } from "./pdf/renderer";
import { canLoadLocalLLM, resolveThreads, shouldPauseForBattery, sleep } from "./config/cpu-guard";
import { ensureModel, loadLocalModel, LocalLLMUnavailableError } from "./local-llm/model-loader";
import { refineOutline, type RefineResult } from "./local-llm/refiner";
import { ProgressTracker, type ProgressInfo } from "./job/progress";
import {
  createJobState,
  jobStatePath,
  loadJobState,
  markStage,
  saveJobState,
  type JobState,
} from "./job/state";
import { nextStage, resetFrom } from "./job/resume";
import { parseVideoId } from "../lib/youtube/url";

export interface PipelineOptions {
  url: string;
  depth: Depth;
  targetLang?: string;
  dryRun?: boolean;
  force?: boolean;
  noRefine?: boolean;
  outputDir?: string;
  cookiesPath?: string;
  resume?: boolean;
  onProgress?: (info: ProgressInfo) => void;
  onLog?: (message: string) => void;
}

export interface PipelineResult {
  job: JobState;
  jobDir: string;
  masterpackPath: string;
  masterpackTextPath: string;
  prosePath?: string;
  pdfPath?: string;
  prose?: string;
  notes: string[];
}

interface PipelineContext {
  video: FetchedVideo | null;
  scrubbed: ScrubResult | null;
  embedded: EmbeddedBlock[] | null;
  chapters: DraftChapter[] | null;
  passingMentions: number;
  usedYouTubeChapters: boolean;
  refined: RefineResult | null;
}

async function exists(path: string): Promise<boolean> {
  try {
    await readFile(path);
    return true;
  } catch {
    return false;
  }
}

export async function runPipeline(config: Config, options: PipelineOptions): Promise<PipelineResult> {
  const log = options.onLog ?? (() => {});
  const videoId = parseVideoId(options.url);
  if (!videoId) throw new Error(`Not a recognisable YouTube URL or video id: ${options.url}`);

  const depth = options.depth;
  const targetLang = options.targetLang ?? config.defaultTargetLang;
  const jobDir = options.outputDir ?? join(config.cacheDir, "output", `${videoId}-${depth}`);

  const statePath = jobStatePath(join(config.cacheDir, "jobs"), videoId, depth);
  const restored = options.resume ? await loadJobState(statePath) : null;
  const job: JobState =
    restored ?? createJobState({ videoId, url: options.url, depth, targetLang });
  job.targetLang = targetLang;
  job.status = "running";
  if (restored && job.error) resetFrom(job, nextStage(job) ?? "FETCH");

  const tracker = new ProgressTracker({ onUpdate: options.onProgress });
  const notes: string[] = [];
  const ctx: PipelineContext = {
    video: null,
    scrubbed: null,
    embedded: null,
    chapters: null,
    passingMentions: 0,
    usedYouTubeChapters: false,
    refined: null,
  };

  const masterpackJsonPath = join(jobDir, "masterpack.json");
  const masterpackTxtPath = join(jobDir, "masterpack.txt");
  const prosePath = join(jobDir, "notes.md");
  const pdfPath = join(jobDir, "notes.pdf");

  const skipApi = Boolean(options.dryRun);
  const resumeOptions = { dryRun: skipApi, refineEnabled: !options.noRefine };

  const order = ["FETCH", "SCRUB", "EMBED", "SEGMENT", "REFINE", "EMIT", "API", "PDF"] as const;
  type Stage = (typeof order)[number];

  const startStage = options.resume ? nextStage(job, resumeOptions) : ("FETCH" as Stage);
  if (!startStage) {
    log("Job already complete.");
    tracker.finish();
    return finalise();
  }

  const loadVideo = async (): Promise<FetchedVideo> => {
    if (!ctx.video) {
      log("Fetching transcript and metadata...");
      ctx.video = await fetchVideo(options.url, { cookiesPath: options.cookiesPath, onWarn: log });
    }
    return ctx.video;
  };
  const loadScrubbed = async (): Promise<ScrubResult> => {
    if (!ctx.scrubbed) ctx.scrubbed = scrub(await loadVideo());
    return ctx.scrubbed;
  };
  const loadEmbedded = async (): Promise<EmbeddedBlock[]> => {
    if (ctx.embedded) return ctx.embedded;
    const cached = readCache(config.cacheDir, videoId);
    if (cached) {
      log("Using cached embeddings.");
      ctx.embedded = cached;
      return cached;
    }
    const scrubbed = await loadScrubbed();
    const embedded = await embedBlocks(scrubbed.blocks, {
      batchSize: config.batchSize,
      batchPauseMs: config.batchPauseMs,
      threads: resolveThreads(config),
      modelsDir: config.modelsDir,
      onProgress: (done, total) => tracker.set(done / Math.max(1, total)),
    });
    writeCache(config.cacheDir, videoId, embedded);
    ctx.embedded = embedded;
    return embedded;
  };

  const startIndex = order.indexOf(startStage as Stage);

  for (let i = startIndex; i < order.length; i++) {
    const stage = order[i];

    if (stage === "API" && skipApi) {
      markStage(job, "API", "skipped", "--dry-run");
      markStage(job, "PDF", "skipped", "--dry-run");
      await saveJobState(statePath, job);
      break;
    }

    try {
      switch (stage) {
        case "FETCH": {
          tracker.begin("FETCH");
          markStage(job, "FETCH", "running");
          await saveJobState(statePath, job);
          const video = await loadVideo();
          markStage(job, "FETCH", "done", `${video.segments.length} segments, ${video.sourceLang}`);
          log(`Fetched ${video.segments.length} transcript segments (${video.sourceLang}).`);
          tracker.set(1);
          await saveJobState(statePath, job);
          break;
        }
        case "SCRUB": {
          tracker.begin("SCRUB");
          markStage(job, "SCRUB", "running");
          await saveJobState(statePath, job);
          const scrubbed = await loadScrubbed();
          markStage(job, "SCRUB", "done", `${scrubbed.blocks.length} blocks`);
          log(`Scrubbed to ${scrubbed.blocks.length} blocks (${scrubbed.stats.fillerWordsRemoved} filler words, ${scrubbed.stats.duplicateLines} duplicate lines removed).`);
          tracker.set(1);
          await saveJobState(statePath, job);
          break;
        }
        case "EMBED": {
          tracker.begin("EMBED");
          markStage(job, "EMBED", "running");
          await saveJobState(statePath, job);
          if (!ctx.embedded && !readCache(config.cacheDir, videoId) && (await shouldPauseForBattery(config))) {
            log("On battery and pauseOnBattery is set. Waiting for AC power...");
            while (await shouldPauseForBattery(config)) await sleep(15_000);
          }
          const embedded = await loadEmbedded();
          markStage(job, "EMBED", "done", `${embedded.length} vectors`);
          tracker.set(1);
          await saveJobState(statePath, job);
          break;
        }
        case "SEGMENT": {
          tracker.begin("SEGMENT");
          markStage(job, "SEGMENT", "running");
          await saveJobState(statePath, job);
          const video = await loadVideo();
          const embedded = await loadEmbedded();
          const outline = buildOutline(embedded, video.chapters, depth);
          ctx.chapters = outline.chapters;
          ctx.passingMentions = outline.passingMentions;
          ctx.usedYouTubeChapters = outline.usedYouTubeChapters;
          markStage(job, "SEGMENT", "done", `${outline.chapters.length} chapters`);
          log(`Built ${outline.chapters.length} chapters via ${outline.usedYouTubeChapters ? "YouTube chapters" : "text tiling"}.`);
          tracker.set(1);
          await saveJobState(statePath, job);
          break;
        }
        case "REFINE": {
          if (!ctx.chapters) {
            markStage(job, "REFINE", "skipped", "no outline in memory");
            tracker.skip("REFINE");
            await saveJobState(statePath, job);
            break;
          }
          if (options.noRefine) {
            markStage(job, "REFINE", "skipped", "--no-refine");
            tracker.skip("REFINE");
            await saveJobState(statePath, job);
            break;
          }
          const guard = canLoadLocalLLM(config);
          if (!guard.ok) {
            markStage(job, "REFINE", "skipped", guard.reason);
            log(`Skipping local refinement: ${guard.reason}`);
            tracker.skip("REFINE");
            await saveJobState(statePath, job);
            break;
          }
          tracker.begin("REFINE");
          markStage(job, "REFINE", "running");
          await saveJobState(statePath, job);
          try {
            log("Loading the local model (first run downloads ~1 GB)...");
            const modelFile = await ensureModel(config);
            const model = await loadLocalModel(config, modelFile);
            try {
              ctx.refined = await refineOutline(ctx.chapters, {
                model,
                config,
                sourceLang: ctx.video?.sourceLang,
                targetLang,
                onProgress: (fraction) => tracker.set(fraction),
              });
              notes.push(...ctx.refined.notes);
              markStage(job, "REFINE", "done", ctx.refined.notes.join(" ") || "no changes");
              for (const note of ctx.refined.notes) log(note);
            } finally {
              await model.dispose();
            }
          } catch (error) {
            const reason = error instanceof LocalLLMUnavailableError ? error.message : String(error);
            markStage(job, "REFINE", "skipped", reason);
            log(`Local refinement skipped: ${reason}`);
          }
          tracker.set(1);
          await saveJobState(statePath, job);
          break;
        }
        case "EMIT": {
          tracker.begin("EMIT");
          markStage(job, "EMIT", "running");
          await saveJobState(statePath, job);
          const video = await loadVideo();
          const scrubbed = await loadScrubbed();
          const chapters = ctx.refined?.chapters ?? ctx.chapters;
          if (!chapters) throw new Error("Outline missing before EMIT stage.");
          const mp = buildMasterpack({
            video,
            scrub: scrubbed,
            outline: chapters,
            depth,
            targetLang,
            passingMentions: ctx.passingMentions,
          });
          await writeMasterpack(mp, jobDir);
          job.artifacts.masterpackJson = masterpackJsonPath;
          job.artifacts.masterpackTxt = masterpackTxtPath;
          markStage(job, "EMIT", "done", `~${mp.compression.estimatedTokens} tokens`);
          log(`Masterpack: ${mp.compression.masterpackChars.toLocaleString()} chars (~${mp.compression.estimatedTokens} tokens), ${mp.compression.savings} saved.`);
          tracker.set(1);
          await saveJobState(statePath, job);
          break;
        }
        case "API": {
          tracker.begin("API");
          markStage(job, "API", "running");
          await saveJobState(statePath, job);
          if (await exists(prosePath)) {
            log("Using existing notes.md (resume).");
            markStage(job, "API", "done", "resume");
            tracker.set(1);
            await saveJobState(statePath, job);
            break;
          }
          const mp = await readMasterpack(masterpackJsonPath);
          const text = await readFile(masterpackTxtPath, "utf8");
          log("Calling the API once to format the masterpack...");
          const result = await formatMasterpack({
            config,
            masterpack: mp,
            text,
            depth,
            targetLang,
            force: options.force,
            onRetry: (attempt, waitMs, reason) =>
              log(`API retry ${attempt} in ${Math.round(waitMs / 1000)}s (${reason})`),
          });
          await writeFile(prosePath, `${result.prose}\n`, "utf8");
          job.artifacts.pdf = undefined;
          markStage(job, "API", "done", `${result.tokens} tokens, ${result.provider}`);
          log(`API returned ${result.prose.length.toLocaleString()} chars.`);
          tracker.set(1);
          await saveJobState(statePath, job);
          break;
        }
        case "PDF": {
          tracker.begin("PDF");
          markStage(job, "PDF", "running");
          await saveJobState(statePath, job);
          const mp = await readMasterpack(masterpackJsonPath);
          const prose = (await exists(prosePath)) ? await readFile(prosePath, "utf8") : undefined;
          await mkdir(jobDir, { recursive: true });
          await renderMasterpackPdf({
            masterpack: mp,
            channel: ctx.video?.channel ?? "",
            prose,
            outPath: pdfPath,
          });
          job.artifacts.pdf = pdfPath;
          markStage(job, "PDF", "done", pdfPath);
          log(`PDF written to ${pdfPath}`);
          tracker.set(1);
          await saveJobState(statePath, job);
          break;
        }
      }
    } catch (error) {
      markStage(job, stage, "failed", error instanceof Error ? error.message : String(error));
      job.status = "failed";
      job.error = error instanceof Error ? error.message : String(error);
      await saveJobState(statePath, job);
      throw error;
    }
  }

  tracker.finish();
  return finalise();

  async function finalise(): Promise<PipelineResult> {
    job.status = "done";
    job.currentStage = null;
    await saveJobState(statePath, job);
    const prose = (await exists(prosePath)) ? await readFile(prosePath, "utf8") : undefined;
    return {
      job,
      jobDir,
      masterpackPath: masterpackJsonPath,
      masterpackTextPath: masterpackTxtPath,
      prosePath: prose ? prosePath : undefined,
      pdfPath: job.artifacts.pdf,
      prose,
      notes,
    };
  }
}

export { masterpackToText };
