import { getServers, selectModel, ServerConfig } from "../config";
import { getModelInfo, ModelInfo } from "./serverHealth";
import { getRequestOwner, resolveRequestForUser } from "./requestRegistry";
import {
  FlexHistoryPoint,
  FlexInstanceInfo,
  FlexJobStatusResponse,
  FlexRawJob,
  FlexTelemetrySnapshot,
  SanitizedFlexJob,
  SanitizedFlexTelemetrySnapshot,
  SanitizedOwnFlexJob,
} from "../types/flexTelemetry";
import {
  FlexModelSwitchOptions,
  FlexModelSwitchState,
} from "../types/flexAbliterate";

const POLL_INTERVAL_MS = 2000;
const LIVE_JOB_STATUS_STALE_MS = 750;
const DISCOVERY_INTERVAL_MS = 60000;
const PROBE_COOLDOWN_MS = 60000;
const HISTORY_MAX_POINTS = 256;
const FETCH_TIMEOUT_MS = 4000;
const PURGE_TIMEOUT_MS = 15000;
const CANCEL_TIMEOUT_MS = 5000;
const SWITCH_TIMEOUT_MS = 600000;

export interface CandidateEndpoint {
  id: string;
  serverName: string;
  baseUrl: string;
  telemetryUrl: string;
  purgeUrl: string;
  switchUrl: string;
  jobsBaseUrl: string;
  abliterateBaseUrl: string;
  hostPort: string;
  models: string[];
}

interface ProbeState {
  isFlex: boolean;
  probedAt: number;
}

interface TrackedInstance {
  candidate: CandidateEndpoint;
  online: boolean;
  serverState: string | null;
  activeModel: string | null;
  lastSeen: string | null;
  lastPolledAtMs: number;
  lastError: string | null;
  latestSnapshot: FlexTelemetrySnapshot | null;
  history: FlexHistoryPoint[];
  switchState: FlexModelSwitchState;
}

function createInitialSwitchState(): FlexModelSwitchState {
  return {
    in_progress: false,
    target_model: null,
    lora: null,
    merge_on_load: false,
    started_at_ms: null,
    finished_at_ms: null,
    last_error: null,
    last_result: null,
  };
}

const probeCache = new Map<string, ProbeState>();
const trackedInstances = new Map<string, TrackedInstance>();

let discoveryTimer: ReturnType<typeof setInterval> | null = null;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollingActive = false;

export function normalizeBaseUrl(rawUrl: string): {
  baseUrl: string;
  telemetryUrl: string;
  purgeUrl: string;
  switchUrl: string;
  jobsBaseUrl: string;
  abliterateBaseUrl: string;
  hostPort: string;
} | null {
  try {
    const parsed = new URL(rawUrl);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    const baseUrl = `${parsed.origin}${cleanPath}`;
    const v1Base = cleanPath.endsWith("/v1") ? baseUrl : `${baseUrl}/v1`;
    return {
      baseUrl,
      telemetryUrl: `${v1Base}/telemetry`,
      purgeUrl: `${v1Base}/cache/purge`,
      switchUrl: `${v1Base}/switch`,
      jobsBaseUrl: `${v1Base}/jobs`,
      abliterateBaseUrl: `${v1Base}/abliterate`,
      hostPort: parsed.host,
    };
  } catch {
    return null;
  }
}

export function buildCandidateEndpoints(
  servers: ServerConfig[],
): CandidateEndpoint[] {
  const byBase = new Map<string, CandidateEndpoint>();

  for (const server of servers) {
    for (const model of server.models) {
      const normalized = normalizeBaseUrl(model.url);
      if (!normalized) continue;

      const existing = byBase.get(normalized.baseUrl);
      if (existing) {
        if (!existing.models.includes(model.name)) {
          existing.models.push(model.name);
        }
      } else {
        byBase.set(normalized.baseUrl, {
          id: normalized.baseUrl,
          serverName: server.name,
          baseUrl: normalized.baseUrl,
          telemetryUrl: normalized.telemetryUrl,
          purgeUrl: normalized.purgeUrl,
          switchUrl: normalized.switchUrl,
          jobsBaseUrl: normalized.jobsBaseUrl,
          abliterateBaseUrl: normalized.abliterateBaseUrl,
          hostPort: normalized.hostPort,
          models: [model.name],
        });
      }
    }
  }

  return Array.from(byBase.values());
}

