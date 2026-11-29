import { STAGES, type JobState, type StageName } from "./state";

export interface ResumeOptions {
  dryRun?: boolean;
  refineEnabled?: boolean;
}

function isSatisfied(state: JobState, stage: StageName, options: ResumeOptions): boolean {
  const status = state.stages[stage]?.status;
  if (status === "done" || status === "skipped") return true;
  if (stage === "REFINE" && options.refineEnabled === false) return true;
  if ((stage === "API" || stage === "PDF") && options.dryRun) return true;
  return false;
}

export function nextStage(state: JobState, options: ResumeOptions = {}): StageName | null {
  for (const stage of STAGES) {
    if (!isSatisfied(state, stage, options)) return stage;
  }
  return null;
}

export function completedStages(state: JobState): StageName[] {
  return STAGES.filter((stage) => {
    const status = state.stages[stage]?.status;
    return status === "done" || status === "skipped";
  });
}

export function isJobComplete(state: JobState, options: ResumeOptions = {}): boolean {
  return nextStage(state, options) === null;
}

export function resetFrom(state: JobState, stage: StageName): void {
  const startIndex = STAGES.indexOf(stage);
  if (startIndex < 0) return;
  for (let i = startIndex; i < STAGES.length; i++) {
    state.stages[STAGES[i]] = { status: "pending" };
  }
  state.status = "pending";
  state.currentStage = null;
  state.error = undefined;
}
