export interface FlexGpuTelemetry {
  index: number;
  name: string;
  arch: string;
  total_mb: number;
  used_mb: number;
  true_free_mb: number;
  usage_percent: number;
}

export interface FlexActiveModel {
  id: string;
  type?: "chat" | "image" | "video" | string;
  architecture: string;
  total_layers: number;
  vram_layers: number;
  ram_layers: number;
  vram_weights_mb: number;
  kv_cache_vram_mb: number;
  max_seq_len: number;
  cached_context_tokens: number;
  kv_cache_dtype: string;
  sliding_window: number;
  continuous_batching: boolean;
  batch_slot_kv_cap: number;
  mtp_supported: boolean;
  mtp_enabled: boolean;
}

export interface FlexBatching {
  enabled: boolean;
  active_slots: number;
  occupied_vram_slots: number;
  max_slots: number;
  slot_kv_capacity_tokens: number;
  total_vram_cached_tokens: number;
}

export interface FlexHotExpertCache {
  active: boolean;
  session_hit_rate_percent: number;
  last_turn_hit_rate_percent: number;
  vram_experts: number;
  total_experts: number;
  total_swaps: number;
}

export interface FlexParkedModelKv {
  model_id: string;
  architecture: string;
  sessions: number;
  cached_tokens: number;
  ram_mb: number;
  ssd_mb: number;
  parked_sec: number;
}

export interface FlexParkedKvCaches {
  model_count: number;
  total_sessions: number;
  total_tokens: number;
  total_ram_mb: number;
  total_ssd_mb: number;
  models: FlexParkedModelKv[];
}

export interface FlexImageGenerationStage {
  key: string;
  label: string;
  progress_percent: number;
}

export interface FlexImageGenerationProgress {
  active: boolean;
  /** Current raw stage key (e.g. "denoise"); kept for backwards compatibility. */
  stage: string;
  /** Human-friendly label for the currently-active stage (e.g. "Denoise"). */
  stage_label?: string;
  /** Per-stage completion, 0-100, relative to the current stage only. */
  stage_progress_percent?: number;
  /** Ordered list of all pipeline stages with their individual progress. */
  stages?: FlexImageGenerationStage[];
  /** Overall end-to-end progress across all pipeline stages, 0-100. */
  progress_percent?: number;
  /** Server-derived ETA in seconds, when available. */
  estimated_remaining_sec?: number;
  current_step: number;
  total_steps: number;
  width: number;
  height: number;
}

export interface FlexRawJob {
  queue_pos: number;
  request_id: string;
  kind: "chat" | "image" | "video" | string;
  model: string;
  state: "queued" | "swapping" | "running" | "cancelling" | string;
  elapsed_sec: number;
}

export interface SanitizedOwnFlexJob {
  queue_pos: number;
  is_mine: true;
  cancellable: boolean;
  request_id: string;
  kind: "chat" | "image" | "video" | string;
  model: string;
  state: "queued" | "swapping" | "running" | "cancelling" | string;
  elapsed_sec: number;
  api_key_name: string | null;
  source: "api" | "web";
}

export interface SanitizedOtherFlexJob {
  queue_pos: number;
  is_mine: false;
  cancellable: false;
  state: "busy";
}

export type SanitizedFlexJob = SanitizedOwnFlexJob | SanitizedOtherFlexJob;

export interface FlexStorageTiers {
  tier1_vram: {
    device_count: number;
    device: string;
    total_mb: number;
    used_mb: number;
    weights_mb: number;
    kv_cache_mb: number;
    wddm_os_mb: number;
    true_free_mb: number;
    usage_percent: number;
    gpus: FlexGpuTelemetry[];
  };
  tier2_host_ram: {
    total_mb: number;
    used_mb: number;
    weights_mb: number;
    kv_cache_mb: number;
    active_kv_cache_mb?: number;
    parked_kv_cache_mb?: number;
    usable_free_mb: number;
    usage_percent: number;
  };
  tier3_ssd: {
    storage_path: string;
    total_gb: number;
    free_gb: number;
    cache_used_mb: number;
    parked_cache_mb?: number;
    max_cache_gb: number;
    spilling: boolean;
  };
}