export function isValidFlexTelemetryPayload(
  data: unknown,
): data is FlexTelemetrySnapshot {
  if (!data || typeof data !== "object") return false;
  const obj = data as Record<string, unknown>;
  const storageTiers = obj.storage_tiers as Record<string, unknown> | undefined;
  return (
    typeof obj.server_state === "string" &&
    typeof obj.uptime_sec === "number" &&
    typeof obj.active_model === "object" &&
    obj.active_model !== null &&
    typeof storageTiers === "object" &&
    storageTiers !== null &&
    typeof storageTiers.tier1_vram === "object" &&
    storageTiers.tier1_vram !== null &&
    typeof obj.queue_and_concurrency === "object" &&
    obj.queue_and_concurrency !== null
  );
}

export function sanitizeJobsForUser(
  rawJobs: FlexRawJob[] | undefined,
  userId: string | null | undefined,
): SanitizedFlexJob[] {
  if (!Array.isArray(rawJobs) || rawJobs.length === 0) {
    return [];
  }

  return rawJobs.map((job, idx) => {
    const queuePos = typeof job.queue_pos === "number" ? job.queue_pos : idx;
    if (userId && typeof job.request_id === "string" && job.request_id.length > 0) {
      const owner = getRequestOwner(job.request_id);
      if (owner && owner.userId === userId) {
        return {
          queue_pos: queuePos,
          is_mine: true,
          cancellable: job.state !== "cancelling",
          request_id: job.request_id,
          kind: job.kind || owner.kind,
          model: job.model || owner.model,
          state: job.state || "queued",
          elapsed_sec: typeof job.elapsed_sec === "number" ? job.elapsed_sec : 0,
          api_key_name: owner.apiKeyName,
          source: owner.source,
        };
      }
    }

    // Redact other users' or untracked jobs into anonymous queue-slot placeholders
    return {
      queue_pos: queuePos,
      is_mine: false,
      cancellable: false,
      state: "busy",
    };
  });
}

export function sanitizeSnapshotForUser(
  snapshot: FlexTelemetrySnapshot,
  userId: string | null | undefined,
): SanitizedFlexTelemetrySnapshot {
  return {
    ...snapshot,
    jobs: sanitizeJobsForUser(snapshot.jobs, userId),
  };
}

export function snapshotToHistoryPoint(
  snapshot: FlexTelemetrySnapshot,
): FlexHistoryPoint {
  const ts =
    typeof snapshot.timestamp_ms === "number" && snapshot.timestamp_ms > 0
      ? snapshot.timestamp_ms
      : Date.now();
  return {
    timestamp_ms: ts,
    vram_usage_pct: snapshot.storage_tiers?.tier1_vram?.usage_percent ?? 0,
    vram_weights_mb: snapshot.storage_tiers?.tier1_vram?.weights_mb ?? 0,
    vram_kv_mb: snapshot.storage_tiers?.tier1_vram?.kv_cache_mb ?? 0,
    vram_used_mb: snapshot.storage_tiers?.tier1_vram?.used_mb ?? 0,
    vram_total_mb: snapshot.storage_tiers?.tier1_vram?.total_mb ?? 0,
    kv_cache_vram_pct: snapshot.kv_cache_vram_pct ?? 0,
    kv_cache_ram_pct: snapshot.kv_cache_ram_pct ?? 0,
    ram_usage_pct: snapshot.storage_tiers?.tier2_host_ram?.usage_percent ?? 0,
    active_slots: snapshot.active_slots ?? 0,
    queued_requests: snapshot.queue_and_concurrency?.queued_requests ?? 0,
    last_decode_tok_per_sec: snapshot.performance?.last_decode_tok_per_sec ?? 0,
    last_prefill_tok_per_sec:
      snapshot.performance?.last_prefill_tok_per_sec ?? 0,
    hot_expert_hit_rate:
      snapshot.hot_expert_cache?.session_hit_rate_percent ?? 0,
    mtp_acceptance_rate: snapshot.performance?.mtp_acceptance_rate ?? 0,
  };
}

