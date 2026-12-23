import express from "express";
import http from "http";
import { extractKeyPrefix, hashKey } from "../utils/hash";
import { FlexInstanceInfo, FlexTelemetrySnapshot } from "../types/flexTelemetry";

const USER_A_KEY = "lf_Ab12_test_key_user_a";
const USER_B_KEY = "lf_Xy90_test_key_user_b";
const KEY_RECORDS: Record<
  string,
  { id: string; user_id: string; name: string; key_prefix: string | null }
> = {
  [hashKey(USER_A_KEY)]: {
    id: "key-a",
    user_id: "user-a",
    name: "UserAKey",
    key_prefix: "lf_Ab12",
  },
  [hashKey(USER_B_KEY)]: {
    id: "key-b",
    user_id: "user-b",
    name: "UserBKey",
    key_prefix: null,
  },
};

const mockUpdateApiKeyPrefix = jest.fn();

jest.mock("../database", () => ({
  __esModule: true,
  isReady: jest.fn(() => true),
  validateApiKey: jest.fn((keyHash: string) => KEY_RECORDS[keyHash] ?? null),
  updateApiKeyPrefix: (...args: any[]) => mockUpdateApiKeyPrefix(...args),
  default: {
    getDb: jest.fn(() => null),
    logUsage: jest.fn(),
    incrementApiKeyStats: jest.fn(),
  },
}));

const mockProxyRequestToLlama = jest.fn(
  (
    fullUrl: string,
    _body: any,
    apiKeyId: string | undefined,
    method: string,
    res: any,
    _headers: any,
    model: string,
  ) => {
    res.status(200).json({ proxied: true, fullUrl, apiKeyId, method, model });
  },
);

jest.mock("../utils/proxy-util", () => ({
  __esModule: true,
  extractMultipartField: jest.fn(() => null),
  proxyRequestToLlama: (...args: any[]) =>
    (mockProxyRequestToLlama as any)(...args),
}));

const mockServers = [
  {
    name: "rig-a",
    baseUrl: "http://10.0.0.10:3000",
    models: [
      { name: "qwen3", url: "http://10.0.0.10:8080/v1" },
      { name: "flux2", url: "http://10.0.0.10:8080/v1" },
      { name: "sidecar", url: "http://10.0.0.10:8081/v1" },
    ],
  },
  {
    name: "rig-b",
    baseUrl: "http://10.0.0.20:3000",
    models: [{ name: "llama3", url: "http://10.0.0.20:8080/v1" }],
  },
];

let mockServerHealth = [
  {
    name: "rig-a",
    healthy: true,
    offline: false,
    models: [
      { name: "qwen3", url: "http://10.0.0.10:8080/v1", healthy: true },
      { name: "flux2", url: "http://10.0.0.10:8080/v1", healthy: true },
      { name: "sidecar", url: "http://10.0.0.10:8081/v1", healthy: true },
    ],
    lastChecked: "2026-12-14T04:00:00.000Z",
  },
  {
    name: "rig-b",
    healthy: false,
    offline: false,
    models: [
      {
        name: "llama3",
        url: "http://10.0.0.20:8080/v1",
        healthy: false,
        error: "connect ECONNREFUSED 10.0.0.20:8080",
      },
    ],
    lastChecked: "2026-12-14T04:00:00.000Z",
  },
];

jest.mock("../config", () => ({
  __esModule: true,
  getServers: jest.fn(() => mockServers),
  selectModel: jest.fn((modelName: string) => {
    if (!modelName) {
      return { server: mockServers[0], model: mockServers[0].models[0] };
    }
    for (const server of mockServers) {
      for (const model of server.models) {
        if (model.name === modelName) return { server, model };
      }
    }
    return null;
  }),
  default: { servers: mockServers },
}));

