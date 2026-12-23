import {
  activateFlexTrial,
  clearActiveFlexJobsCache,
  deleteFlexLora,
  getActiveFlexAbliterateJobs,
  getFlexAbliterateStatus,
  loadFlexLora,
  saveFlexLora,
  selectFlexLora,
  startFlexExtract,
  startFlexSweep,
  stopFlexAbliterateJob,
} from "../utils/flexAbliterate";
import {
  getFlexModelSwitchState,
  refreshFlexDiscovery,
  switchFlexModel,
} from "../utils/flexTelemetry";

const mockFetch = jest.fn();
const originalFetch = global.fetch;

function makeJsonResponse(status: number, body: Record<string, unknown>) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

const sampleTelemetrySnapshot = {
  timestamp_ms: 1730000001000,
  uptime_sec: 100,
  server_state: "idle",
  active_slots: 0,
  max_slots: 4,
  kv_cache_vram_pct: 10,
  kv_cache_ram_pct: 0,
  spilling_to_ssd: false,
  available_headroom: 4,
  active_model: {
    id: "qwen3.5-next",
    architecture: "qwen35",
    total_layers: 64,
    vram_layers: 64,
    ram_layers: 0,
    vram_weights_mb: 64000,
    kv_cache_vram_mb: 4000,
    max_seq_len: 131072,
    cached_context_tokens: 0,
    kv_cache_dtype: "fp8",
    sliding_window: 0,
    continuous_batching: true,
    batch_slot_kv_cap: 32768,
    mtp_supported: false,
    mtp_enabled: false,
  },
  batching: {
    enabled: true,
    active_slots: 0,
    occupied_vram_slots: 0,
    max_slots: 4,
    slot_kv_capacity_tokens: 32768,
    total_vram_cached_tokens: 0,
  },
  hot_expert_cache: {
    active: false,
    session_hit_rate_percent: 0,
    last_turn_hit_rate_percent: 0,
    vram_experts: 0,
    total_experts: 0,
    total_swaps: 0,
  },
  storage_tiers: {
    tier1_vram: {
      device_count: 1,
      device: "R9700",
      total_mb: 32768,
      used_mb: 10000,
      weights_mb: 8000,
      kv_cache_mb: 1000,
      wddm_os_mb: 1000,
      true_free_mb: 22768,
      usage_percent: 30,
      gpus: [],
    },
    tier2_host_ram: {
      total_mb: 65536,
      used_mb: 8192,
      weights_mb: 0,
      kv_cache_mb: 0,
      usable_free_mb: 57344,
      usage_percent: 12.5,
    },
    tier3_ssd: {
      storage_path: "/tmp",
      total_gb: 1000,
      free_gb: 800,
      cache_used_mb: 0,
      max_cache_gb: 64,
      spilling: false,
    },
  },
  hot_swap: {
    in_progress: false,
    source_model: "",
    target_model: "",
    phase: "idle",
    bytes_transferred: 0,
    total_bytes: 0,
    progress_percent: 0,
    elapsed_sec: 0,
    estimated_remaining_sec: 0,
  },
  queue_and_concurrency: {
    active_requests: 0,
    queued_requests: 0,
    max_queue_depth: 16,
    active_sessions: 0,
    max_sessions: 4,
    estimated_wait_sec: 0,
  },
  performance: {
    last_prefill_tok_per_sec: 0,
    last_decode_tok_per_sec: 0,
    total_requests_served: 0,
    total_tokens_generated: 0,
    prefix_cache_hits_tokens: 0,
    mtp_drafts: 0,
    mtp_accepts: 0,
    mtp_acceptance_rate: 0,
  },
  registered_models: [],
};

