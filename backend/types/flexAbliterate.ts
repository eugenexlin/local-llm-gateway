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
}

export interface FlexModelSwitchOptions {
  lora?: string;
  mergeOnLoad?: boolean;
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

export interface FlexAbliterateStatusWithGateway extends FlexAbliterateStatus {
  instance_id: string;
  switch_state: FlexModelSwitchState | null;
  last_saved_sweep?: FlexSavedSweepSnapshot | null;
}

export interface FlexLoraLoadRequest {
  id?: string;
  path: string;
  model_id?: string;
  activate?: boolean;
  scale?: number;
}

export interface FlexLoraSelectRequest {
  lora: string;
  model_id?: string;
  scale?: number;
}

export interface FlexLoraSaveRequest {
  id?: string;
  out_dir?: string;
  model_id?: string;
}

export interface FlexLoraDeleteRequest {
  id: string;
  model_id?: string;
}

export interface FlexInlinePromptItem {
  category?: string;
  prompt: string;
}

export interface FlexSweepRequest {
  modifier?: "ara" | "abliteration" | string;
  workspace_name?: string;
  good_prompts?: Array<FlexInlinePromptItem | string>;
  bad_prompts?: Array<FlexInlinePromptItem | string>;
  phrases?: string[];
  good_prompts_path?: string;
  bad_prompts_path?: string;
  phrases_path?: string;
  journal_path?: string;
  resume?: boolean;

  n_trials?: number;
  n_startup_trials?: number;
  max_good?: number;
  max_bad?: number;
  max_tokens?: number;
  seed?: number;

  ara_rank?: number;
  ara_steps?: number;
  ara_max_iter?: number;
  ara_preserve_row_norms?: boolean;

  auto_prefix?: boolean;
  response_prefix?: string;
  disable_thinking?: boolean;
  use_response_length?: boolean;
  disable_kl?: boolean;

  good_system?: string;
  bad_system?: string;
  good_prefix?: string;
  bad_prefix?: string;

  directions_path?: string;
  row_norm_mode?: string;
  lora_rank?: number;
}

export interface FlexExtractRequest {
  workspace_name?: string;
  good_prompts?: Array<FlexInlinePromptItem | string>;
  bad_prompts?: Array<FlexInlinePromptItem | string>;
  good_prompts_path?: string;
  bad_prompts_path?: string;
  out_path?: string;
  winsorize?: number;
  max_prompts?: number;
  auto_prefix?: boolean;
  response_prefix?: string;
  projected?: boolean;
  disable_thinking?: boolean;
}

export interface FlexActivateTrialRequest {
  trial_id: number;
  lora_id?: string;
}

export interface FlexActiveSweepSummary {
  instance_id: string;
  instance_label: string;
  active_model: string;
  job: FlexAbliterateJob;
}