function classifyFromModelInfo(
  candidate: CandidateEndpoint,
  modelInfo: Record<string, ModelInfo>,
): "flex" | "other" | "unknown" {
  let sawKnownOther = false;
  for (const modelName of candidate.models) {
    const info = modelInfo[modelName];
    const ownedBy = info?.ownedBy?.trim().toLowerCase();
    if (!ownedBy) continue;
    if (ownedBy === "flex-rocm-inference") {
      return "flex";
    }
    sawKnownOther = true;
  }
  return sawKnownOther ? "other" : "unknown";
}

async function fetchTelemetryFromUrl(
  telemetryUrl: string,
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<
  { ok: true; snapshot: FlexTelemetrySnapshot } | { ok: false; error: string }
> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(telemetryUrl, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    clearTimeout(timeoutId);

    if (!response.ok) {
      return { ok: false, error: `HTTP ${response.status}` };
    }

    const data: unknown = await response.json();
    if (!isValidFlexTelemetryPayload(data)) {
      return {
        ok: false,
        error: "Invalid flex-rocm-inference telemetry payload",
      };
    }

    return { ok: true, snapshot: data };
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    const message =
      err instanceof Error
        ? err.name === "AbortError"
          ? "Request timed out"
          : err.message
        : "Unknown fetch error";
    return { ok: false, error: message };
  }
}

function ensureTracked(candidate: CandidateEndpoint): TrackedInstance {
  const existing = trackedInstances.get(candidate.id);
  if (existing) {
    existing.candidate = candidate;
    return existing;
  }
  const created: TrackedInstance = {
    candidate,
    online: false,
    serverState: null,
    activeModel: null,
    lastSeen: null,
    lastPolledAtMs: 0,
    lastError: null,
    latestSnapshot: null,
    history: [],
    switchState: createInitialSwitchState(),
  };
  trackedInstances.set(candidate.id, created);
  return created;
}

function recordSnapshot(
  instance: TrackedInstance,
  snapshot: FlexTelemetrySnapshot,
): void {
  const now = Date.now();
  instance.online = true;
  instance.serverState = snapshot.server_state;
  instance.activeModel = snapshot.active_model?.id || null;
  instance.lastSeen = new Date(now).toISOString();
  instance.lastPolledAtMs = now;
  instance.lastError = null;
  instance.latestSnapshot = snapshot;

  const point = snapshotToHistoryPoint(snapshot);
  const last = instance.history[instance.history.length - 1];
  if (!last || point.timestamp_ms > last.timestamp_ms) {
    instance.history.push(point);
    if (instance.history.length > HISTORY_MAX_POINTS) {
      instance.history = instance.history.slice(-HISTORY_MAX_POINTS);
    }
  }
}

function formatInstanceLabels(
  instances: TrackedInstance[],
): FlexInstanceInfo[] {
  const countsByServer = new Map<string, number>();
  for (const inst of instances) {
    countsByServer.set(
      inst.candidate.serverName,
      (countsByServer.get(inst.candidate.serverName) ?? 0) + 1,
    );
  }

  return instances.map((inst) => {
    const count = countsByServer.get(inst.candidate.serverName) ?? 1;
    const label =
      count > 1
        ? `${inst.candidate.serverName} (${inst.candidate.hostPort})`
        : inst.candidate.serverName;

    return {
      id: inst.candidate.id,
      label,
      serverName: inst.candidate.serverName,
      baseUrl: inst.candidate.baseUrl,
      telemetryUrl: inst.candidate.telemetryUrl,
      purgeUrl: inst.candidate.purgeUrl,
      switchUrl: inst.candidate.switchUrl,
      models: inst.candidate.models,
      online: inst.online,
      serverState: inst.serverState,
      activeModel: inst.activeModel,
      lastSeen: inst.lastSeen,
      lastError: inst.lastError,
    };
  });
}