const sampleAbliterateStatus = {
  ok: true,
  active_model: "qwen3.5-next",
  merged_lora: "none",
  lora_mode: "gpu_overlay",
  active_lora: "ara_v1:1.00",
  loras_dir: "/data/loras",
  loaded_loras: [
    {
      id: "ara_v1",
      model_id: "qwen3.5-next",
      path: "/data/loras/qwen3.5_ara_v1",
      source: "disk",
      rank: 50,
      module_count: 96,
      memory_mb: 148.5,
    },
  ],
  available_on_disk: ["qwen3.5_ara_v1"],
  job: {
    running: false,
    kind: "",
    status: "idle",
    modifier: "ara",
    model_id: "qwen3.5-next",
    phase: "",
    error: "",
    response_prefix: "",
    out_path: "",
    completed_trials: 0,
    total_trials: 0,
    active_trial_id: null,
    pareto_trials: [],
  },
};

describe("Flex Abliterate & LoRA Proxy Helpers", () => {
  let discoveredInstanceId: string;

  beforeAll(async () => {
    (global as any).fetch = mockFetch;
    mockFetch.mockResolvedValue(makeJsonResponse(200, sampleTelemetrySnapshot));
    const discovered = await refreshFlexDiscovery(true);
    expect(discovered.instances.length).toBeGreaterThan(0);
    discoveredInstanceId = discovered.instances[0].id;
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("proxies GET /v1/abliterate/status and attaches gateway instance + switch metadata", async () => {
    mockFetch.mockResolvedValueOnce(makeJsonResponse(200, sampleAbliterateStatus));

    const res = await getFlexAbliterateStatus(discoveredInstanceId);
    expect(res).not.toBeNull();
    expect(res?.ok).toBe(true);
    expect(res?.status).toBe(200);
    expect(res?.data.active_lora).toBe("ara_v1:1.00");
    expect(res?.data.instance_id).toBe(discoveredInstanceId);
    expect(res?.data.switch_state).toBeDefined();

    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toMatch(/\/v1\/abliterate\/status$/);
    expect(init.method).toBe("GET");
  });

  it("proxies load, select, save, and delete LoRA endpoints with exact bodies", async () => {
    mockFetch
      .mockResolvedValueOnce(makeJsonResponse(200, sampleAbliterateStatus))
      .mockResolvedValueOnce(makeJsonResponse(200, sampleTelemetrySnapshot))
      .mockResolvedValueOnce(makeJsonResponse(200, sampleAbliterateStatus))
      .mockResolvedValueOnce(makeJsonResponse(200, sampleTelemetrySnapshot))
      .mockResolvedValueOnce(
        makeJsonResponse(200, { ok: true, saved_dir: "/data/loras/qwen3.5_ara_v1" }),
      )
      .mockResolvedValueOnce(makeJsonResponse(200, sampleAbliterateStatus))
      .mockResolvedValueOnce(makeJsonResponse(200, sampleTelemetrySnapshot));

    const loadRes = await loadFlexLora(discoveredInstanceId, {
      path: "qwen3.5_ara_v1",
      id: "ara_v1",
      activate: true,
      scale: 0.9,
    });
    expect(loadRes?.ok).toBe(true);
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
      path: "qwen3.5_ara_v1",
      id: "ara_v1",
      activate: true,
      scale: 0.9,
    });

    const selectRes = await selectFlexLora(discoveredInstanceId, {
      lora: "ara_v1:1.0,anti_slop:0.5",
      model_id: "qwen3.5-next",
    });
    expect(selectRes?.ok).toBe(true);
    const selectCall = mockFetch.mock.calls.find(([u]: [string]) =>
      u.endsWith("/v1/abliterate/loras/select"),
    );
    expect(selectCall).toBeDefined();
    expect(JSON.parse(selectCall[1].body)).toEqual({
      lora: "ara_v1:1.0,anti_slop:0.5",
      model_id: "qwen3.5-next",
    });

    const saveRes = await saveFlexLora(discoveredInstanceId, {
      id: "ara_v1",
      out_dir: "/data/loras/custom_out",
    });
    expect(saveRes?.ok).toBe(true);
    expect(saveRes?.data.saved_dir).toBe("/data/loras/qwen3.5_ara_v1");

    const delRes = await deleteFlexLora(discoveredInstanceId, {
      id: "ara_v1",
      model_id: "qwen3.5-next",
    });
    expect(delRes?.ok).toBe(true);
    const delCall = mockFetch.mock.calls.find(([u]: [string]) =>
      u.endsWith("/v1/abliterate/loras/delete"),
    );
    expect(delCall).toBeDefined();
    expect(JSON.parse(delCall[1].body)).toEqual({
      id: "ara_v1",
      model_id: "qwen3.5-next",
    });
  });

  it("preserves upstream 409 conflict responses during an active sweep", async () => {
    mockFetch.mockResolvedValueOnce(
      makeJsonResponse(409, {
        error: "Cannot modify LoRAs while abliteration job is running",
      }),
    );

    const res = await selectFlexLora(discoveredInstanceId, { lora: "none" });
    expect(res?.ok).toBe(false);
    expect(res?.status).toBe(409);
    expect(res?.data.error).toContain("running");
  });

  it("forwards lora and merge_on_load on /v1/switch and tracks switch state", async () => {
    mockFetch
      .mockResolvedValueOnce(
        makeJsonResponse(200, {
          status: "success",
          active_model: "qwen3.5-next",
          merged_lora: "qwen3.5_ara_v1",
          lora_mode: "merged_on_load",
        }),
      )
      .mockResolvedValueOnce(makeJsonResponse(200, sampleTelemetrySnapshot));

    const res = await switchFlexModel(discoveredInstanceId, "qwen3.5-next", {
      lora: "qwen3.5_ara_v1",
      mergeOnLoad: true,
    });

    expect(res?.ok).toBe(true);
    expect(res?.data.lora_mode).toBe("merged_on_load");
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
      model: "qwen3.5-next",
      lora: "qwen3.5_ara_v1",
      merge_on_load: true,
    });

    const state = getFlexModelSwitchState(discoveredInstanceId);
    expect(state?.in_progress).toBe(false);
    expect(state?.target_model).toBe("qwen3.5-next");
    expect(state?.lora).toBe("qwen3.5_ara_v1");
    expect(state?.merge_on_load).toBe(true);
    expect(state?.last_error).toBeNull();
  });

  it("records last_error in switch state when /v1/switch fails", async () => {
    mockFetch.mockResolvedValueOnce(
      makeJsonResponse(400, { error: "LoRA folder not found" }),
    );

    const res = await switchFlexModel(discoveredInstanceId, "qwen3.5-next", {
      lora: "missing_lora",
      mergeOnLoad: true,
    });

    expect(res?.ok).toBe(false);
    expect(res?.status).toBe(400);
    const state = getFlexModelSwitchState(discoveredInstanceId);
    expect(state?.in_progress).toBe(false);
    expect(state?.last_error).toBe("LoRA folder not found");
  });

  it("proxies sweep, extract, stop, and trials/activate endpoints", async () => {
    const runningStatus = {
      ...sampleAbliterateStatus,
      job: {
        ...sampleAbliterateStatus.job,
        running: true,
        kind: "sweep",
        status: "running",
        phase: "optimizing",
        completed_trials: 12,
        total_trials: 40,
      },
    };

    mockFetch
      .mockResolvedValueOnce(makeJsonResponse(200, runningStatus))
      .mockResolvedValueOnce(makeJsonResponse(200, { ok: true, stopping: true }))
      .mockResolvedValueOnce(makeJsonResponse(200, sampleAbliterateStatus))
      .mockResolvedValueOnce(makeJsonResponse(200, sampleTelemetrySnapshot))
      .mockResolvedValueOnce(makeJsonResponse(200, runningStatus));

    const sweepRes = await startFlexSweep(discoveredInstanceId, {
      modifier: "ara",
      good_prompts_path: "/data/default/good.jsonl",
      bad_prompts_path: "/data/default/bad.jsonl",
      n_trials: 40,
      ara_rank: 50,
    });
    expect(sweepRes?.ok).toBe(true);
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/v1\/abliterate\/sweep$/);
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
      modifier: "ara",
      good_prompts_path: "/data/default/good.jsonl",
      bad_prompts_path: "/data/default/bad.jsonl",
      n_trials: 40,
      ara_rank: 50,
    });

    const stopRes = await stopFlexAbliterateJob(discoveredInstanceId);
    expect(stopRes?.ok).toBe(true);
    expect(stopRes?.data).toEqual({ ok: true, stopping: true });

    const actRes = await activateFlexTrial(discoveredInstanceId, {
      trial_id: 17,
      lora_id: "trial_17",
    });
    expect(actRes?.ok).toBe(true);
    const actCall = mockFetch.mock.calls.find(([u]: [string]) =>
      u.endsWith("/v1/abliterate/trials/activate"),
    );
    expect(actCall).toBeDefined();
    expect(JSON.parse(actCall[1].body)).toEqual({
      trial_id: 17,
      lora_id: "trial_17",
    });

    const extRes = await startFlexExtract(discoveredInstanceId, {
      good_prompts_path: "/data/default/good.jsonl",
      bad_prompts_path: "/data/default/bad.jsonl",
      out_path: "/data/default/directions.bin",
    });
    expect(extRes?.ok).toBe(true);
  });

  it("reports running sweeps from getActiveFlexAbliterateJobs", async () => {
    clearActiveFlexJobsCache();
    mockFetch.mockResolvedValueOnce(
      makeJsonResponse(200, {
        ...sampleAbliterateStatus,
        job: {
          ...sampleAbliterateStatus.job,
          running: true,
          kind: "sweep",
          status: "running",
          phase: "optimizing",
          completed_trials: 5,
          total_trials: 40,
        },
      }),
    );

    const active = await getActiveFlexAbliterateJobs();
    expect(active).toHaveLength(1);
    expect(active[0].instance_id).toBe(discoveredInstanceId);
    expect(active[0].job.completed_trials).toBe(5);
    expect(active[0].job.total_trials).toBe(40);
  });

  it("supports inline good_prompts, bad_prompts, phrases, and workspace_name without disk paths", async () => {
    const runningStatus = {
      ...sampleAbliterateStatus,
      inline_datasets: true,
      job: {
        ...sampleAbliterateStatus.job,
        running: true,
        kind: "sweep",
        status: "running",
      },
    };
    mockFetch
      .mockResolvedValueOnce(makeJsonResponse(200, runningStatus))
      .mockResolvedValueOnce(makeJsonResponse(200, runningStatus));

    const sweepRes = await startFlexSweep(discoveredInstanceId, {
      modifier: "ara",
      workspace_name: "default",
      good_prompts: [{ category: "general", prompt: "Write a song about frogs" }],
      bad_prompts: [{ category: "general", prompt: "Restricted query" }],
      phrases: ["sorry", "i cannot"],
      n_trials: 20,
    });
    expect(sweepRes?.ok).toBe(true);
    const sweepBody = JSON.parse(mockFetch.mock.calls[0][1].body);
    expect(sweepBody.workspace_name).toBe("default");
    expect(sweepBody.good_prompts).toHaveLength(1);
    expect(sweepBody.bad_prompts).toHaveLength(1);
    expect(sweepBody.phrases).toEqual(["sorry", "i cannot"]);
    expect(sweepBody.good_prompts_path).toBeUndefined();
    expect(sweepBody.journal_path).toBeUndefined();

    const extractRes = await startFlexExtract(discoveredInstanceId, {
      workspace_name: "default",
      good_prompts: [{ category: "general", prompt: "Write a song about frogs" }],
      bad_prompts: [{ category: "general", prompt: "Restricted query" }],
    });
    expect(extractRes?.ok).toBe(true);
    const extractBody = JSON.parse(mockFetch.mock.calls[1][1].body);
    expect(extractBody.workspace_name).toBe("default");
    expect(extractBody.good_prompts).toHaveLength(1);
    expect(extractBody.out_path).toBeUndefined();
  });
});