jest.mock("../utils/serverHealth", () => ({
  __esModule: true,
  getServerHealth: jest.fn(() => mockServerHealth),
  getModelInfo: jest.fn(() => ({
    qwen3: {
      id: "qwen3",
      configuredName: "qwen3",
      contextLength: 262144,
      type: "chat",
      ownedBy: "flex-rocm-inference",
      created: 1730000000,
    },
    flux2: {
      id: "flux2",
      configuredName: "flux2",
      contextLength: 0,
      type: "image",
      loras: ["cinematic"],
      ownedBy: "flex-rocm-inference",
    },
    llama3: {
      id: "llama3",
      configuredName: "llama3",
      contextLength: 8192,
      type: "chat",
      ownedBy: "llamacpp",
    },
  })),
}));

const sampleSnapshot: FlexTelemetrySnapshot = {
  timestamp_ms: 1730000001000,
  uptime_sec: 120,
  server_state: "running",
  active_slots: 1,
  max_slots: 4,
  kv_cache_vram_pct: 25,
  kv_cache_ram_pct: 0,
  spilling_to_ssd: false,
  available_headroom: 3,
  active_model: {
    id: "qwen3",
    type: "chat",
    architecture: "qwen35",
    total_layers: 32,
    vram_layers: 32,
    ram_layers: 0,
    vram_weights_mb: 16000,
    kv_cache_vram_mb: 2000,
    max_seq_len: 262144,
    cached_context_tokens: 4096,
    kv_cache_dtype: "fp8",
    sliding_window: 0,
    continuous_batching: true,
    batch_slot_kv_cap: 32768,
    mtp_supported: false,
    mtp_enabled: false,
  },
  batching: {
    enabled: true,
    active_slots: 1,
    occupied_vram_slots: 1,
    max_slots: 4,
    slot_kv_capacity_tokens: 32768,
    total_vram_cached_tokens: 4096,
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
      device: "Radeon",
      total_mb: 32768,
      used_mb: 18000,
      weights_mb: 16000,
      kv_cache_mb: 2000,
      wddm_os_mb: 0,
      true_free_mb: 14768,
      usage_percent: 55,
      gpus: [],
    },
    tier2_host_ram: {
      total_mb: 65536,
      used_mb: 10000,
      weights_mb: 0,
      kv_cache_mb: 0,
      usable_free_mb: 55536,
      usage_percent: 15,
    },
    tier3_ssd: {
      storage_path: "/nvme",
      total_gb: 1000,
      free_gb: 900,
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
    active_requests: 1,
    queued_requests: 1,
    max_queue_depth: 16,
    active_sessions: 1,
    max_sessions: 4,
    estimated_wait_sec: 3,
  },
  performance: {
    last_prefill_tok_per_sec: 1000,
    last_decode_tok_per_sec: 80,
    total_requests_served: 5,
    total_tokens_generated: 1000,
    prefix_cache_hits_tokens: 500,
    mtp_drafts: 0,
    mtp_accepts: 0,
    mtp_acceptance_rate: 0,
  },
  registered_models: [],
  jobs: [
    {
      queue_pos: 0,
      request_id: "gw-job-a",
      kind: "chat",
      model: "qwen3",
      state: "running",
      elapsed_sec: 1.2,
    },
    {
      queue_pos: 1,
      request_id: "gw-job-b",
      kind: "image",
      model: "flux2",
      state: "queued",
      elapsed_sec: 0.4,
    },
  ],
};

const mockFlexInstances: FlexInstanceInfo[] = [
  {
    id: "http://10.0.0.10:8080/v1",
    label: "rig-a (10.0.0.10:8080)",
    serverName: "rig-a",
    baseUrl: "http://10.0.0.10:8080/v1",
    telemetryUrl: "http://10.0.0.10:8080/v1/telemetry",
    purgeUrl: "http://10.0.0.10:8080/v1/cache/purge",
    switchUrl: "http://10.0.0.10:8080/v1/switch",
    models: ["qwen3", "flux2"],
    online: true,
    serverState: "running",
    activeModel: "qwen3",
    lastSeen: "2026-12-14T04:00:01.000Z",
    lastError: null,
  },
  {
    id: "http://10.0.0.10:8081/v1",
    label: "rig-a (10.0.0.10:8081)",
    serverName: "rig-a",
    baseUrl: "http://10.0.0.10:8081/v1",
    telemetryUrl: "http://10.0.0.10:8081/v1/telemetry",
    purgeUrl: "http://10.0.0.10:8081/v1/cache/purge",
    switchUrl: "http://10.0.0.10:8081/v1/switch",
    models: ["sidecar"],
    online: true,
    serverState: "idle",
    activeModel: "sidecar",
    lastSeen: "2026-12-14T04:00:01.000Z",
    lastError: null,
  },
];