export interface FlexHotSwap {
  in_progress: boolean;
  source_model: string;
  target_model: string;
  phase: string;
  bytes_transferred: number;
  total_bytes: number;
  progress_percent: number;
  elapsed_sec: number;
  estimated_remaining_sec: number;
}

export interface FlexQueueConcurrency {
  active_requests: number;
  queued_requests: number;
  max_queue_depth: number;
  active_sessions: number;
  max_sessions: number;
  estimated_wait_sec: number;
}

export interface FlexPerformance {
  last_prefill_tok_per_sec: number;
  last_decode_tok_per_sec: number;
  total_requests_served: number;
  total_tokens_generated: number;
  prefix_cache_hits_tokens: number;
  mtp_drafts: number;
  mtp_accepts: number;
  mtp_acceptance_rate: number;
}

export interface FlexRegisteredModel {
  id: string;
  type?: "chat" | "image" | "video" | string;
  path: string;
  architecture: string;
  format: string;
  size_mb: number;
  is_active: boolean;
  status: string;
  parked_sessions?: number;
  parked_tokens?: number;
  parked_kv_ram_mb?: number;
  parked_kv_ssd_mb?: number;
}

export interface FlexVisionToolEntry {
  available: boolean;
  model?: string;
  max_output_dim?: number;
  shadow_aware?: boolean;
  reason?: string;
}

export interface FlexVisionTools {
  inpaint_crop_stitch?: FlexVisionToolEntry;
  magic_eraser?: FlexVisionToolEntry;
  segment?: FlexVisionToolEntry;
  cutout?: FlexVisionToolEntry;
}

export interface FlexTelemetrySnapshot {
  timestamp_ms: number;
  uptime_sec: number;
  server_state: "idle" | "generating" | "swapping" | "loading" | string;
  active_slots: number;
  max_slots: number;
  kv_cache_vram_pct: number;
  kv_cache_ram_pct: number;
  spilling_to_ssd: boolean;
  available_headroom: number;
  active_model: FlexActiveModel;
  batching: FlexBatching;
  hot_expert_cache: FlexHotExpertCache;
  storage_tiers: FlexStorageTiers;
  parked_kv_caches?: FlexParkedKvCaches;
  hot_swap: FlexHotSwap;
  image_generation?: FlexImageGenerationProgress;
  queue_and_concurrency: FlexQueueConcurrency;
  jobs?: FlexRawJob[];
  vision_tools?: FlexVisionTools;
  performance: FlexPerformance;
  registered_models: FlexRegisteredModel[];
}

export interface SanitizedFlexTelemetrySnapshot
  extends Omit<FlexTelemetrySnapshot, "jobs"> {
  jobs: SanitizedFlexJob[];
}

export interface FlexJobStatusResponse {
  instanceId: string | null;
  instanceLabel: string | null;
  online: boolean;
  serverState: string | null;
  activeModel: string | null;
  activeModelType: string | null;
  job: SanitizedOwnFlexJob | null;
  queueLength: number;
  aheadCount: number;
  estimatedWaitSec: number;
  hotSwap: FlexHotSwap | null;
  imageGeneration: FlexImageGenerationProgress | null;
}

export interface FlexHistoryPoint {
  timestamp_ms: number;
  vram_usage_pct: number;
  vram_weights_mb: number;
  vram_kv_mb: number;
  vram_used_mb: number;
  vram_total_mb: number;
  kv_cache_vram_pct: number;
  kv_cache_ram_pct: number;
  ram_usage_pct: number;
  active_slots: number;
  queued_requests: number;
  last_decode_tok_per_sec: number;
  last_prefill_tok_per_sec: number;
  hot_expert_hit_rate: number;
  mtp_acceptance_rate: number;
}

export interface FlexInstanceInfo {
  id: string;
  label: string;
  serverName: string;
  baseUrl: string;
  telemetryUrl: string;
  purgeUrl: string;
  switchUrl: string;
  models: string[];
  online: boolean;
  serverState: string | null;
  activeModel: string | null;
  lastSeen: string | null;
  lastError: string | null;
}
