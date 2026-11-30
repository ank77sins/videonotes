export type PipelineStage =
  | "FETCH"
  | "SCRUB"
  | "EMBED"
  | "SEGMENT"
  | "REFINE"
  | "EMIT"
  | "API"
  | "PDF"
  | "CONFIG"
  | "CLI";

export function formatStageError(
  stage: PipelineStage,
  what: string,
  why: string,
  action: string,
): string {
  return `[${stage}] ${what}: ${why} → ${action}`;
}

export function stageError(
  stage: PipelineStage,
  what: string,
  why: string,
  action: string,
): Error {
  return new Error(formatStageError(stage, what, why, action));
}
