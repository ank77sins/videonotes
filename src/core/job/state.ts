import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Depth } from "../types";

export const STAGES = [
  "FETCH",
  "SCRUB",
  "EMBED",
  "SEGMENT",
  "REFINE",
  "EMIT",
  "API",
  "PDF",
] as const;

export type StageName = (typeof STAGES)[number];

export type StageStatus = "pending" | "running" | "done" | "skipped" | "failed";

export interface StageState {
  status: StageStatus;
  startedAt?: string;
  finishedAt?: string;
  detail?: string;
}

export type JobStatus = "pending" | "running" | "done" | "failed";

export interface JobArtifacts {
  masterpackJson?: string;
  masterpackTxt?: string;
  pdf?: string;
}

export interface ChunkState {
  index: number;
  start: number;
  end: number;
  status: "pending" | "done" | "failed";
  prosePath?: string;
  apiTokens?: number;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  apiCallMade?: boolean;
  apiCalls?: number;
  translationRetried?: boolean;
  error?: string;
}

export interface JobState {
  version: 1;
  videoId: string;
  url: string;
  depth: Depth;
  targetLang: string;
  createdAt: string;
  updatedAt: string;
  status: JobStatus;
  currentStage: StageName | null;
  stages: Record<StageName, StageState>;
  artifacts: JobArtifacts;
  chunks?: ChunkState[];
  languageMismatch?: boolean;
  translationFailed?: boolean;
  error?: string;
}

export function createJobState(input: {
  videoId: string;
  url: string;
  depth: Depth;
  targetLang: string;
}): JobState {
  const now = new Date().toISOString();
  const stages = {} as Record<StageName, StageState>;
  for (const stage of STAGES) stages[stage] = { status: "pending" };
  return {
    version: 1,
    videoId: input.videoId,
    url: input.url,
    depth: input.depth,
    targetLang: input.targetLang,
    createdAt: now,
    updatedAt: now,
    status: "pending",
    currentStage: null,
    stages,
    artifacts: {},
  };
}

export function jobStatePath(jobsDir: string, videoId: string, depth: Depth): string {
  return join(jobsDir, `${videoId}-${depth}.json`);
}

export async function saveJobState(path: string, state: JobState): Promise<void> {
  state.updatedAt = new Date().toISOString();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(state, null, 2)}\n`, "utf8");
}

export async function loadJobState(path: string): Promise<JobState | null> {
  try {
    const raw = await readFile(path, "utf8");
    const parsed = JSON.parse(raw) as JobState;
    if (parsed.version !== 1 || !parsed.stages) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function markStage(
  state: JobState,
  stage: StageName,
  status: StageStatus,
  detail?: string,
): void {
  const now = new Date().toISOString();
  const entry = state.stages[stage] ?? { status: "pending" };
  if (status === "running" && !entry.startedAt) entry.startedAt = now;
  if (status === "done" || status === "skipped" || status === "failed") entry.finishedAt = now;
  entry.status = status;
  if (detail !== undefined) entry.detail = detail;
  state.stages[stage] = entry;
  state.currentStage = status === "running" ? stage : state.currentStage;
}
