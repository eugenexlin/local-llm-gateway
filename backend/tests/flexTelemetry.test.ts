import {
  buildCandidateEndpoints,
  buildSwitchModelPayload,
  cancelFlexJobForUser,
  isValidFlexTelemetryPayload,
  normalizeBaseUrl,
  sanitizeJobsForUser,
  sanitizeSnapshotForUser,
  snapshotToHistoryPoint,
} from "../utils/flexTelemetry";
import {
  clearRequestRegistry,
  registerRequest,
} from "../utils/requestRegistry";
import { ServerConfig } from "../config";
import { FlexRawJob, FlexTelemetrySnapshot } from "../types/flexTelemetry";

function createSampleSnapshot(
  overrides: Partial<FlexTelemetrySnapshot> = {},
): FlexTelemetrySnapshot {
  return {
    timestamp_ms: 1730000001000,
    uptime_sec: 420.5,
    server_state: "idle",
    active_slots: 2,
    max_slots: 8,
    kv_cache_vram_pct: 34.5,
    kv_cache_ram_pct: 4.2,
    spilling_to_ssd: false,
    available_headroom: 6,
    active_model: {
      id: "Qwen3.8-Flash-Next",
      architecture: "qwen35",
      total_layers: 64,
      vram_layers: 64,
      ram_layers: 0,
      vram_weights_mb: 72000,
      kv_cache_vram_mb: 12000,
      max_seq_len: 262144,
      cached_context_tokens: 16384,
      kv_cache_dtype: "fp8",
      sliding_window: 0,
      continuous_batching: true,
      batch_slot_kv_cap: 32768,
      mtp_supported: true,
      mtp_enabled: true,
    },
    batching: {
      enabled: true,
      active_slots: 2,
      occupied_vram_slots: 3,
      max_slots: 8,
      slot_kv_capacity_tokens: 32768,
      total_vram_cached_tokens: 48000,
    },
    hot_expert_cache: {
      active: true,
      session_hit_rate_percent: 94.2,
      last_turn_hit_rate_percent: 97.5,
      vram_experts: 64,
      total_experts: 128,
      total_swaps: 14,
    },
    storage_tiers: {
      tier1_vram: {
        device_count: 4,
        device: "AMD Radeon AI PRO R9700",
        total_mb: 131072,
        used_mb: 88000,
        weights_mb: 72000,
        kv_cache_mb: 12000,
        wddm_os_mb: 4000,
        true_free_mb: 43072,
        usage_percent: 67.14,
        gpus: [
          {
            index: 0,
            name: "AMD Radeon AI PRO R9700",
            arch: "gfx1201",
            total_mb: 32768,
            used_mb: 22000,
            true_free_mb: 10768,
            usage_percent: 67.14,
          },
        ],
      },
      tier2_host_ram: {
        total_mb: 131072,
        used_mb: 24576,
        weights_mb: 0,
        kv_cache_mb: 5500,
        usable_free_mb: 106496,
        usage_percent: 18.75,
      },
      tier3_ssd: {
        storage_path: "/mnt/nvme/flex-cache",
        total_gb: 2000,
        free_gb: 1400,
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
      active_requests: 2,
      queued_requests: 0,
      max_queue_depth: 16,
      active_sessions: 3,
      max_sessions: 8,
      estimated_wait_sec: 0,
    },
    performance: {
      last_prefill_tok_per_sec: 1450.2,
      last_decode_tok_per_sec: 95.4,
      total_requests_served: 42,
      total_tokens_generated: 128000,
      prefix_cache_hits_tokens: 96000,
      mtp_drafts: 1000,
      mtp_accepts: 740,
      mtp_acceptance_rate: 0.74,
    },
    registered_models: [
      {
        id: "Qwen3.8-Flash-Next",
        path: "/models/qwen",
        architecture: "qwen35",
        format: "Safetensors",
        size_mb: 72000,
        is_active: true,
        status: "loaded",
      },
    ],
    ...overrides,
  };
}

describe("Flex Telemetry Helpers", () => {
  describe("normalizeBaseUrl", () => {
    it("normalizes URLs ending with /v1 and trailing slashes", () => {
      const a = normalizeBaseUrl("http://gin:8080/v1/");
      expect(a).toEqual({
        baseUrl: "http://gin:8080/v1",
        telemetryUrl: "http://gin:8080/v1/telemetry",
        purgeUrl: "http://gin:8080/v1/cache/purge",
        switchUrl: "http://gin:8080/v1/switch",
        jobsBaseUrl: "http://gin:8080/v1/jobs",
        abliterateBaseUrl: "http://gin:8080/v1/abliterate",
        hostPort: "gin:8080",
      });
    });

    it("appends /v1 when bare host URL is configured", () => {
      const b = normalizeBaseUrl("http://gin:8080");
      expect(b).toEqual({
        baseUrl: "http://gin:8080",
        telemetryUrl: "http://gin:8080/v1/telemetry",
        purgeUrl: "http://gin:8080/v1/cache/purge",
        switchUrl: "http://gin:8080/v1/switch",
        jobsBaseUrl: "http://gin:8080/v1/jobs",
        abliterateBaseUrl: "http://gin:8080/v1/abliterate",
        hostPort: "gin:8080",
      });
    });

    it("returns null for malformed URLs", () => {
      expect(normalizeBaseUrl("not-a-url")).toBeNull();
    });
  });

  describe("buildCandidateEndpoints", () => {
    it("deduplicates multiple models pointing to the same instance URL while keeping distinct ports separate", () => {
      const servers: ServerConfig[] = [
        {
          name: "gin",
          baseUrl: "http://gin:3000",
          models: [
            { name: "Qwen3.8-Flash-Next", url: "http://gin:8080/v1" },
            { name: "GLM-5", url: "http://gin:8080/v1/" },
            { name: "Llama-Sidecar", url: "http://gin:8081/v1" },
          ],
        },
        {
          name: "Local",
          baseUrl: null,
          models: [{ name: "default", url: "http://localhost:8080/v1" }],
        },
      ];

      const candidates = buildCandidateEndpoints(servers);
      expect(candidates).toHaveLength(3);

      const ginPrimary = candidates.find(
        (c) => c.baseUrl === "http://gin:8080/v1",
      );
      expect(ginPrimary?.serverName).toBe("gin");
      expect(ginPrimary?.models).toEqual(["Qwen3.8-Flash-Next", "GLM-5"]);
      expect(ginPrimary?.telemetryUrl).toBe("http://gin:8080/v1/telemetry");
      expect(ginPrimary?.purgeUrl).toBe("http://gin:8080/v1/cache/purge");

      const ginSecondary = candidates.find(
        (c) => c.baseUrl === "http://gin:8081/v1",
      );
      expect(ginSecondary?.models).toEqual(["Llama-Sidecar"]);
    });
  });

  describe("isValidFlexTelemetryPayload", () => {
    it("accepts a valid flex-rocm-inference telemetry snapshot", () => {
      expect(isValidFlexTelemetryPayload(createSampleSnapshot())).toBe(true);
    });

    it("rejects non-flex responses such as llama.cpp /health or arbitrary JSON", () => {
      expect(isValidFlexTelemetryPayload(null)).toBe(false);
      expect(isValidFlexTelemetryPayload({ status: "ok" })).toBe(false);
      expect(
        isValidFlexTelemetryPayload({
          server_state: "idle",
          uptime_sec: 10,
        }),
      ).toBe(false);
    });
  });

  describe("snapshotToHistoryPoint", () => {
    it("extracts key metrics for rolling sparkline buffers", () => {
      const snap = createSampleSnapshot();
      const point = snapshotToHistoryPoint(snap);
      expect(point).toEqual({
        timestamp_ms: 1730000001000,
        vram_usage_pct: 67.14,
        vram_weights_mb: 72000,
        vram_kv_mb: 12000,
        vram_used_mb: 88000,
        vram_total_mb: 131072,
        kv_cache_vram_pct: 34.5,
        kv_cache_ram_pct: 4.2,
        ram_usage_pct: 18.75,
        active_slots: 2,
        queued_requests: 0,
        last_decode_tok_per_sec: 95.4,
        last_prefill_tok_per_sec: 1450.2,
        hot_expert_hit_rate: 94.2,
        mtp_acceptance_rate: 0.74,
      });
    });
  });

  describe("privacy-safe job queue filtering & cancellation isolation", () => {
    beforeEach(() => {
      clearRequestRegistry();
    });

    const sampleJobs: FlexRawJob[] = [
      {
        queue_pos: 0,
        request_id: "gw-user-b-secret-job",
        kind: "image",
        model: "flux2-dev",
        state: "running",
        elapsed_sec: 12.4,
      },
      {
        queue_pos: 1,
        request_id: "gw-user-a-api-job",
        kind: "chat",
        model: "Qwen3.8-Flash-Next",
        state: "queued",
        elapsed_sec: 3.1,
      },
      {
        queue_pos: 2,
        request_id: "req-untracked-external",
        kind: "chat",
        model: "GLM-5",
        state: "queued",
        elapsed_sec: 1.0,
      },
      {
        queue_pos: 3,
        request_id: "gw-user-a-cancelling",
        kind: "image",
        model: "flux2-dev",
        state: "cancelling",
        elapsed_sec: 0.5,
      },
    ];

    it("exposes details only for the authenticated user's jobs and redacts all other slots", () => {
      registerRequest({
        requestId: "gw-user-b-secret-job",
        userId: "user-b",
        apiKeyId: "key-b",
        apiKeyName: "UserB-Key",
        source: "api",
        kind: "image",
        model: "flux2-dev",
      });
      registerRequest({
        requestId: "gw-user-a-api-job",
        userId: "user-a",
        apiKeyId: "key-a",
        apiKeyName: "OpenCode",
        source: "api",
        kind: "chat",
        model: "Qwen3.8-Flash-Next",
      });
      registerRequest({
        requestId: "gw-user-a-cancelling",
        userId: "user-a",
        apiKeyId: "key-a2",
        apiKeyName: "WebChat",
        source: "web",
        kind: "image",
        model: "flux2-dev",
      });

      const forUserA = sanitizeJobsForUser(sampleJobs, "user-a");
      expect(forUserA).toHaveLength(4);

      // Slot 0 belongs to User B -> completely redacted
      expect(forUserA[0]).toEqual({
        queue_pos: 0,
        is_mine: false,
        cancellable: false,
        state: "busy",
      });
      expect("request_id" in forUserA[0]).toBe(false);
      expect("model" in forUserA[0]).toBe(false);
      expect("api_key_name" in forUserA[0]).toBe(false);

      // Slot 1 belongs to User A -> full metadata + cancellable
      expect(forUserA[1]).toEqual({
        queue_pos: 1,
        is_mine: true,
        cancellable: true,
        request_id: "gw-user-a-api-job",
        kind: "chat",
        model: "Qwen3.8-Flash-Next",
        state: "queued",
        elapsed_sec: 3.1,
        api_key_name: "OpenCode",
        source: "api",
      });

      // Slot 2 is untracked -> redacted
      expect(forUserA[2]).toEqual({
        queue_pos: 2,
        is_mine: false,
        cancellable: false,
        state: "busy",
      });

      // Slot 3 belongs to User A but already cancelling -> cancellable: false
      expect(forUserA[3]).toEqual({
        queue_pos: 3,
        is_mine: true,
        cancellable: false,
        request_id: "gw-user-a-cancelling",
        kind: "image",
        model: "flux2-dev",
        state: "cancelling",
        elapsed_sec: 0.5,
        api_key_name: "WebChat",
        source: "web",
      });

      // Unauthenticated caller sees every slot redacted
      const snap = createSampleSnapshot({ jobs: sampleJobs });
      const sanitizedUnauth = sanitizeSnapshotForUser(snap, null);
      expect(sanitizedUnauth.jobs.every((j) => j.is_mine === false)).toBe(true);
    });

    it("rejects cancellation attempts for jobs owned by another user with 404", async () => {
      registerRequest({
        requestId: "gw-user-b-secret-job",
        userId: "user-b",
        apiKeyId: "key-b",
        apiKeyName: "UserB-Key",
        source: "api",
        kind: "image",
        model: "flux2-dev",
      });

      const crossUserResult = await cancelFlexJobForUser({
        userId: "user-a",
        requestId: "gw-user-b-secret-job",
      });
      expect(crossUserResult.ok).toBe(false);
      expect(crossUserResult.status).toBe(404);
      expect(crossUserResult.data).toEqual({ error: "Job not found" });
    });
  });

  describe("buildSwitchModelPayload", () => {
    it("omits lora and merge_on_load when unspecified", () => {
      expect(buildSwitchModelPayload("qwen3.5-next")).toEqual({
        model: "qwen3.5-next",
      });
    });

    it("includes trimmed lora and merge_on_load when specified", () => {
      expect(
        buildSwitchModelPayload("qwen3.5-next", {
          lora: "  ara_v1:1.0,anti_slop:0.5  ",
          mergeOnLoad: true,
        }),
      ).toEqual({
        model: "qwen3.5-next",
        lora: "ara_v1:1.0,anti_slop:0.5",
        merge_on_load: true,
      });
    });

    it("supports reverting to clean base weights with lora='none' and mergeOnLoad=false", () => {
      expect(
        buildSwitchModelPayload("qwen3.5-next", {
          lora: "none",
          mergeOnLoad: false,
        }),
      ).toEqual({
        model: "qwen3.5-next",
        lora: "none",
        merge_on_load: false,
      });
    });
  });
});
