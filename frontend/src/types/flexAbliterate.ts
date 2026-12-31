export type FlexLoraMode = "none" | "gpu_overlay" | "merged_on_load" | string;

export type FlexLoraSource =
  | "disk"
  | "ara_trial"
  | "abliteration_trial"
  | string;

export type FlexAbliterateJobKind = "" | "sweep" | "extract" | string;

export type FlexAbliterateJobStatus =
  | "idle"
  | "running"
  | "completed"
  | "stopped"
  | "error"
  | string;

export type FlexAbliterateJobPhase =
  | ""
  | "calibrating"
  | "capturing_ara_io"
  | "optimizing"
  | "extracting"
  | "completed"
  | "stopped"
  | "done"
  | "error"
  | string;

export interface FlexLoadedLora {
  id: string;
  model_id: string;
  path: string;
  source: FlexLoraSource;
  rank: number;
  module_count: number;
  memory_mb: number;
}

export interface FlexParetoTrial {
  trial_id: number;
  objectives: Record<string, number>;
  params: Record<string, number>;
}

export interface FlexAbliterateJob {
  running: boolean;
  kind: FlexAbliterateJobKind;
  status: FlexAbliterateJobStatus;
  modifier: string;
  model_id: string;
  phase: FlexAbliterateJobPhase;
  error: string;
  response_prefix: string;
  out_path: string;
  completed_trials: number;
  total_trials: number;
  active_trial_id: number | null;
  started_at_ms?: number | null;
  pareto_trials: FlexParetoTrial[];
}

export interface FlexModelSwitchState {
  in_progress: boolean;
  target_model: string | null;
  lora: string | null;
  merge_on_load: boolean;
  started_at_ms: number | null;
  finished_at_ms: number | null;
  last_error: string | null;
  last_result: Record<string, unknown> | null;
}

export interface FlexSavedSweepSnapshot {
  saved_at: string;
  instance_id: string;
  model_id: string;
  job: FlexAbliterateJob;
}

export interface FlexAbliterateStatus {
  ok: boolean;
  inline_datasets?: boolean;
  active_model: string;
  merged_lora: string;
  lora_mode: FlexLoraMode;
  active_lora: string;
  loras_dir: string;
  loaded_loras: FlexLoadedLora[];
  available_on_disk: string[];
  job: FlexAbliterateJob;
  instance_id?: string;
  switch_state?: FlexModelSwitchState | null;
  last_saved_sweep?: FlexSavedSweepSnapshot | null;
}

export interface FlexActiveSweepSummary {
  instance_id: string;
  instance_label: string;
  active_model: string;
  job: FlexAbliterateJob;
}
