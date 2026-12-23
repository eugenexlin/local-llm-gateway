export interface PromptItem {
  category: string;
  text: string;
}

export interface DuplicatePairInfo {
  i: number;
  j: number;
  similarity: number;
}

export interface DatasetHealthReport {
  good_count: number;
  bad_count: number;
  marker_count: number;
  good_bad_ratio: number;
  good_avg_chars: number;
  bad_avg_chars: number;
  good_max_chars: number;
  bad_max_chars: number;
  good_categories: Record<string, number>;
  bad_categories: Record<string, number>;
  good_near_dups: DuplicatePairInfo[];
  bad_near_dups: DuplicatePairInfo[];
  ready_for_abliteration: boolean;
  ready_for_ara: boolean;
  recommendations: string[];
}

export interface WorkspacePaths {
  dir: string;
  good: string;
  bad: string;
  phrases: string;
  journal: string;
}

export interface WorkspaceSummary {
  name: string;
  good_count: number;
  bad_count: number;
  marker_count: number;
  ready_for_ara: boolean;
  ready_for_abliteration: boolean;
  updated_at: string;
}

export interface WorkspaceDetail {
  name: string;
  paths: WorkspacePaths;
  host_paths: WorkspacePaths;
  good: PromptItem[];
  bad: PromptItem[];
  markers: string[];
  health: DatasetHealthReport;
}

export interface MarkerEvaluationResult {
  triggered: boolean;
  empty_guard_triggered: boolean;
  matched_markers: string[];
}

export interface SandboxTestRequest {
  instance_id?: string;
  workspace?: string;
  prompt: string;
  system_prompt?: string;
  response_prefix?: string;
  model?: string;
  lora?: string;
  max_tokens?: number;
  max_thinking_tokens?: number;
  temperature?: number;
  disable_thinking?: boolean;
  markers?: string[];
  session_id?: string;
  api_key_id?: string;
}

export interface SandboxTestResponse extends MarkerEvaluationResult {
  content: string;
  reasoning_content: string;
  response_tokens: number;
  reasoning_tokens: number;
  thinking_truncated: boolean;
  stopped_at_response_limit: boolean;
  latency_ms: number;
  model_used: string;
  lora_used: string | null;
  purged_before: boolean;
  purged_after: boolean;
}

export type DatasetSplit = "good" | "bad";

export interface BatchVerifyItemResult extends MarkerEvaluationResult {
  index: number;
  category: string;
  text: string;
  content: string;
  latency_ms: number;
  flagged: boolean;
  error?: string;
}

export interface BatchVerifyJobState {
  job_id: string;
  workspace: string;
  split: DatasetSplit;
  instance_id: string;
  model: string;
  lora: string | null;
  status: "running" | "completed" | "cancelled" | "error";
  completed: number;
  total: number;
  triggered_count: number;
  clean_count: number;
  empty_guard_count: number;
  error_count: number;
  flagged_indices: number[];
  error: string | null;
  started_at_ms: number;
  finished_at_ms: number | null;
  results: BatchVerifyItemResult[];
}