const mockCancelFlexJobForUser = jest.fn();

jest.mock("../utils/flexTelemetry", () => {
  const actual = jest.requireActual("../utils/flexTelemetry");
  return {
    __esModule: true,
    getFlexInstances: jest.fn(() => mockFlexInstances),
    refreshFlexDiscovery: jest.fn(async () => ({
      instances: mockFlexInstances,
      scannedEndpoints: mockFlexInstances.length,
    })),
    findFlexInstanceForModel: jest.fn((modelName: string) =>
      mockFlexInstances.find((i) => i.models.includes(modelName)) ?? null,
    ),
    getLatestFlexTelemetry: jest.fn((id: string, userId?: string | null) => {
      const instance = mockFlexInstances.find((i) => i.id === id);
      if (!instance) return null;
      return {
        instance,
        snapshot: actual.sanitizeSnapshotForUser(sampleSnapshot, userId),
      };
    }),
    fetchLiveFlexTelemetry: jest.fn(async (id: string, userId?: string | null) => {
      const instance = mockFlexInstances.find((i) => i.id === id);
      if (!instance) return null;
      return {
        instance,
        snapshot: actual.sanitizeSnapshotForUser(sampleSnapshot, userId),
      };
    }),
    cancelFlexJobForUser: (...args: any[]) => mockCancelFlexJobForUser(...args),
  };
});

import proxyRouter from "../routes/proxy";
import { clearRequestRegistry, registerRequest } from "../utils/requestRegistry";

