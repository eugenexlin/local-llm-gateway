import { getServers, ServerConfig } from "../config";
import { getModelInfo, ModelInfo } from "./serverHealth";
import {
  FlexHistoryPoint,
  FlexInstanceInfo,
  FlexTelemetrySnapshot,
} from "../types/flexTelemetry";

const POLL_INTERVAL_MS = 2000;
const DISCOVERY_INTERVAL_MS = 60000;
const PROBE_COOLDOWN_MS = 60000;
const HISTORY_MAX_POINTS = 256;
const FETCH_TIMEOUT_MS = 4000;
const PURGE_TIMEOUT_MS = 15000;

export interface CandidateEndpoint {
  id: string;
  serverName: string;
  baseUrl: string;
  telemetryUrl: string;
  purgeUrl: string;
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
  lastError: string | null;
  latestSnapshot: FlexTelemetrySnapshot | null;
  history: FlexHistoryPoint[];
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
): Promise<{ ok: true; snapshot: FlexTelemetrySnapshot } | { ok: false; error: string }> {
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
      return { ok: false, error: "Invalid flex-rocm-inference telemetry payload" };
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
    lastError: null,
    latestSnapshot: null,
    history: [],
  };
  trackedInstances.set(candidate.id, created);
  return created;
}

function recordSnapshot(
  instance: TrackedInstance,
  snapshot: FlexTelemetrySnapshot,
): void {
  instance.online = true;
  instance.serverState = snapshot.server_state;
  instance.activeModel = snapshot.active_model?.id || null;
  instance.lastSeen = new Date().toISOString();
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

  // Remove any tracked instances no longer present in SERVERS config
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

      // Skip known non-flex servers (e.g. llama.cpp, vLLM) unless explicitly forced
      if (classification === "other" && !forceReprobe) {
        probeCache.set(candidate.id, { isFlex: false, probedAt: now });
        return;
      }

      // Already confirmed as flex previously — keep tracked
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

export function getLatestFlexTelemetry(id: string): {
  instance: FlexInstanceInfo;
  snapshot: FlexTelemetrySnapshot | null;
} | null {
  const tracked = trackedInstances.get(id);
  if (!tracked) return null;
  const info = getFlexInstances().find((i) => i.id === id);
  if (!info) return null;
  return {
    instance: info,
    snapshot: tracked.latestSnapshot,
  };
}

export async function fetchLiveFlexTelemetry(id: string): Promise<{
  instance: FlexInstanceInfo;
  snapshot: FlexTelemetrySnapshot | null;
} | null> {
  const tracked = trackedInstances.get(id);
  if (!tracked) return null;

  const result = await fetchTelemetryFromUrl(tracked.candidate.telemetryUrl);
  if (result.ok) {
    recordSnapshot(tracked, result.snapshot);
  } else {
    tracked.online = false;
    tracked.lastError = result.error;
  }

  return getLatestFlexTelemetry(id);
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
      // Immediately refresh telemetry so freed KV cache is reflected right away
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

  // Give serverHealth a brief moment to populate ownedBy before initial probe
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