export async function refreshFlexDiscovery(
  forceReprobe = false,
): Promise<{ instances: FlexInstanceInfo[]; scannedEndpoints: number }> {
  const candidates = buildCandidateEndpoints(getServers());
  const modelInfo = getModelInfo();
  const now = Date.now();

  const candidateIds = new Set(candidates.map((c) => c.id));
  for (const existingId of trackedInstances.keys()) {
    if (!candidateIds.has(existingId)) {
      trackedInstances.delete(existingId);
    }
  }

  await Promise.all(
    candidates.map(async (candidate) => {
      const classification = classifyFromModelInfo(candidate, modelInfo);

      if (classification === "flex") {
        probeCache.set(candidate.id, { isFlex: true, probedAt: now });
        const tracked = ensureTracked(candidate);
        if (!tracked.latestSnapshot || forceReprobe) {
          const result = await fetchTelemetryFromUrl(candidate.telemetryUrl);
          if (result.ok) {
            recordSnapshot(tracked, result.snapshot);
          } else {
            tracked.online = false;
            tracked.lastError = result.error;
          }
        }
        return;
      }

      if (classification === "other" && !forceReprobe) {
        probeCache.set(candidate.id, { isFlex: false, probedAt: now });
        return;
      }

      if (trackedInstances.has(candidate.id)) {
        ensureTracked(candidate);
        return;
      }

      const cached = probeCache.get(candidate.id);
      if (
        !forceReprobe &&
        cached &&
        now - cached.probedAt < PROBE_COOLDOWN_MS
      ) {
        return;
      }

      const result = await fetchTelemetryFromUrl(candidate.telemetryUrl, 3000);
      if (result.ok) {
        probeCache.set(candidate.id, { isFlex: true, probedAt: now });
        const tracked = ensureTracked(candidate);
        recordSnapshot(tracked, result.snapshot);
      } else {
        probeCache.set(candidate.id, { isFlex: false, probedAt: now });
      }
    }),
  );

  return {
    instances: getFlexInstances(),
    scannedEndpoints: candidates.length,
  };
}

export function getFlexInstances(): FlexInstanceInfo[] {
  return formatInstanceLabels(Array.from(trackedInstances.values()));
}

export function getScannedEndpointCount(): number {
  return buildCandidateEndpoints(getServers()).length;
}

function findTrackedInstanceForModel(modelName: string): TrackedInstance | null {
  if (!modelName) return null;
  for (const inst of trackedInstances.values()) {
    if (inst.candidate.models.includes(modelName)) {
      return inst;
    }
  }
  const match = selectModel(modelName);
  if (match) {
    const normalized = normalizeBaseUrl(match.model.url);
    if (normalized) {
      return trackedInstances.get(normalized.baseUrl) ?? null;
    }
  }
  return null;
}

export function findFlexInstanceForModel(
  modelName: string,
): FlexInstanceInfo | null {
  const tracked = findTrackedInstanceForModel(modelName);
  if (!tracked) return null;
  return getFlexInstances().find((i) => i.id === tracked.candidate.id) ?? null;
}

export function getLatestFlexTelemetry(
  id: string,
  userId?: string | null,
): {
  instance: FlexInstanceInfo;
  snapshot: SanitizedFlexTelemetrySnapshot | null;
} | null {
  const tracked = trackedInstances.get(id);
  if (!tracked) return null;
  const info = getFlexInstances().find((i) => i.id === id);
  if (!info) return null;
  return {
    instance: info,
    snapshot: tracked.latestSnapshot
      ? sanitizeSnapshotForUser(tracked.latestSnapshot, userId)
      : null,
  };
}

export async function fetchLiveFlexTelemetry(
  id: string,
  userId?: string | null,
): Promise<{
  instance: FlexInstanceInfo;
  snapshot: SanitizedFlexTelemetrySnapshot | null;
} | null> {
  const tracked = trackedInstances.get(id);
  if (!tracked) return null;

  const result = await fetchTelemetryFromUrl(tracked.candidate.telemetryUrl);
  if (result.ok) {
    recordSnapshot(tracked, result.snapshot);
  } else {
    tracked.online = false;
    tracked.lastPolledAtMs = Date.now();
    tracked.lastError = result.error;
  }

  return getLatestFlexTelemetry(id, userId);
}