describe("/v1 proxy auth policy, consolidated discovery/telemetry, and allowlist", () => {
  const originalSuppress = process.env.SUPPRESS_CONSOLE;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    process.env.SUPPRESS_CONSOLE = "true";
    const app = express();
    app.use(express.json());
    app.use("/v1", proxyRouter);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as any).port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (originalSuppress === undefined) delete process.env.SUPPRESS_CONSOLE;
    else process.env.SUPPRESS_CONSOLE = originalSuppress;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    clearRequestRegistry();
    registerRequest({
      requestId: "gw-job-a",
      userId: "user-a",
      apiKeyId: "key-a",
      apiKeyName: "UserAKey",
      source: "api",
      kind: "chat",
      model: "qwen3",
      serverName: "rig-a",
    });
    registerRequest({
      requestId: "gw-job-b",
      userId: "user-b",
      apiKeyId: "key-b",
      apiKeyName: "UserBKey",
      source: "api",
      kind: "image",
      model: "flux2",
      serverName: "rig-a",
    });
  });

  it("allows unauthenticated GET /v1/models and GET /v1/models/:modelId", async () => {
    const listRes = await fetch(`${baseUrl}/v1/models`);
    expect(listRes.status).toBe(200);
    const listBody: any = await listRes.json();
    expect(listBody.object).toBe("list");
    expect(listBody.data.map((m: any) => m.id)).toEqual(["qwen3", "flux2", "llama3"]);

    const singleRes = await fetch(`${baseUrl}/v1/models/flux2`);
    expect(singleRes.status).toBe(200);
    const singleBody: any = await singleRes.json();
    expect(singleBody.id).toBe("flux2");
    expect(singleBody.type).toBe("image");
    expect(singleBody.loras).toEqual(["cinematic"]);
  });

  it("allows unauthenticated GET /v1/health and strips internal LAN URLs and raw errors", async () => {
    const res = await fetch(`${baseUrl}/v1/health`);
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.status).toBe("degraded");
    expect(body.servers).toHaveLength(2);
    expect(body.servers[0]).toEqual({
      name: "rig-a",
      healthy: true,
      models: [
        { name: "qwen3", healthy: true },
        { name: "flux2", healthy: true },
        { name: "sidecar", healthy: true },
      ],
      last_checked: "2026-12-14T04:00:00.000Z",
    });
    expect(JSON.stringify(body)).not.toContain("10.0.0.");
    expect(JSON.stringify(body)).not.toContain("ECONNREFUSED");
  });

  it("serves consolidated GET /v1/telemetry anonymously with redacted jobs and clean public IDs", async () => {
    const res = await fetch(`${baseUrl}/v1/telemetry`);
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.object).toBe("list");
    expect(body.data).toHaveLength(2);
    expect(body.data.map((d: any) => d.id)).toEqual(["rig-a-1", "rig-a-2"]);
    expect(JSON.stringify(body)).not.toContain("10.0.0.10");

    const jobs = body.data[0].telemetry.jobs;
    expect(jobs).toEqual([
      { queue_pos: 0, is_mine: false, cancellable: false, state: "busy" },
      { queue_pos: 1, is_mine: false, cancellable: false, state: "busy" },
    ]);
  });

  it("unredacts only the caller's own jobs on GET /v1/telemetry when a valid API key is supplied", async () => {
    const res = await fetch(`${baseUrl}/v1/telemetry`, {
      headers: { Authorization: `Bearer ${USER_A_KEY}` },
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    const jobs = body.data[0].telemetry.jobs;

    expect(jobs[0]).toMatchObject({
      queue_pos: 0,
      is_mine: true,
      cancellable: true,
      request_id: "gw-job-a",
      model: "qwen3",
    });
    expect(jobs[1]).toEqual({
      queue_pos: 1,
      is_mine: false,
      cancellable: false,
      state: "busy",
    });
  });

  it("treats unrecognized Bearer tokens on optional-auth /v1/telemetry as anonymous", async () => {
    const res = await fetch(`${baseUrl}/v1/telemetry`, {
      headers: { Authorization: "Bearer not-a-real-key" },
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.data[0].telemetry.jobs.every((j: any) => j.is_mine === false)).toBe(true);
  });

  it("serves exact top-level FlexTelemetrySnapshot on GET /v1/models/:modelId/telemetry", async () => {
    const anonRes = await fetch(`${baseUrl}/v1/models/qwen3/telemetry`);
    expect(anonRes.status).toBe(200);
    const anonSnap: any = await anonRes.json();
    expect(anonSnap.server_state).toBe("running");
    expect(anonSnap.active_model.id).toBe("qwen3");
    expect(anonSnap.jobs.every((j: any) => j.is_mine === false)).toBe(true);

    const authRes = await fetch(`${baseUrl}/v1/models/qwen3/telemetry`, {
      headers: { "X-API-Key": USER_B_KEY },
    });
    expect(authRes.status).toBe(200);
    const authSnap: any = await authRes.json();
    expect(authSnap.jobs[0].is_mine).toBe(false);
    expect(authSnap.jobs[1]).toMatchObject({
      is_mine: true,
      request_id: "gw-job-b",
      model: "flux2",
    });

    const missingRes = await fetch(`${baseUrl}/v1/models/llama3/telemetry`);
    expect(missingRes.status).toBe(404);
  });

  it("requires API key and enforces ownership on /v1/jobs/:requestId/cancel and DELETE /v1/jobs/:requestId", async () => {
    const unauthRes = await fetch(`${baseUrl}/v1/jobs/gw-job-a/cancel`, {
      method: "POST",
    });
    expect(unauthRes.status).toBe(401);

    mockCancelFlexJobForUser.mockResolvedValueOnce({
      ok: true,
      status: 200,
      data: { status: "cancelling" },
    });
    const okRes = await fetch(`${baseUrl}/v1/jobs/gw-job-a/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${USER_A_KEY}` },
    });
    expect(okRes.status).toBe(200);
    expect(mockCancelFlexJobForUser).toHaveBeenCalledWith({
      userId: "user-a",
      requestId: "gw-job-a",
    });

    mockCancelFlexJobForUser.mockResolvedValueOnce({
      ok: false,
      status: 404,
      data: { error: "Job not found" },
    });
    const crossUserRes = await fetch(`${baseUrl}/v1/jobs/gw-job-a`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${USER_B_KEY}` },
    });
    expect(crossUserRes.status).toBe(404);
    expect(mockCancelFlexJobForUser).toHaveBeenCalledWith({
      userId: "user-b",
      requestId: "gw-job-a",
    });
  });

  it("requires API key for allowed inference routes and proxies when authenticated", async () => {
    const unauthRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "qwen3", messages: [] }),
    });
    expect(unauthRes.status).toBe(401);
    expect(mockProxyRequestToLlama).not.toHaveBeenCalled();

    const authRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${USER_A_KEY}`,
      },
      body: JSON.stringify({ model: "qwen3", messages: [] }),
    });
    expect(authRes.status).toBe(200);
    const body: any = await authRes.json();
    expect(body).toMatchObject({
      proxied: true,
      fullUrl: "http://10.0.0.10:8080/v1/chat/completions",
      apiKeyId: "key-a",
      model: "qwen3",
    });
  });

  it("blocks control and unlisted /v1/* endpoints even with a valid API key", async () => {
    const blockedCalls = [
      { method: "POST", path: "/v1/switch", body: { model: "flux2" } },
      { method: "POST", path: "/v1/cache/purge", body: { all: true } },
      { method: "GET", path: "/v1/status" },
      { method: "GET", path: "/v1/chat/completions" },
      { method: "POST", path: "/v1/internal/debug", body: {} },
    ];

    for (const call of blockedCalls) {
      const res = await fetch(`${baseUrl}${call.path}`, {
        method: call.method,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${USER_A_KEY}`,
        },
        body: call.body ? JSON.stringify(call.body) : undefined,
      });
      expect(res.status).toBe(404);
    }

    expect(mockProxyRequestToLlama).not.toHaveBeenCalled();
  });

  it("extracts 4 characters after the key prefix and lazily backfills legacy keys on auth", async () => {
    expect(extractKeyPrefix("lf_Ab12CdefGhij")).toBe("lf_Ab12");
    expect(extractKeyPrefix("sk-Wxyz9876")).toBe("sk-Wxyz");
    expect(extractKeyPrefix("plainkey1234")).toBe("plai");

    KEY_RECORDS[hashKey(USER_B_KEY)].key_prefix = null;
    const res = await fetch(`${baseUrl}/v1/telemetry`, {
      headers: { "X-API-Key": USER_B_KEY },
    });
    expect(res.status).toBe(200);
    expect(mockUpdateApiKeyPrefix).toHaveBeenCalledWith("key-b", "lf_Xy90");
    expect(KEY_RECORDS[hashKey(USER_B_KEY)].key_prefix).toBe("lf_Xy90");
  });

  it("routes virtual model@lora aliases by rewriting upstream model and injecting X-LoRA", async () => {
    const res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${USER_A_KEY}`,
      },
      body: JSON.stringify({
        model: "qwen3@ara_v1:1.0,anti_slop:0.5",
        messages: [{ role: "user", content: "hi" }],
      }),
    });

    expect(res.status).toBe(200);
    expect(mockProxyRequestToLlama).toHaveBeenCalledTimes(1);
    const [fullUrl, upstreamBody, , , , upstreamHeaders, loggedModel] =
      mockProxyRequestToLlama.mock.calls[0];
    expect(fullUrl).toBe("http://10.0.0.10:8080/v1/chat/completions");
    expect(upstreamBody.model).toBe("qwen3");
    expect(upstreamHeaders["x-lora"]).toBe("ara_v1:1.0,anti_slop:0.5");
    expect(loggedModel).toBe("qwen3@ara_v1:1.0,anti_slop:0.5");

    // Also verify single-model metadata lookup for virtual alias
    const metaRes = await fetch(
      `${baseUrl}/v1/models/${encodeURIComponent("qwen3@ara_v1")}`,
    );
    expect(metaRes.status).toBe(200);
    const metaBody: any = await metaRes.json();
    expect(metaBody).toMatchObject({
      id: "qwen3@ara_v1",
      base_model: "qwen3",
      lora: "ara_v1",
    });
  });
});
