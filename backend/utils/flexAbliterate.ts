import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import config from "../config";
import {
  CandidateEndpoint,
  fetchLiveFlexTelemetry,
  getFlexCandidateEndpoint,
  getFlexInstances,
  getFlexModelSwitchState,
  refreshFlexDiscovery,
} from "./flexTelemetry";
import {
  FlexAbliterateJob,
  FlexActivateTrialRequest,
  FlexActiveSweepSummary,
  FlexExtractRequest,
  FlexLoraDeleteRequest,
  FlexLoraLoadRequest,
  FlexLoraSaveRequest,
  FlexLoraSelectRequest,
  FlexSavedSweepSnapshot,
  FlexSweepRequest,
} from "../types/flexAbliterate";

const STATUS_TIMEOUT_MS = 25000;
const LORA_ACTION_TIMEOUT_MS = 30000;
const LORA_IO_TIMEOUT_MS = 300000;
const TRIAL_ACTIVATE_TIMEOUT_MS = 600000;
const ACTIVE_JOBS_CACHE_TTL_MS = 2000;

function getLastSweepSnapshotPath(instanceId: string): string {
  const hash = crypto
    .createHash("sha256")
    .update(instanceId)
    .digest("hex")
    .slice(0, 16);
  return path.join(
    config.flexDatasetsDir,
    ".last_sweep_runs",
    `last_sweep_${hash}.json`,
  );
}

function saveLastSweepSnapshot(
  instanceId: string,
  activeModel: string,
  job: FlexAbliterateJob,
): void {
  try {
    const filePath = getLastSweepSnapshotPath(instanceId);
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    if (process.platform !== "win32") {
      try { fs.chmodSync(dir, 0o777); } catch { /* ignore */ }
    }
    const snapshot: FlexSavedSweepSnapshot = {
      saved_at: new Date().toISOString(),
      instance_id: instanceId,
      model_id: job.model_id || activeModel || "",
      job: {
        ...job,
        running: false,
      },
    };
    fs.writeFileSync(filePath, JSON.stringify(snapshot, null, 2), "utf8");
    if (process.platform !== "win32") {
      try { fs.chmodSync(filePath, 0o666); } catch { /* ignore */ }
    }
  } catch {
    // Non-fatal snapshot persistence
  }
}