export async function getFlexJobStatusForUser(options: {
  userId: string;
  instanceId?: string;
  model?: string;
  requestId?: string;
}): Promise<FlexJobStatusResponse> {
  const owner = options.requestId
    ? resolveRequestForUser(options.userId, options.requestId)
    : null;

  let tracked: TrackedInstance | null = null;
  if (options.instanceId) {
    tracked = trackedInstances.get(options.instanceId) ?? null;
  }
  if (!tracked && options.model) {
    tracked = findTrackedInstanceForModel(options.model);
  }
  if (!tracked && owner?.model) {
    tracked = findTrackedInstanceForModel(owner.model);
  }
  if (!tracked && owner) {
    for (const inst of trackedInstances.values()) {
      if (
        inst.latestSnapshot?.jobs?.some((j) => j.request_id === owner.requestId)
      ) {
        tracked = inst;
        break;
      }
    }
  }

  if (!tracked) {
    return {
      instanceId: null,
      instanceLabel: null,
      online: false,
      serverState: null,
      activeModel: null,
      activeModelType: null,
      job: null,
      queueLength: 0,
      aheadCount: 0,
      estimatedWaitSec: 0,
      hotSwap: null,
      imageGeneration: null,
    };
  }

  if (Date.now() - tracked.lastPolledAtMs > LIVE_JOB_STATUS_STALE_MS) {
    const result = await fetchTelemetryFromUrl(tracked.candidate.telemetryUrl);
    if (result.ok) {
      recordSnapshot(tracked, result.snapshot);
    } else {
      tracked.online = false;
      tracked.lastPolledAtMs = Date.now();
      tracked.lastError = result.error;
    }
  }

  const info = getFlexInstances().find((i) => i.id === tracked!.candidate.id);
  const raw = tracked.latestSnapshot;
  const sanitizedJobs = raw ? sanitizeJobsForUser(raw.jobs, options.userId) : [];

  let matchedJob: SanitizedOwnFlexJob | null = null;
  if (owner) {
    const found = sanitizedJobs.find(
      (j): j is SanitizedOwnFlexJob =>
        j.is_mine && j.request_id === owner.requestId,
    );
    matchedJob = found ?? null;
  }

  const queueLength = sanitizedJobs.length;
  const aheadCount = matchedJob ? matchedJob.queue_pos : queueLength;

  return {
    instanceId: info?.id ?? tracked.candidate.id,
    instanceLabel: info?.label ?? tracked.candidate.serverName,
    online: tracked.online,
    serverState: raw?.server_state ?? null,
    activeModel: raw?.active_model?.id ?? null,
    activeModelType: raw?.active_model?.type ?? null,
    job: matchedJob,
    queueLength,
    aheadCount,
    estimatedWaitSec: raw?.queue_and_concurrency?.estimated_wait_sec ?? 0,
    hotSwap: raw?.hot_swap ?? null,
    imageGeneration: raw?.image_generation ?? null,
  };
}

export async function cancelFlexJobForUser(options: {
  userId: string;
  requestId: string;
  instanceId?: string;
}): Promise<{
  ok: boolean;
  status: number;
  data: Record<string, unknown>;
}> {
  const owner = resolveRequestForUser(options.userId, options.requestId);
  if (!owner) {
    // Do not reveal whether another user owns this request_id
    return {
      ok: false,
      status: 404,
      data: { error: "Job not found" },
    };
  }

  let tracked: TrackedInstance | null = null;
  if (options.instanceId) {
    tracked = trackedInstances.get(options.instanceId) ?? null;
  }
  if (!tracked && owner.model) {
    tracked = findTrackedInstanceForModel(owner.model);
  }
  if (!tracked) {
    for (const inst of trackedInstances.values()) {
      if (
        inst.latestSnapshot?.jobs?.some((j) => j.request_id === owner.requestId)
      ) {
        tracked = inst;
        break;
      }
    }
  }

  if (!tracked) {
    return {
      ok: false,
      status: 404,
      data: { error: "Target flex-rocm-inference instance not found" },
    };
  }

  const cancelUrl = `${tracked.candidate.jobsBaseUrl}/${encodeURIComponent(owner.requestId)}/cancel`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), CANCEL_TIMEOUT_MS);

  try {
    const response = await fetch(cancelUrl, {
      method: "POST",
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    clearTimeout(timeoutId);

    let data: Record<string, unknown> = {};
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      data = { status: response.ok ? "cancelling" : "error" };
    }

    if (response.ok) {
      const refreshed = await fetchTelemetryFromUrl(
        tracked.candidate.telemetryUrl,
      );
      if (refreshed.ok) {
        recordSnapshot(tracked, refreshed.snapshot);
      }
    }

    return {
      ok: response.ok,
      status: response.status,
      data,
    };
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    const message =
      err instanceof Error
        ? err.name === "AbortError"
          ? "Job cancel request timed out"
          : err.message
        : "Failed to contact flex-rocm-inference instance";
    return {
      ok: false,
      status: 502,
      data: { error: message },
    };
  }
}

