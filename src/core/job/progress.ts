import { STAGES, type StageName } from "./state";

export const STAGE_WEIGHTS: Record<StageName, number> = {
  FETCH: 12,
  SCRUB: 3,
  EMBED: 22,
  SEGMENT: 15,
  REFINE: 10,
  EMIT: 3,
  API: 30,
  PDF: 5,
};

const MAX_JUMP = 5;

export interface ProgressInfo {
  stage: StageName;
  stageFraction: number;
  overallPct: number;
  elapsedSeconds: number;
  etaSeconds: number | null;
}

export interface ProgressTrackerOptions {
  onUpdate?: (info: ProgressInfo) => void;
  maxJump?: number;
  now?: () => number;
}

function stageBase(stage: StageName): number {
  let base = 0;
  for (const name of STAGES) {
    if (name === stage) break;
    base += STAGE_WEIGHTS[name];
  }
  return base;
}

export class ProgressTracker {
  private current: StageName | null = null;
  private pct = 0;
  private readonly startTime: number;
  private stageStartTime: number;
  private readonly onUpdate?: (info: ProgressInfo) => void;
  private readonly maxJump: number;
  private readonly now: () => number;

  constructor(options: ProgressTrackerOptions = {}) {
    this.onUpdate = options.onUpdate;
    this.maxJump = options.maxJump ?? MAX_JUMP;
    this.now = options.now ?? Date.now;
    this.startTime = this.now();
    this.stageStartTime = this.startTime;
  }

  begin(stage: StageName): void {
    this.current = stage;
    this.stageStartTime = this.now();
    this.pct = Math.max(this.pct, stageBase(stage));
    this.emit(stage, 0);
  }

  set(fraction: number): void {
    if (!this.current) return;
    const clamped = Math.min(1, Math.max(0, fraction));
    const target = stageBase(this.current) + STAGE_WEIGHTS[this.current] * clamped;
    const capped = Math.min(target, this.pct + this.maxJump);
    this.pct = Math.max(this.pct, capped);
    this.emit(this.current, clamped);
  }

  skip(stage: StageName): void {
    if (!this.current) this.begin(stage);
    this.pct = Math.max(this.pct, stageBase(stage) + STAGE_WEIGHTS[stage]);
    this.emit(stage, 1);
    this.current = null;
  }

  finish(): void {
    this.pct = 100;
    this.emit(this.current ?? "PDF", 1);
  }

  private emit(stage: StageName, stageFraction: number): void {
    if (!this.onUpdate) return;
    const elapsed = this.now() - this.startTime;
    const elapsedSeconds = Math.round(elapsed / 1000);
    let etaSeconds: number | null = null;
    if (this.pct >= 8 && this.pct < 100 && elapsed > 2000) {
      const perPct = elapsed / this.pct;
      etaSeconds = Math.max(1, Math.round((perPct * (100 - this.pct)) / 1000));
    }
    this.onUpdate({
      stage,
      stageFraction,
      overallPct: Math.round(this.pct * 10) / 10,
      elapsedSeconds,
      etaSeconds,
    });
  }
}

export function formatEta(seconds: number | null): string {
  if (seconds === null) return "estimating...";
  if (seconds < 60) return `${seconds}s left`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}m ${rest.toString().padStart(2, "0")}s left`;
}
