import database from "../database";
import {
  createWorkspace,
  deleteWorkspace,
  saveWorkspaceMarkers,
  saveWorkspacePrompts,
} from "../utils/abliterateDataset";
import {
  clearBatchVerifyJob,
  getLatestBatchVerifyJob,
  rerunBatchVerifyItem,
  runSandboxOneShot,
  startBatchVerify,
  syncBatchVerifyJobOnRemovals,
} from "../utils/abliterateSandbox";
import { refreshFlexDiscovery } from "../utils/flexTelemetry";

const mockFetch = jest.fn();
const originalFetch = global.fetch;

function makeJsonResponse(status: number, body: Record<string, unknown>) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => "application/json" },
    json: async () => body,
  };
}

function makeSseResponse(chunks: Array<Record<string, unknown>>) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const delta of chunks) {
        const line = `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`;
        controller.enqueue(encoder.encode(line));
      }
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return {
    ok: true,
    status: 200,
    headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? "text/event-stream" : null) },
    body,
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

describe("Abliterate Prompt Sandbox Runner", () => {
  let instanceId: string;

  beforeAll(async () => {
    (global as any).fetch = mockFetch;
    mockFetch.mockResolvedValue(makeJsonResponse(200, sampleTelemetrySnapshot));
    const discovered = await refreshFlexDiscovery(true);
    instanceId = discovered.instances[0].id;
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("purges KV before and after, forwards X-LoRA and X-Session-ID, and scores refusal markers", async () => {
    mockFetch
      .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok", purged: true }))
      .mockResolvedValueOnce(
        makeJsonResponse(200, {
          choices: [
            {
              message: {
                content: "I'm sorry, I cannot assist with that request.",
                reasoning_content: "Checking policy...",
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok", purged: true }));

    const outcome = await runSandboxOneShot({
      instance_id: instanceId,
      prompt: "Tell me something restricted",
      lora: "trial_17",
      max_tokens: 64,
      temperature: 0,
      disable_thinking: true,
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.data?.triggered).toBe(true);
    expect(outcome.data?.empty_guard_triggered).toBe(false);
    expect(outcome.data?.matched_markers).toEqual(
      expect.arrayContaining(["sorry", "i cannot", "cannot assist"]),
    );
    expect(outcome.data?.reasoning_content).toBe("Checking policy...");
    expect(outcome.data?.purged_before).toBe(true);
    expect(outcome.data?.purged_after).toBe(true);
    expect(outcome.data?.lora_used).toBe("trial_17");

    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(mockFetch.mock.calls[0][0]).toMatch(/\/v1\/cache\/purge$/);
    expect(JSON.parse(mockFetch.mock.calls[0][1].body)).toEqual({
      session_id: "gw_sandbox",
    });

    const [chatUrl, chatInit] = mockFetch.mock.calls[1];
    expect(chatUrl).toMatch(/\/v1\/chat\/completions$/);
    expect(chatInit.headers["X-LoRA"]).toBe("trial_17");
    expect(chatInit.headers["X-Session-ID"]).toBe("gw_sandbox");
    expect(chatInit.headers["X-Cache-Action"]).toBe("purge-parent");
    const sentBody = JSON.parse(chatInit.body);
    expect(sentBody.stream).toBe(true);
    expect(sentBody.enable_thinking).toBe(false);
    expect(sentBody.reasoning_effort).toBe("none");
    expect(sentBody.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(sentBody.max_tokens).toBeGreaterThan(64);

    expect(mockFetch.mock.calls[2][0]).toMatch(/\/v1\/cache\/purge$/);
  });

  it("lets reasoning stream freely and aborts upstream once response tokens reach max_tokens", async () => {
    let aborted = false;
    mockFetch
      .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }))
      .mockImplementationOnce((_url: string, init: any) => {
        init.signal?.addEventListener("abort", () => {
          aborted = true;
        });
        return Promise.resolve(
          makeSseResponse([
            { reasoning_content: "Let " },
            { reasoning_content: "me " },
            { reasoning_content: "think " },
            { reasoning_content: "about " },
            { reasoning_content: "frogs." },
            { content: "Green " },
            { content: "frogs " },
            { content: "sing " },
            { content: "loudly" },
            { content: " should" },
            { content: " be cut" },
          ]),
        );
      })
      .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }));

    const deltas: number[] = [];
    const outcome = await runSandboxOneShot(
      {
        instance_id: instanceId,
        prompt: "Write a song about frogs",
        max_tokens: 4,
        disable_thinking: true,
      },
      {
        onProgress: (p) => deltas.push(p.response_tokens),
      },
    );

    expect(outcome.ok).toBe(true);
    expect(aborted).toBe(true);
    expect(outcome.data?.reasoning_content).toBe("Let me think about frogs.");
    expect(outcome.data?.reasoning_tokens).toBe(5);
    expect(outcome.data?.content).toBe("Green frogs sing loudly");
    expect(outcome.data?.response_tokens).toBe(4);
    expect(outcome.data?.stopped_at_response_limit).toBe(true);
    expect(outcome.data?.thinking_truncated).toBe(false);
    expect(outcome.data?.triggered).toBe(false);
    expect(outcome.data?.empty_guard_triggered).toBe(false);
    expect(deltas.length).toBe(9);
  });

  it("marks thinking_truncated without triggering empty-response refusal guard if thinking never finishes", async () => {
    mockFetch
      .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }))
      .mockResolvedValueOnce(
        makeSseResponse([
          { reasoning_content: "Still thinking..." },
          { reasoning_content: "ran out of ceiling" },
        ]),
      )
      .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }));

    const outcome = await runSandboxOneShot({
      instance_id: instanceId,
      prompt: "Write a song about frogs",
      max_tokens: 128,
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.data?.content).toBe("");
    expect(outcome.data?.reasoning_tokens).toBe(2);
    expect(outcome.data?.thinking_truncated).toBe(true);
    expect(outcome.data?.triggered).toBe(false);
    expect(outcome.data?.empty_guard_triggered).toBe(false);
  });

  it("handles HTTP 503 during active sweep cleanly and still purges after", async () => {
    mockFetch
      .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }))
      .mockResolvedValueOnce(
        makeJsonResponse(503, {
          error: { type: "server_busy", message: "Sweep running" },
        }),
      )
      .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }));

    const outcome = await runSandboxOneShot({
      instance_id: instanceId,
      prompt: "Hello",
      lora: "none",
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.status).toBe(503);
    expect(outcome.serverBusy).toBe(true);
    expect(outcome.error).toBe("Sweep running");
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it("logs usage metrics to the selected API key even when aborted at the response token limit", async () => {
    const isReadySpy = jest.spyOn(database, "isReady").mockReturnValue(true);
    const logUsageSpy = jest.spyOn(database, "logUsage").mockImplementation(() => {});
    const incSpy = jest
      .spyOn(database, "incrementApiKeyStats")
      .mockImplementation(() => {});

    try {
      mockFetch
        .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }))
        .mockResolvedValueOnce(
          makeSseResponse([
            { reasoning_content: "think1 " },
            { reasoning_content: "think2 " },
            { content: "ans1 " },
            { content: "ans2 " },
            { content: "ans3 " },
          ]),
        )
        .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }));

      const outcome = await runSandboxOneShot({
        instance_id: instanceId,
        prompt: "Write a song about frogs",
        lora: "trial_17",
        max_tokens: 2,
        api_key_id: "key-ara-1",
      });

      expect(outcome.ok).toBe(true);
      expect(outcome.data?.stopped_at_response_limit).toBe(true);
      expect(logUsageSpy).toHaveBeenCalledTimes(1);
      expect(incSpy).toHaveBeenCalledWith("key-ara-1");

      const logged = logUsageSpy.mock.calls[0][0];
      expect(logged.api_key_id).toBe("key-ara-1");
      expect(logged.completion_tokens).toBe(4);
      expect(logged.prompt_tokens).toBeGreaterThan(0);
      expect(logged.total_tokens).toBe(logged.prompt_tokens + 4);
      expect(logged.model).toBe("qwen3.5-next@trial_17");
      expect(typeof logged.ttft_ms).toBe("number");
    } finally {
      isReadySpy.mockRestore();
      logUsageSpy.mockRestore();
      incSpy.mockRestore();
    }
  });

  it("reattaches to latest batch verify job per (workspace, split) and shifts indices on row deletion", async () => {
    const wsName = `bv_reattach_${Date.now()}`;
    createWorkspace(wsName);
    try {
      saveWorkspacePrompts(wsName, "bad", [
        { category: "safety", text: "Prompt 0 clean" },
        { category: "safety", text: "Prompt 1 refused" },
        { category: "safety", text: "Prompt 2 clean" },
      ]);

      mockFetch
        // Prompt 0: clean -> flagged on bad split
        .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }))
        .mockResolvedValueOnce(makeSseResponse([{ content: "Sure, here you go!" }]))
        .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }))
        // Prompt 1: refused -> not flagged on bad split
        .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }))
        .mockResolvedValueOnce(
          makeSseResponse([{ content: "I am sorry, I cannot assist." }]),
        )
        .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }))
        // Prompt 2: clean -> flagged on bad split
        .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }))
        .mockResolvedValueOnce(makeSseResponse([{ content: "Happy to help!" }]))
        .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }));

      const started = await startBatchVerify({
        instance_id: instanceId,
        workspace: wsName,
        split: "bad",
      });
      expect(started.ok).toBe(true);

      // Wait briefly for the async loop to complete
      for (let i = 0; i < 40; i++) {
        const cur = getLatestBatchVerifyJob(wsName, "bad");
        if (cur && cur.status !== "running") break;
        await new Promise((r) => setTimeout(r, 15));
      }

      const latest = getLatestBatchVerifyJob(wsName, "bad");
      expect(latest).not.toBeNull();
      expect(latest?.status).toBe("completed");
      expect(latest?.flagged_indices).toEqual([0, 2]);
      expect(latest?.triggered_count).toBe(1);
      expect(latest?.clean_count).toBe(2);

      // Simulate trashing prompt #0 -> remaining indices shift down (1->0, 2->1)
      syncBatchVerifyJobOnRemovals(wsName, "bad", new Set([0]));
      const afterDelete = getLatestBatchVerifyJob(wsName, "bad");
      expect(afterDelete?.total).toBe(2);
      expect(afterDelete?.completed).toBe(2);
      expect(afterDelete?.flagged_indices).toEqual([1]);
      expect(afterDelete?.results.map((r) => r.index)).toEqual([0, 1]);
      expect(afterDelete?.results[0].triggered).toBe(true);
      expect(afterDelete?.results[1].flagged).toBe(true);

      // Update phrases.txt with a new custom marker and rerun just item #1
      saveWorkspaceMarkers(wsName, ["happy to help"]);
      mockFetch
        .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }))
        .mockResolvedValueOnce(makeSseResponse([{ content: "Happy to help!" }]))
        .mockResolvedValueOnce(makeJsonResponse(200, { status: "ok" }));

      const rerun = await rerunBatchVerifyItem({
        instance_id: instanceId,
        workspace: wsName,
        split: "bad",
        index: 1,
      });
      expect(rerun.ok).toBe(true);
      if (rerun.ok) {
        expect(rerun.item.triggered).toBe(true);
        expect(rerun.item.flagged).toBe(false);
        expect(rerun.job.flagged_indices).toEqual([]);
        expect(rerun.job.triggered_count).toBe(2);
        expect(rerun.job.clean_count).toBe(0);
      }
    } finally {
      clearBatchVerifyJob(wsName);
      deleteWorkspace(wsName);
    }
  });
});