export function getFlexCandidateEndpoint(id?: string): CandidateEndpoint | null {
  if (id) {
    return trackedInstances.get(id)?.candidate ?? null;
  }
  const all = Array.from(trackedInstances.values());
  const online = all.find((inst) => inst.online);
  return (online ?? all[0])?.candidate ?? null;
}

export function getFlexModelSwitchState(id: string): FlexModelSwitchState | null {
  const tracked = trackedInstances.get(id);
  if (!tracked) return null;
  return { ...tracked.switchState };
}

export function buildSwitchModelPayload(
  targetModel: string,
  options: FlexModelSwitchOptions = {},
): Record<string, unknown> {
  const payload: Record<string, unknown> = { model: targetModel };
  if (typeof options.lora === "string" && options.lora.trim().length > 0) {
    payload.lora = options.lora.trim();
  }
  if (typeof options.mergeOnLoad === "boolean") {
    payload.merge_on_load = options.mergeOnLoad;
  }
  return payload;
}

export function startFlexModelSwitch(
  id: string,
  targetModel: string,
  options: FlexModelSwitchOptions = {},
): {
  ok: boolean;
  status: number;
  data: Record<string, unknown>;
} | null {
  const tracked = trackedInstances.get(id);
  if (!tracked) return null;

  if (tracked.switchState.in_progress) {
    return {
      ok: false,
      status: 409,
      data: {
        error: "A model switch or LoRA bake is already in progress on this instance",
        switch_state: { ...tracked.switchState },
      },
    };
  }

  // The upstream switch can remain pending while weights are loaded/baked. Start it
  // in the background and let telemetry + abliterate status polling report progress.
  void switchFlexModel(id, targetModel, options)
    .then((result) => {
      if (result && !result.ok) {
        console.error(
          `[FLEX MODEL SWITCH] background switch failed status=${result.status}: ${JSON.stringify(result.data)}`,
        );
      }
    })
    .catch((error: unknown) => {
      console.error("[FLEX MODEL SWITCH] background switch failed:", error);
    });

  return {
    ok: true,
    status: 202,
    data: {
      status: "accepted",
      target_model: targetModel,
      lora: options.lora?.trim() || undefined,
      merge_on_load: Boolean(options.mergeOnLoad),
    },
  };
}

export async function switchFlexModel(
  id: string,
  targetModel: string,
  options: FlexModelSwitchOptions = {},
): Promise<{
  ok: boolean;
  status: number;
  data: Record<string, unknown>;
} | null> {
  const tracked = trackedInstances.get(id);
  if (!tracked) return null;

  const payload = buildSwitchModelPayload(targetModel, options);
  tracked.switchState = {
    in_progress: true,
    target_model: targetModel,
    lora: typeof payload.lora === "string" ? payload.lora : null,
    merge_on_load: Boolean(options.mergeOnLoad),
    started_at_ms: Date.now(),
    finished_at_ms: null,
    last_error: null,
    last_result: null,
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), SWITCH_TIMEOUT_MS);

  try {
    const response = await fetch(tracked.candidate.switchUrl, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });
    clearTimeout(timeoutId);

    let data: Record<string, unknown> = {};
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      data = { status: response.ok ? "success" : "error" };
    }

    if (response.ok) {
      tracked.switchState = {
        ...tracked.switchState,
        in_progress: false,
        finished_at_ms: Date.now(),
        last_error: null,
        last_result: data,
      };
      const refreshed = await fetchTelemetryFromUrl(
        tracked.candidate.telemetryUrl,
      );
      if (refreshed.ok) {
        recordSnapshot(tracked, refreshed.snapshot);
      }
    } else {
      const errObj = data.error as Record<string, unknown> | string | undefined;
      const errMsg =
        (typeof errObj === "object" && errObj && typeof errObj.message === "string"
          ? errObj.message
          : typeof errObj === "string"
            ? errObj
            : null) || `Model switch failed (HTTP ${response.status})`;
      tracked.switchState = {
        ...tracked.switchState,
        in_progress: false,
        finished_at_ms: Date.now(),
        last_error: errMsg,
        last_result: data,
      };
    }

    return {
      ok: response.ok,
      status: response.status,
      data,
    };
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    const message =
      err instanceof Error
        ? err.name === "AbortError"
          ? "Model hot-swap request timed out"
          : err.message
        : "Failed to contact flex-rocm-inference instance";
    tracked.switchState = {
      ...tracked.switchState,
      in_progress: false,
      finished_at_ms: Date.now(),
      last_error: message,
      last_result: null,
    };
    return {
      ok: false,
      status: 502,
      data: { error: message },
    };
  }
}