function loadLastSweepSnapshot(
  instanceId: string,
): FlexSavedSweepSnapshot | null {
  try {
    const filePath = getLastSweepSnapshotPath(instanceId);
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as FlexSavedSweepSnapshot;
    if (parsed && parsed.job && Array.isArray(parsed.job.pareto_trials)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

let activeJobsCache: { fetchedAtMs: number; jobs: FlexActiveSweepSummary[] } | null =
  null;
const jobStartedAtMsByInstance = new Map<string, number>();

export interface FlexProxyResult {
  ok: boolean;
  status: number;
  data: Record<string, unknown>;
}

export async function resolveFlexEndpoint(
  instanceId?: string,
): Promise<CandidateEndpoint | null> {
  const existing = getFlexCandidateEndpoint(instanceId);
  if (existing) return existing;

  await refreshFlexDiscovery(false);
  return getFlexCandidateEndpoint(instanceId);
}

async function callUpstreamAbliterate(
  candidate: CandidateEndpoint,
  subpath: string,
  options: {
    method: "GET" | "POST" | "DELETE";
    body?: Record<string, unknown>;
    timeoutMs: number;
    attachGatewayMeta?: boolean;
    refreshTelemetryOnOk?: boolean;
  },
): Promise<FlexProxyResult> {
  const url = `${candidate.abliterateBaseUrl}${subpath}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), options.timeoutMs);

  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    let serializedBody: string | undefined;
    if (options.body !== undefined) {
      headers["Content-Type"] = "application/json";
      serializedBody = JSON.stringify(options.body);
    }

    const response = await fetch(url, {
      method: options.method,
      signal: controller.signal,
      headers,
      body: serializedBody,
    });
    clearTimeout(timeoutId);

    let data: Record<string, unknown> = {};
    try {
      const parsed: unknown = await response.json();
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        data = parsed as Record<string, unknown>;
      } else {
        data = { data: parsed };
      }
    } catch {
      data = {
        ok: response.ok,
        error: response.ok
          ? undefined
          : `Upstream returned HTTP ${response.status}`,
      };
    }

    if (response.ok && options.attachGatewayMeta) {
      let job = data.job as FlexAbliterateJob | undefined;
      if (job && typeof job === "object") {
        const upstreamStarted =
          typeof job.started_at_ms === "number" &&
          Number.isFinite(job.started_at_ms) &&
          job.started_at_ms > 0
            ? job.started_at_ms
            : null;
        if (job.running === true) {
          const effectiveStart =
            upstreamStarted ??
            jobStartedAtMsByInstance.get(candidate.id) ??
            Date.now();
          jobStartedAtMsByInstance.set(candidate.id, effectiveStart);
          if (upstreamStarted === null) {
            job = { ...job, started_at_ms: effectiveStart };
            data = { ...data, job };
          }
        } else {
          jobStartedAtMsByInstance.delete(candidate.id);
        }
      }
      const activeModel =
        typeof data.active_model === "string" ? data.active_model : "";
      if (job && Array.isArray(job.pareto_trials) && job.pareto_trials.length > 0) {
        saveLastSweepSnapshot(candidate.id, activeModel, job);
      }
      const lastSavedSweep =
        !job || !Array.isArray(job.pareto_trials) || job.pareto_trials.length === 0
          ? loadLastSweepSnapshot(candidate.id)
          : null;

      data = {
        ...data,
        instance_id: candidate.id,
        switch_state: getFlexModelSwitchState(candidate.id),
        last_saved_sweep: lastSavedSweep,
      };
    }

    if (response.ok && options.refreshTelemetryOnOk) {
      void fetchLiveFlexTelemetry(candidate.id).catch(() => {});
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
          ? "Flex abliterate request timed out"
          : err.message
        : "Failed to contact flex-rocm-inference instance";
    return {
      ok: false,
      status: 502,
      data: { error: message },
    };
  }
}

export async function getFlexAbliterateStatus(
  instanceId?: string,
): Promise<FlexProxyResult | null> {
  const candidate = await resolveFlexEndpoint(instanceId);
  if (!candidate) return null;

  return callUpstreamAbliterate(candidate, "/status", {
    method: "GET",
    timeoutMs: STATUS_TIMEOUT_MS,
    attachGatewayMeta: true,
  });
}

export async function loadFlexLora(
  instanceId: string | undefined,
  payload: FlexLoraLoadRequest,
): Promise<FlexProxyResult | null> {
  const candidate = await resolveFlexEndpoint(instanceId);
  if (!candidate) return null;

  const body: Record<string, unknown> = { path: payload.path };
  if (payload.id) body.id = payload.id;
  if (payload.model_id) body.model_id = payload.model_id;
  if (typeof payload.activate === "boolean") body.activate = payload.activate;
  if (typeof payload.scale === "number" && Number.isFinite(payload.scale)) {
    body.scale = payload.scale;
  }

  return callUpstreamAbliterate(candidate, "/loras/load", {
    method: "POST",
    body,
    timeoutMs: LORA_IO_TIMEOUT_MS,
    attachGatewayMeta: true,
    refreshTelemetryOnOk: true,
  });
}

export async function selectFlexLora(
  instanceId: string | undefined,
  payload: FlexLoraSelectRequest,
): Promise<FlexProxyResult | null> {
  const candidate = await resolveFlexEndpoint(instanceId);
  if (!candidate) return null;

  const body: Record<string, unknown> = { lora: payload.lora };
  if (payload.model_id) body.model_id = payload.model_id;
  if (typeof payload.scale === "number" && Number.isFinite(payload.scale)) {
    body.scale = payload.scale;
  }

  return callUpstreamAbliterate(candidate, "/loras/select", {
    method: "POST",
    body,
    timeoutMs: LORA_ACTION_TIMEOUT_MS,
    attachGatewayMeta: true,
    refreshTelemetryOnOk: true,
  });
}

export async function saveFlexLora(
  instanceId: string | undefined,
  payload: FlexLoraSaveRequest,
): Promise<FlexProxyResult | null> {
  const candidate = await resolveFlexEndpoint(instanceId);
  if (!candidate) return null;

  const body: Record<string, unknown> = {};
  if (typeof payload.id === "string") body.id = payload.id;
  if (payload.out_dir) body.out_dir = payload.out_dir;
  if (payload.model_id) body.model_id = payload.model_id;

  return callUpstreamAbliterate(candidate, "/loras/save", {
    method: "POST",
    body,
    timeoutMs: LORA_IO_TIMEOUT_MS,
  });
}

export async function deleteFlexLora(
  instanceId: string | undefined,
  payload: FlexLoraDeleteRequest,
): Promise<FlexProxyResult | null> {
  const candidate = await resolveFlexEndpoint(instanceId);
  if (!candidate) return null;

  const body: Record<string, unknown> = { id: payload.id };
  if (payload.model_id) body.model_id = payload.model_id;

  return callUpstreamAbliterate(candidate, "/loras/delete", {
    method: "POST",
    body,
    timeoutMs: LORA_ACTION_TIMEOUT_MS,
    attachGatewayMeta: true,
    refreshTelemetryOnOk: true,
  });
}

export async function startFlexSweep(
  instanceId: string | undefined,
  payload: FlexSweepRequest,
): Promise<FlexProxyResult | null> {
  const candidate = await resolveFlexEndpoint(instanceId);
  if (!candidate) return null;

  activeJobsCache = null;
  const res = await callUpstreamAbliterate(candidate, "/sweep", {
    method: "POST",
    body: payload as unknown as Record<string, unknown>,
    timeoutMs: LORA_ACTION_TIMEOUT_MS,
    attachGatewayMeta: true,
  });
  if (res.ok) {
    jobStartedAtMsByInstance.set(candidate.id, Date.now());
  }
  return res;
}

export async function startFlexExtract(
  instanceId: string | undefined,
  payload: FlexExtractRequest,
): Promise<FlexProxyResult | null> {
  const candidate = await resolveFlexEndpoint(instanceId);
  if (!candidate) return null;

  activeJobsCache = null;
  const res = await callUpstreamAbliterate(candidate, "/extract", {
    method: "POST",
    body: payload as unknown as Record<string, unknown>,
    timeoutMs: LORA_ACTION_TIMEOUT_MS,
    attachGatewayMeta: true,
  });
  if (res.ok) {
    jobStartedAtMsByInstance.set(candidate.id, Date.now());
  }
  return res;
}

export async function stopFlexAbliterateJob(
  instanceId: string | undefined,
): Promise<FlexProxyResult | null> {
  const candidate = await resolveFlexEndpoint(instanceId);
  if (!candidate) return null;

  activeJobsCache = null;
  return callUpstreamAbliterate(candidate, "/stop", {
    method: "POST",
    body: {},
    timeoutMs: LORA_ACTION_TIMEOUT_MS,
  });
}

export async function activateFlexTrial(
  instanceId: string | undefined,
  payload: FlexActivateTrialRequest,
): Promise<FlexProxyResult | null> {
  const candidate = await resolveFlexEndpoint(instanceId);
  if (!candidate) return null;

  const body: Record<string, unknown> = { trial_id: payload.trial_id };
  if (payload.lora_id && payload.lora_id.trim()) {
    body.lora_id = payload.lora_id.trim();
  }

  return callUpstreamAbliterate(candidate, "/trials/activate", {
    method: "POST",
    body,
    timeoutMs: TRIAL_ACTIVATE_TIMEOUT_MS,
    attachGatewayMeta: true,
    refreshTelemetryOnOk: true,
  });
}

export function clearActiveFlexJobsCache(): void {
  activeJobsCache = null;
}

export async function getActiveFlexAbliterateJobs(): Promise<
  FlexActiveSweepSummary[]
> {
  const now = Date.now();
  if (activeJobsCache && now - activeJobsCache.fetchedAtMs < ACTIVE_JOBS_CACHE_TTL_MS) {
    return activeJobsCache.jobs;
  }

  const instances = getFlexInstances().filter((inst) => inst.online);
  if (instances.length === 0) {
    activeJobsCache = { fetchedAtMs: now, jobs: [] };
    return [];
  }

  const results = await Promise.all(
    instances.map(async (inst) => {
      const res = await getFlexAbliterateStatus(inst.id);
      if (!res || !res.ok) return null;
      const job = res.data.job as FlexAbliterateJob | undefined;
      if (!job || job.running !== true) return null;
      const summary: FlexActiveSweepSummary = {
        instance_id: inst.id,
        instance_label: inst.label,
        active_model:
          typeof res.data.active_model === "string"
            ? res.data.active_model
            : inst.activeModel || "",
        job,
      };
      return summary;
    }),
  );

  const activeJobs = results.filter(
    (entry): entry is FlexActiveSweepSummary => entry !== null,
  );
  activeJobsCache = { fetchedAtMs: Date.now(), jobs: activeJobs };
  return activeJobs;
}