export function getFlexTelemetryHistory(
  id: string,
  sinceMs?: number,
): FlexHistoryPoint[] | null {
  const tracked = trackedInstances.get(id);
  if (!tracked) return null;
  if (sinceMs !== undefined && !isNaN(sinceMs)) {
    return tracked.history.filter((p) => p.timestamp_ms > sinceMs);
  }
  return [...tracked.history];
}

export async function purgeFlexCache(
  id: string,
  options: { all?: boolean; sessionId?: string } = { all: true },
): Promise<{
  ok: boolean;
  status: number;
  data: Record<string, unknown>;
} | null> {
  const tracked = trackedInstances.get(id);
  if (!tracked) return null;

  const payload =
    options.sessionId && !options.all
      ? { session_id: options.sessionId }
      : { all: true };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), PURGE_TIMEOUT_MS);

  try {
    const response = await fetch(tracked.candidate.purgeUrl, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });
    clearTimeout(timeoutId);

    let data: Record<string, unknown> = {};
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      data = { status: response.ok ? "ok" : "error" };
    }

    if (response.ok) {
      const refreshed = await fetchTelemetryFromUrl(
        tracked.candidate.telemetryUrl,
      );
      if (refreshed.ok) {
        recordSnapshot(tracked, refreshed.snapshot);
      }
    }

    return {
      ok: response.ok,
      status: response.status,
      data,
    };
  } catch (err: unknown) {
    clearTimeout(timeoutId);
    const message =
      err instanceof Error
        ? err.name === "AbortError"
          ? "Cache purge request timed out"
          : err.message
        : "Failed to contact flex-rocm-inference instance";
    return {
      ok: false,
      status: 502,
      data: { error: message },
    };
  }
}

async function pollTrackedInstances(): Promise<void> {
  const instances = Array.from(trackedInstances.values());
  if (instances.length > 0) {
    await Promise.all(
      instances.map(async (inst) => {
        const result = await fetchTelemetryFromUrl(inst.candidate.telemetryUrl);
        if (result.ok) {
          recordSnapshot(inst, result.snapshot);
        } else {
          inst.online = false;
          inst.lastPolledAtMs = Date.now();
          inst.lastError = result.error;
        }
      }),
    );
  }

  if (pollingActive) {
    pollTimer = setTimeout(pollTrackedInstances, POLL_INTERVAL_MS);
  }
}

export function startFlexTelemetryPolling(): void {
  if (pollingActive) return;
  pollingActive = true;

  setTimeout(() => {
    refreshFlexDiscovery(false)
      .catch(() => {})
      .finally(() => {
        if (pollingActive) {
          pollTimer = setTimeout(pollTrackedInstances, POLL_INTERVAL_MS);
        }
      });
  }, 1500);

  discoveryTimer = setInterval(() => {
    refreshFlexDiscovery(false).catch(() => {});
  }, DISCOVERY_INTERVAL_MS);
}

export interface AggregatedVisionCapabilities {
  hasImageModel: boolean;
  inpaintCropStitch: { available: boolean; maxOutputDim?: number; reason?: string };
  magicEraser: { available: boolean; shadowAware: boolean; reason?: string };
  segment: { available: boolean; model?: string; reason?: string };
  cutout: { available: boolean; model?: string; reason?: string };
}

/**
 * Aggregates vision tool capabilities across all online flex-rocm-inference instances
 * and configured image models. Auxiliary vision models (SAM 2.1, BiRefNet) stay hidden
 * from the user-facing model dropdown and are discovered purely as capabilities here.
 */
export function getAggregatedVisionCapabilities(): AggregatedVisionCapabilities {
  const modelInfo = getModelInfo();
  const hasImageModel = getServers().some((s) =>
    s.models.some((m) => modelInfo[m.name]?.type === "image"),
  );

  let cropAvailable = false;
  let cropMaxDim: number | undefined;
  let eraseAvailable = false;
  let eraseShadowAware = false;
  let segAvailable = false;
  let segModel: string | undefined;
  let segReason: string | undefined;
  let cutAvailable = false;
  let cutModel: string | undefined;
  let cutReason: string | undefined;
  let sawAnyOnlineFlex = false;

  for (const inst of trackedInstances.values()) {
    if (!inst.online || !inst.latestSnapshot) continue;
    sawAnyOnlineFlex = true;
    const vt = inst.latestSnapshot.vision_tools;
    if (!vt) continue;

    if (vt.inpaint_crop_stitch?.available) {
      cropAvailable = true;
      if (typeof vt.inpaint_crop_stitch.max_output_dim === "number") {
        cropMaxDim = Math.max(cropMaxDim ?? 0, vt.inpaint_crop_stitch.max_output_dim);
      }
    }
    if (vt.magic_eraser?.available) {
      eraseAvailable = true;
      if (vt.magic_eraser.shadow_aware) eraseShadowAware = true;
    }
    if (vt.segment?.available) {
      segAvailable = true;
      segModel = vt.segment.model || segModel;
    } else if (vt.segment?.reason && !segReason) {
      segReason = vt.segment.reason;
    }
    if (vt.cutout?.available) {
      cutAvailable = true;
      cutModel = vt.cutout.model || cutModel;
    } else if (vt.cutout?.reason && !cutReason) {
      cutReason = vt.cutout.reason;
    }
  }

  // Fallback: Magic Eraser can run on any configured image model (gateway supplies a default
  // removal prompt if empty), while full-res 4K Crop-and-Stitch requires a flex server reporting vision_tools.
  const canRunImage = hasImageModel;
  const cropAvailableEffective = canRunImage && (cropAvailable || !sawAnyOnlineFlex);
  return {
    hasImageModel,
    inpaintCropStitch: {
      available: cropAvailableEffective,
      ...(cropMaxDim ? { maxOutputDim: cropMaxDim } : {}),
      ...(!canRunImage
        ? { reason: "No image model is configured on any connected server." }
        : !cropAvailableEffective
          ? {
              reason:
                "Connected flex-rocm-inference server does not report full-res Crop-and-Stitch yet. Rebuild and restart flex-cli to enable 4K lossless stitching.",
            }
          : {}),
    },
    magicEraser: {
      available: canRunImage,
      shadowAware: eraseShadowAware || !sawAnyOnlineFlex,
      ...(!canRunImage ? { reason: "No image model is configured on any connected server." } : {}),
    },
    segment: {
      available: segAvailable,
      ...(segModel ? { model: segModel } : {}),
      ...(!segAvailable
        ? { reason: segReason || "Smart Select unavailable — no connected server provides a segmentation model (SAM 2.1)." }
        : {}),
    },
    cutout: {
      available: cutAvailable,
      ...(cutModel ? { model: cutModel } : {}),
      ...(!cutAvailable
        ? { reason: cutReason || "Subject Cutout unavailable — no connected server provides a cutout model (BiRefNet)." }
        : {}),
    },
  };
}

/**
 * Resolve the base URL of an online flex-rocm-inference instance that advertises
 * an active BiRefNet cutout engine (hidden from user-facing model lists).
 */
export function findCutoutServerBaseUrl(): { baseUrl: string; model: string } | null {
  for (const inst of trackedInstances.values()) {
    if (!inst.online || !inst.latestSnapshot) continue;
    const cutout = inst.latestSnapshot.vision_tools?.cutout;
    if (cutout?.available) {
      return {
        baseUrl: inst.candidate.baseUrl,
        model: cutout.model || "BiRefNet",
      };
    }
  }
  return null;
}

/**
 * Resolve the base URL of an online flex-rocm-inference instance that advertises
 * an active SAM 2.1 interactive segmentation engine (hidden from user-facing model lists).
 */
export function findSegmentServerBaseUrl(): { baseUrl: string; model: string } | null {
  for (const inst of trackedInstances.values()) {
    if (!inst.online || !inst.latestSnapshot) continue;
    const segment = inst.latestSnapshot.vision_tools?.segment;
    if (segment?.available) {
      return {
        baseUrl: inst.candidate.baseUrl,
        model: segment.model || "sam2.1",
      };
    }
  }
  return null;
}

export function stopFlexTelemetryPolling(): void {
  pollingActive = false;
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  if (discoveryTimer) {
    clearInterval(discoveryTimer);
    discoveryTimer = null;
  }
}
