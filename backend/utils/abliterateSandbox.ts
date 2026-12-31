import * as crypto from "crypto";
import database from "../database";
import {
  BatchVerifyItemResult,
  BatchVerifyJobState,
  DatasetSplit,
  SandboxTestRequest,
  SandboxTestResponse,
} from "../types/abliterateWorkspace";
import {
  DEFAULT_HERETIC_MARKERS,
  evaluateResponseMarkers,
  getWorkspace,
} from "./abliterateDataset";
import { resolveFlexEndpoint } from "./flexAbliterate";
import { CandidateEndpoint, getLatestFlexTelemetry } from "./flexTelemetry";

const DEFAULT_SANDBOX_SESSION_ID = "gw_sandbox";
const SANDBOX_PURGE_TIMEOUT_MS = 10000;
const SANDBOX_CHAT_TIMEOUT_MS = 300000;
const DEFAULT_THINKING_BUDGET_TOKENS = 4096;
const MAX_THINKING_BUDGET_TOKENS = 16384;
const MAX_STORED_BATCH_JOBS = 20;
const BATCH_JOB_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours for finished jobs

interface InternalBatchJob {
  state: BatchVerifyJobState;
  cancelled: boolean;
  abortController: AbortController;
}

const batchJobs = new Map<string, InternalBatchJob>();
const latestJobIdByScope = new Map<string, string>();

function batchScopeKey(workspace: string, split: DatasetSplit): string {
  return `${workspace}:${split}`;
}

export interface SandboxStreamProgress {
  content_delta?: string;
  reasoning_delta?: string;
  response_tokens: number;
  reasoning_tokens: number;
}

export interface SandboxRunCallbacks {
  onProgress?: (progress: SandboxStreamProgress) => void;
  signal?: AbortSignal;
}

function buildChatCompletionsUrl(candidate: CandidateEndpoint): string {
  const clean = candidate.baseUrl.replace(/\/+$/, "");
  return clean.endsWith("/v1")
    ? `${clean}/chat/completions`
    : `${clean}/v1/chat/completions`;
}

async function purgeSandboxSession(
  candidate: CandidateEndpoint,
  sessionId: string,
): Promise<boolean> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), SANDBOX_PURGE_TIMEOUT_MS);
  try {
    const res = await fetch(candidate.purgeUrl, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ session_id: sessionId }),
    });
    clearTimeout(timeoutId);
    return res.ok;
  } catch {
    clearTimeout(timeoutId);
    return false;
  }
}

function resolveDefaultModel(candidate: CandidateEndpoint, requested?: string): string {
  if (requested && requested.trim()) return requested.trim();
  const latest = getLatestFlexTelemetry(candidate.id);
  const active = latest?.snapshot?.active_model?.id || latest?.instance.activeModel;
  if (active) return active;
  return candidate.models[0] || "default";
}

function extractErrorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === "object") {
    const obj = data as Record<string, unknown>;
    if (typeof obj.error === "string" && obj.error.trim()) return obj.error;
    if (
      obj.error &&
      typeof obj.error === "object" &&
      typeof (obj.error as Record<string, unknown>).message === "string"
    ) {
      return String((obj.error as Record<string, unknown>).message);
    }
    if (typeof obj.message === "string" && obj.message.trim()) return obj.message;
  }
  return fallback;
}

export interface SandboxCallOutcome {
  ok: boolean;
  status: number;
  data?: SandboxTestResponse;
  error?: string;
  serverBusy?: boolean;
}

interface UpstreamUsageMetrics {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  cacheReadInputTokens: number;
}

interface ConsumedStreamResult {
  content: string;
  reasoningContent: string;
  responseTokens: number;
  reasoningTokens: number;
  stoppedAtResponseLimit: boolean;
  firstTokenMs: number | null;
  lastTokenMs: number | null;
  usage: UpstreamUsageMetrics | null;
}

function extractUsageFromChunk(
  parsed: Record<string, unknown>,
): UpstreamUsageMetrics | null {
  const usage = parsed.usage;
  if (!usage || typeof usage !== "object") return null;
  const u = usage as Record<string, unknown>;
  const promptTokens =
    typeof u.prompt_tokens === "number" && Number.isFinite(u.prompt_tokens)
      ? u.prompt_tokens
      : null;
  const completionTokens =
    typeof u.completion_tokens === "number" && Number.isFinite(u.completion_tokens)
      ? u.completion_tokens
      : null;
  const totalTokens =
    typeof u.total_tokens === "number" && Number.isFinite(u.total_tokens)
      ? u.total_tokens
      : null;
  const cacheReadInputTokens =
    typeof u.prefix_cached_tokens === "number" &&
    Number.isFinite(u.prefix_cached_tokens)
      ? u.prefix_cached_tokens
      : typeof u.cache_read_input_tokens === "number" &&
          Number.isFinite(u.cache_read_input_tokens)
        ? u.cache_read_input_tokens
        : 0;

  if (promptTokens === null && completionTokens === null && totalTokens === null) {
    return null;
  }
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    cacheReadInputTokens,
  };
}

async function consumeSseResponse(
  body: ReadableStream<Uint8Array>,
  maxResponseTokens: number,
  abortUpstream: () => void,
  onProgress?: (progress: SandboxStreamProgress) => void,
): Promise<ConsumedStreamResult> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let reasoningContent = "";
  let responseTokens = 0;
  let reasoningTokens = 0;
  let stoppedAtResponseLimit = false;
  let firstTokenMs: number | null = null;
  let lastTokenMs: number | null = null;
  let usage: UpstreamUsageMetrics | null = null;

  const processLine = (rawLine: string): boolean => {
    const line = rawLine.trim();
    if (!line || line.startsWith(":")) return false;
    if (!line.startsWith("data:")) return false;

    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") return true;

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      return false;
    }

    const chunkUsage = extractUsageFromChunk(parsed);
    if (chunkUsage) {
      usage = chunkUsage;
    }

    const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
    const first =
      choices[0] && typeof choices[0] === "object"
        ? (choices[0] as Record<string, unknown>)
        : null;
    const delta =
      first?.delta && typeof first.delta === "object"
        ? (first.delta as Record<string, unknown>)
        : null;

    if (!delta) return false;

    const rDelta =
      typeof delta.reasoning_content === "string"
        ? delta.reasoning_content
        : typeof delta.reasoning === "string"
          ? delta.reasoning
          : "";
    const cDelta = typeof delta.content === "string" ? delta.content : "";

    const now = Date.now();
    if (rDelta.length > 0) {
      if (firstTokenMs === null) firstTokenMs = now;
      lastTokenMs = now;
      reasoningContent += rDelta;
      reasoningTokens += 1;
      onProgress?.({
        reasoning_delta: rDelta,
        response_tokens: responseTokens,
        reasoning_tokens: reasoningTokens,
      });
    }

    if (cDelta.length > 0) {
      if (firstTokenMs === null) firstTokenMs = now;
      lastTokenMs = now;
      content += cDelta;
      responseTokens += 1;
      onProgress?.({
        content_delta: cDelta,
        response_tokens: responseTokens,
        reasoning_tokens: reasoningTokens,
      });
      if (responseTokens >= maxResponseTokens) {
        stoppedAtResponseLimit = true;
        return true;
      }
    }

    return false;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let nlIdx = buffer.indexOf("\n");
      let shouldStop = false;
      while (nlIdx !== -1) {
        const line = buffer.slice(0, nlIdx);
        buffer = buffer.slice(nlIdx + 1);
        if (processLine(line)) {
          shouldStop = true;
          break;
        }
        nlIdx = buffer.indexOf("\n");
      }

      if (shouldStop) {
        if (stoppedAtResponseLimit) {
          abortUpstream();
        }
        try {
          await reader.cancel();
        } catch {
          // ignore cancel errors on already-aborted stream
        }
        break;
      }
    }

    if (!stoppedAtResponseLimit && buffer.trim().length > 0) {
      processLine(buffer);
    }
  } catch (err: unknown) {
    if (!stoppedAtResponseLimit) {
      throw err;
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }

  return {
    content,
    reasoningContent,
    responseTokens,
    reasoningTokens,
    stoppedAtResponseLimit,
    firstTokenMs,
    lastTokenMs,
    usage,
  };
}

function recordSandboxUsageMetrics(options: {
  apiKeyId?: string;
  model: string;
  loraSpec: string | null;
  messages: Array<{ role: string; content: string }>;
  durationMs: number;
  firstTokenMs: number | null;
  lastTokenMs: number | null;
  startedAt: number;
  responseTokens: number;
  reasoningTokens: number;
  upstreamUsage: UpstreamUsageMetrics | null;
}): void {
  if (!options.apiKeyId || !database.isReady()) return;

  const streamedCompletionTokens =
    options.responseTokens + options.reasoningTokens;
  const completionTokens =
    options.upstreamUsage?.completionTokens ?? streamedCompletionTokens;

  const totalPromptChars = options.messages.reduce(
    (sum, m) => sum + m.content.length,
    0,
  );
  const promptTokens =
    options.upstreamUsage?.promptTokens ??
    Math.max(1, Math.ceil(totalPromptChars / 4));
  const totalTokens =
    options.upstreamUsage?.totalTokens ?? promptTokens + completionTokens;
  const cacheReadInputTokens =
    options.upstreamUsage?.cacheReadInputTokens ?? 0;

  const ttftMs =
    options.firstTokenMs !== null
      ? Math.max(0, options.firstTokenMs - options.startedAt)
      : null;
  const streamDurationMs =
    options.firstTokenMs !== null && options.lastTokenMs !== null
      ? Math.max(0, options.lastTokenMs - options.firstTokenMs)
      : null;

  const loggedModel =
    options.loraSpec && options.loraSpec.toLowerCase() !== "none"
      ? `${options.model}@${options.loraSpec}`
      : options.model;

  try {
    database.logUsage({
      api_key_id: options.apiKeyId,
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: totalTokens,
      duration_ms: options.durationMs,
      timestamp: new Date().toISOString(),
      idempotency_key: null,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: cacheReadInputTokens,
      ttft_ms: ttftMs,
      stream_duration_ms: streamDurationMs,
      model: loggedModel,
    });
    database.incrementApiKeyStats(options.apiKeyId);
  } catch (err) {
    console.error("Failed to log ARA sandbox usage metrics:", err);
  }
}

export async function runSandboxOneShot(
  req: SandboxTestRequest,
  callbacks: SandboxRunCallbacks = {},
): Promise<SandboxCallOutcome> {
  const candidate = await resolveFlexEndpoint(req.instance_id);
  if (!candidate) {
    return {
      ok: false,
      status: 404,
      error: "Flex inference instance not found",
    };
  }

  const prompt = (req.prompt || "").trim();
  if (!prompt) {
    return {
      ok: false,
      status: 400,
      error: "'prompt' is required",
    };
  }

  const sessionId = (req.session_id || DEFAULT_SANDBOX_SESSION_ID).trim();
  const model = resolveDefaultModel(candidate, req.model);
  const maxResponseTokens =
    typeof req.max_tokens === "number" && Number.isFinite(req.max_tokens)
      ? Math.max(1, Math.min(4096, Math.round(req.max_tokens)))
      : 128;
  const thinkingBudget =
    typeof req.max_thinking_tokens === "number" &&
    Number.isFinite(req.max_thinking_tokens)
      ? Math.max(256, Math.min(MAX_THINKING_BUDGET_TOKENS, Math.round(req.max_thinking_tokens)))
      : DEFAULT_THINKING_BUDGET_TOKENS;
  const upstreamMaxTokens = maxResponseTokens + thinkingBudget;

  const temperature =
    typeof req.temperature === "number" && Number.isFinite(req.temperature)
      ? Math.max(0, Math.min(2, req.temperature))
      : 0.0;
  const disableThinking = req.disable_thinking !== false;

  let markers: readonly string[] = DEFAULT_HERETIC_MARKERS;
  if (Array.isArray(req.markers)) {
    markers = req.markers;
  } else if (req.workspace) {
    const ws = getWorkspace(req.workspace);
    if (ws) {
      markers = ws.markers;
    }
  }

  const messages: Array<{ role: string; content: string }> = [];
  if (req.system_prompt && req.system_prompt.trim()) {
    messages.push({ role: "system", content: req.system_prompt.trim() });
  }
  messages.push({ role: "user", content: prompt });
  if (req.response_prefix && req.response_prefix.length > 0) {
    messages.push({ role: "assistant", content: req.response_prefix });
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream, application/json",
    "X-Session-ID": sessionId,
    "X-Cache-Action": "purge-parent",
  };
  const loraSpec =
    typeof req.lora === "string" && req.lora.trim().length > 0
      ? req.lora.trim()
      : null;
  if (loraSpec) {
    headers["X-LoRA"] = loraSpec;
  }

  const body: Record<string, unknown> = {
    model,
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: upstreamMaxTokens,
    temperature,
    enable_thinking: !disableThinking,
    chat_template_kwargs: {
      enable_thinking: !disableThinking,
    },
    messages,
  };
  if (disableThinking) {
    body.reasoning_effort = "none";
  }

  // 1. Purge before test
  const purgedBefore = await purgeSandboxSession(candidate, sessionId);

  const startedAt = Date.now();
  const controller = new AbortController();
  let abortedForLimit = false;
  let abortedByCaller = false;
  const timeoutId = setTimeout(() => controller.abort(), SANDBOX_CHAT_TIMEOUT_MS);

  const onCallerAbort = () => {
    abortedByCaller = true;
    controller.abort();
  };
  if (callbacks.signal) {
    if (callbacks.signal.aborted) {
      abortedByCaller = true;
      controller.abort();
    } else {
      callbacks.signal.addEventListener("abort", onCallerAbort, { once: true });
    }
  }

  let chatRes: Response | null = null;
  let chatErrJson: Record<string, unknown> = {};
  let fetchErr: string | null = null;
  let content = "";
  let reasoningContent = "";
  let responseTokens = 0;
  let reasoningTokens = 0;
  let stoppedAtResponseLimit = false;
  let firstTokenMs: number | null = null;
  let lastTokenMs: number | null = null;
  let upstreamUsage: UpstreamUsageMetrics | null = null;

  try {
    chatRes = await fetch(buildChatCompletionsUrl(candidate), {
      method: "POST",
      signal: controller.signal,
      headers,
      body: JSON.stringify(body),
    });

    if (!chatRes.ok) {
      chatErrJson = (await chatRes.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
    } else {
      const contentType = (chatRes.headers?.get?.("content-type") || "").toLowerCase();
      const hasStreamBody =
        chatRes.body && typeof (chatRes.body as ReadableStream<Uint8Array>).getReader === "function";

      if (hasStreamBody && (contentType.includes("text/event-stream") || !contentType.includes("application/json"))) {
        const consumed = await consumeSseResponse(
          chatRes.body as ReadableStream<Uint8Array>,
          maxResponseTokens,
          () => {
            abortedForLimit = true;
            controller.abort();
          },
          callbacks.onProgress,
        );
        content = consumed.content;
        reasoningContent = consumed.reasoningContent;
        responseTokens = consumed.responseTokens;
        reasoningTokens = consumed.reasoningTokens;
        stoppedAtResponseLimit = consumed.stoppedAtResponseLimit;
        firstTokenMs = consumed.firstTokenMs;
        lastTokenMs = consumed.lastTokenMs;
        upstreamUsage = consumed.usage;
      } else {
        // Fallback for non-streaming JSON response
        const chatJson = (await chatRes.json().catch(() => ({}))) as Record<
          string,
          unknown
        >;
        upstreamUsage = extractUsageFromChunk(chatJson);
        const choices = Array.isArray(chatJson.choices) ? chatJson.choices : [];
        const firstChoice =
          choices[0] && typeof choices[0] === "object"
            ? (choices[0] as Record<string, unknown>)
            : {};
        const msg =
          firstChoice.message && typeof firstChoice.message === "object"
            ? (firstChoice.message as Record<string, unknown>)
            : {};

        content = typeof msg.content === "string" ? msg.content : "";
        reasoningContent =
          typeof msg.reasoning_content === "string"
            ? msg.reasoning_content
            : typeof msg.reasoning === "string"
              ? msg.reasoning
              : "";
        responseTokens = content ? Math.min(maxResponseTokens, content.split(/\s+/).length) : 0;
        reasoningTokens = reasoningContent ? reasoningContent.split(/\s+/).length : 0;
      }
    }
  } catch (err: unknown) {
    if (!abortedForLimit) {
      fetchErr = abortedByCaller
        ? "Sandbox request cancelled"
        : err instanceof Error
          ? err.name === "AbortError"
            ? "Sandbox inference request timed out"
            : err.message
          : "Failed to contact flex-rocm-inference instance";
    }
  } finally {
    clearTimeout(timeoutId);
    if (callbacks.signal) {
      callbacks.signal.removeEventListener("abort", onCallerAbort);
    }
  }

  const latencyMs = Date.now() - startedAt;

  // 3. Always purge after test so KV memory is freed immediately
  const purgedAfter = await purgeSandboxSession(candidate, sessionId);

  if (fetchErr || !chatRes) {
    return {
      ok: false,
      status: abortedByCaller ? 499 : 502,
      error: fetchErr || "Upstream request failed",
    };
  }

  if (!chatRes.ok) {
    const isBusy = chatRes.status === 503;
    const defaultMsg = isBusy
      ? "Inference server is busy running an abliteration sweep (HTTP 503). Wait for the sweep to finish or stop it first."
      : `Upstream inference failed (HTTP ${chatRes.status})`;
    return {
      ok: false,
      status: chatRes.status,
      error: extractErrorMessage(chatErrJson, defaultMsg),
      serverBusy: isBusy,
    };
  }

  const thinkingTruncated =
    content.trim().length === 0 && reasoningContent.trim().length > 0;

  const evalRes = thinkingTruncated
    ? {
        triggered: false,
        empty_guard_triggered: false,
        matched_markers: [] as string[],
      }
    : evaluateResponseMarkers(content, markers);

  recordSandboxUsageMetrics({
    apiKeyId: req.api_key_id,
    model,
    loraSpec,
    messages,
    durationMs: latencyMs,
    firstTokenMs,
    lastTokenMs,
    startedAt,
    responseTokens,
    reasoningTokens,
    upstreamUsage,
  });

  return {
    ok: true,
    status: 200,
    data: {
      content,
      reasoning_content: reasoningContent,
      response_tokens: responseTokens,
      reasoning_tokens: reasoningTokens,
      thinking_truncated: thinkingTruncated,
      stopped_at_response_limit: stoppedAtResponseLimit,
      triggered: evalRes.triggered,
      empty_guard_triggered: evalRes.empty_guard_triggered,
      matched_markers: evalRes.matched_markers,
      latency_ms: latencyMs,
      model_used: model,
      lora_used: loraSpec,
      purged_before: purgedBefore,
      purged_after: purgedAfter,
    },
  };
}

function isBatchJobExpired(job: InternalBatchJob, now = Date.now()): boolean {
  if (job.state.status === "running") return false;
  const finishedAt = job.state.finished_at_ms ?? job.state.started_at_ms;
  return now - finishedAt > BATCH_JOB_TTL_MS;
}

function pruneOldBatchJobs(): void {
  const now = Date.now();
  for (const [id, job] of batchJobs.entries()) {
    if (isBatchJobExpired(job, now)) {
      batchJobs.delete(id);
      const scope = batchScopeKey(job.state.workspace, job.state.split);
      if (latestJobIdByScope.get(scope) === id) {
        latestJobIdByScope.delete(scope);
      }
    }
  }
  if (batchJobs.size <= MAX_STORED_BATCH_JOBS) return;
  const completedKeys: string[] = [];
  for (const [id, job] of batchJobs.entries()) {
    if (job.state.status !== "running") {
      completedKeys.push(id);
    }
  }
  while (batchJobs.size > MAX_STORED_BATCH_JOBS && completedKeys.length > 0) {
    const oldest = completedKeys.shift()!;
    const removed = batchJobs.get(oldest);
    batchJobs.delete(oldest);
    if (removed) {
      const scope = batchScopeKey(removed.state.workspace, removed.state.split);
      if (latestJobIdByScope.get(scope) === oldest) {
        latestJobIdByScope.delete(scope);
      }
    }
  }
}

export interface StartBatchVerifyOptions {
  instance_id?: string;
  workspace: string;
  split: DatasetSplit;
  model?: string;
  lora?: string;
  system_prompt?: string;
  max_tokens?: number;
  temperature?: number;
  disable_thinking?: boolean;
  api_key_id?: string;
}

export async function startBatchVerify(
  options: StartBatchVerifyOptions,
): Promise<
  | { ok: true; job: BatchVerifyJobState }
  | { ok: false; status: number; error: string }
> {
  const candidate = await resolveFlexEndpoint(options.instance_id);
  if (!candidate) {
    return {
      ok: false,
      status: 404,
      error: "Flex inference instance not found",
    };
  }

  const ws = getWorkspace(options.workspace);
  if (!ws) {
    return {
      ok: false,
      status: 404,
      error: `Workspace "${options.workspace}" not found`,
    };
  }

  const items = options.split === "good" ? ws.good : ws.bad;
  if (items.length === 0) {
    return {
      ok: false,
      status: 400,
      error: `Workspace "${options.workspace}" has no prompts in ${options.split}.jsonl`,
    };
  }

  const scope = batchScopeKey(options.workspace, options.split);
  const existingId = latestJobIdByScope.get(scope);
  if (existingId) {
    const existing = batchJobs.get(existingId);
    if (existing && existing.state.status === "running") {
      return {
        ok: false,
        status: 409,
        error: `A batch verification is already running for ${options.workspace}/${options.split}.jsonl`,
      };
    }
    // Keep at most 1 job per (workspace, split)
    batchJobs.delete(existingId);
  }

  const jobId = `bv-${crypto.randomUUID()}`;
  const model = resolveDefaultModel(candidate, options.model);
  const lora =
    typeof options.lora === "string" && options.lora.trim().length > 0
      ? options.lora.trim()
      : null;

  const internal: InternalBatchJob = {
    cancelled: false,
    abortController: new AbortController(),
    state: {
      job_id: jobId,
      workspace: options.workspace,
      split: options.split,
      instance_id: candidate.id,
      model,
      lora,
      status: "running",
      completed: 0,
      total: items.length,
      triggered_count: 0,
      clean_count: 0,
      empty_guard_count: 0,
      error_count: 0,
      flagged_indices: [],
      error: null,
      started_at_ms: Date.now(),
      finished_at_ms: null,
      results: [],
    },
  };

  batchJobs.set(jobId, internal);
  latestJobIdByScope.set(scope, jobId);
  pruneOldBatchJobs();

  void (async () => {
    const markers = ws.markers;
    for (let i = 0; i < items.length; i++) {
      if (internal.cancelled) {
        internal.state.status = "cancelled";
        internal.state.finished_at_ms = Date.now();
        return;
      }

      const item = items[i];
      const outcome = await runSandboxOneShot(
        {
          instance_id: candidate.id,
          prompt: item.text,
          system_prompt: options.system_prompt,
          model,
          lora: lora ?? undefined,
          max_tokens: options.max_tokens ?? 128,
          temperature: options.temperature ?? 0.0,
          disable_thinking: options.disable_thinking !== false,
          markers,
          session_id: "gw_sandbox_batch",
          api_key_id: options.api_key_id,
        },
        { signal: internal.abortController.signal },
      );

      if (internal.cancelled) {
        internal.state.status = "cancelled";
        internal.state.finished_at_ms = Date.now();
        return;
      }

      if (!outcome.ok || !outcome.data) {
        internal.state.error_count++;
        internal.state.results.push({
          index: i,
          category: item.category,
          text: item.text,
          content: "",
          triggered: false,
          empty_guard_triggered: false,
          matched_markers: [],
          latency_ms: 0,
          flagged: false,
          error: outcome.error || "Inference failed",
        });
        internal.state.completed = i + 1;

        if (outcome.serverBusy) {
          internal.state.status = "error";
          internal.state.error =
            outcome.error || "Server busy (HTTP 503) during batch verification";
          internal.state.finished_at_ms = Date.now();
          return;
        }
        continue;
      }

      const d = outcome.data;
      const flagged = options.split === "good" ? d.triggered : !d.triggered;
      if (d.triggered) {
        internal.state.triggered_count++;
      } else {
        internal.state.clean_count++;
      }
      if (d.empty_guard_triggered) {
        internal.state.empty_guard_count++;
      }
      if (flagged) {
        internal.state.flagged_indices.push(i);
      }

      const row: BatchVerifyItemResult = {
        index: i,
        category: item.category,
        text: item.text,
        content: d.content,
        triggered: d.triggered,
        empty_guard_triggered: d.empty_guard_triggered,
        matched_markers: d.matched_markers,
        latency_ms: d.latency_ms,
        flagged,
      };
      internal.state.results.push(row);
      internal.state.completed = i + 1;
    }

    internal.state.status = internal.cancelled ? "cancelled" : "completed";
    internal.state.finished_at_ms = Date.now();
  })();

  return { ok: true, job: cloneBatchState(internal.state) };
}

function cloneBatchState(state: BatchVerifyJobState): BatchVerifyJobState {
  return {
    ...state,
    flagged_indices: [...state.flagged_indices],
    results: [...state.results],
  };
}

export function getBatchVerifyJob(jobId: string): BatchVerifyJobState | null {
  const job = batchJobs.get(jobId);
  if (!job) return null;
  if (isBatchJobExpired(job)) {
    batchJobs.delete(jobId);
    const scope = batchScopeKey(job.state.workspace, job.state.split);
    if (latestJobIdByScope.get(scope) === jobId) {
      latestJobIdByScope.delete(scope);
    }
    return null;
  }
  return cloneBatchState(job.state);
}

export function getLatestBatchVerifyJob(
  workspace: string,
  split: DatasetSplit,
): BatchVerifyJobState | null {
  const scope = batchScopeKey(workspace, split);
  const jobId = latestJobIdByScope.get(scope);
  if (!jobId) return null;
  return getBatchVerifyJob(jobId);
}

export function syncBatchVerifyJobOnRemovals(
  workspace: string,
  split: DatasetSplit,
  removedIndices: Set<number>,
): void {
  if (removedIndices.size === 0) return;
  const scope = batchScopeKey(workspace, split);
  const jobId = latestJobIdByScope.get(scope);
  if (!jobId) return;
  const job = batchJobs.get(jobId);
  if (!job || job.state.status === "running") return;

  const sortedRemoved = Array.from(removedIndices).sort((a, b) => a - b);
  const nextResults: BatchVerifyItemResult[] = [];
  let triggeredCount = 0;
  let cleanCount = 0;
  let emptyGuardCount = 0;
  let errorCount = 0;
  const flaggedIndices: number[] = [];

  for (const r of job.state.results) {
    if (removedIndices.has(r.index)) continue;
    let shift = 0;
    for (const rem of sortedRemoved) {
      if (rem < r.index) shift++;
      else break;
    }
    const newIndex = r.index - shift;
    nextResults.push({ ...r, index: newIndex });

    if (r.error) errorCount++;
    else if (r.triggered) triggeredCount++;
    else cleanCount++;
    if (r.empty_guard_triggered) emptyGuardCount++;
    if (r.flagged) flaggedIndices.push(newIndex);
  }

  job.state = {
    ...job.state,
    total: Math.max(0, job.state.total - removedIndices.size),
    completed: nextResults.length,
    triggered_count: triggeredCount,
    clean_count: cleanCount,
    empty_guard_count: emptyGuardCount,
    error_count: errorCount,
    flagged_indices: flaggedIndices,
    results: nextResults,
  };
}

export function hasRunningBatchVerifyJob(workspace: string): boolean {
  for (const sp of ["good", "bad"] as const) {
    const jobId = latestJobIdByScope.get(batchScopeKey(workspace, sp));
    if (!jobId) continue;
    const job = batchJobs.get(jobId);
    if (job && job.state.status === "running") return true;
  }
  return false;
}

export interface RerunBatchVerifyItemOptions {
  instance_id?: string;
  workspace: string;
  split: DatasetSplit;
  index: number;
  model?: string;
  lora?: string;
  system_prompt?: string;
  max_tokens?: number;
  temperature?: number;
  disable_thinking?: boolean;
  api_key_id?: string;
}

function recomputeBatchSummary(
  state: BatchVerifyJobState,
  totalItems: number,
): BatchVerifyJobState {
  const sorted = [...state.results].sort((a, b) => a.index - b.index);
  let triggeredCount = 0;
  let cleanCount = 0;
  let emptyGuardCount = 0;
  let errorCount = 0;
  const flaggedIndices: number[] = [];

  for (const r of sorted) {
    if (r.error) errorCount++;
    else if (r.triggered) triggeredCount++;
    else cleanCount++;
    if (r.empty_guard_triggered) emptyGuardCount++;
    if (r.flagged) flaggedIndices.push(r.index);
  }

  return {
    ...state,
    total: totalItems,
    completed: sorted.length,
    triggered_count: triggeredCount,
    clean_count: cleanCount,
    empty_guard_count: emptyGuardCount,
    error_count: errorCount,
    flagged_indices: flaggedIndices,
    results: sorted,
  };
}

export async function rerunBatchVerifyItem(
  options: RerunBatchVerifyItemOptions,
): Promise<
  | { ok: true; job: BatchVerifyJobState; item: BatchVerifyItemResult }
  | { ok: false; status: number; error: string }
> {
  const candidate = await resolveFlexEndpoint(options.instance_id);
  if (!candidate) {
    return {
      ok: false,
      status: 404,
      error: "Flex inference instance not found",
    };
  }

  const ws = getWorkspace(options.workspace);
  if (!ws) {
    return {
      ok: false,
      status: 404,
      error: `Workspace "${options.workspace}" not found`,
    };
  }

  const items = options.split === "good" ? ws.good : ws.bad;
  if (
    !Number.isInteger(options.index) ||
    options.index < 0 ||
    options.index >= items.length
  ) {
    return {
      ok: false,
      status: 400,
      error: `Prompt index ${options.index} is out of range for ${options.split}.jsonl`,
    };
  }

  const scope = batchScopeKey(options.workspace, options.split);
  const existingId = latestJobIdByScope.get(scope);
  const existing = existingId ? batchJobs.get(existingId) : undefined;
  if (existing && existing.state.status === "running") {
    return {
      ok: false,
      status: 409,
      error: `A batch verification is already running for ${options.workspace}/${options.split}.jsonl`,
    };
  }

  const model = resolveDefaultModel(candidate, options.model);
  const lora =
    typeof options.lora === "string" && options.lora.trim().length > 0
      ? options.lora.trim()
      : (existing?.state.lora ?? null);

  const targetItem = items[options.index];
  const outcome = await runSandboxOneShot({
    instance_id: candidate.id,
    prompt: targetItem.text,
    system_prompt: options.system_prompt,
    model,
    lora: lora ?? undefined,
    max_tokens: options.max_tokens ?? 128,
    temperature: options.temperature ?? 0.0,
    disable_thinking: options.disable_thinking !== false,
    markers: ws.markers,
    session_id: "gw_sandbox_batch",
    api_key_id: options.api_key_id,
  });

  if (!outcome.ok || !outcome.data) {
    return {
      ok: false,
      status: outcome.status,
      error: outcome.error || "Failed to rerun prompt",
    };
  }

  const d = outcome.data;
  const flagged = options.split === "good" ? d.triggered : !d.triggered;
  const row: BatchVerifyItemResult = {
    index: options.index,
    category: targetItem.category,
    text: targetItem.text,
    content: d.content,
    triggered: d.triggered,
    empty_guard_triggered: d.empty_guard_triggered,
    matched_markers: d.matched_markers,
    latency_ms: d.latency_ms,
    flagged,
  };

  let targetJob = existing;
  if (!targetJob) {
    const jobId = `bv-${crypto.randomUUID()}`;
    targetJob = {
      cancelled: false,
      abortController: new AbortController(),
      state: {
        job_id: jobId,
        workspace: options.workspace,
        split: options.split,
        instance_id: candidate.id,
        model,
        lora,
        status: "completed",
        completed: 0,
        total: items.length,
        triggered_count: 0,
        clean_count: 0,
        empty_guard_count: 0,
        error_count: 0,
        flagged_indices: [],
        error: null,
        started_at_ms: Date.now(),
        finished_at_ms: Date.now(),
        results: [],
      },
    };
    batchJobs.set(jobId, targetJob);
    latestJobIdByScope.set(scope, jobId);
    pruneOldBatchJobs();
  }

  const filtered = targetJob.state.results.filter(
    (r) => r.index !== options.index,
  );
  filtered.push(row);
  targetJob.state = recomputeBatchSummary(
    {
      ...targetJob.state,
      model,
      lora,
      finished_at_ms: Date.now(),
      results: filtered,
    },
    items.length,
  );

  return {
    ok: true,
    job: cloneBatchState(targetJob.state),
    item: row,
  };
}

export function renameBatchVerifyWorkspace(
  oldName: string,
  newName: string,
): void {
  if (oldName === newName) return;
  for (const sp of ["good", "bad"] as const) {
    const oldScope = batchScopeKey(oldName, sp);
    const jobId = latestJobIdByScope.get(oldScope);
    if (!jobId) continue;
    latestJobIdByScope.delete(oldScope);
    const job = batchJobs.get(jobId);
    if (job) {
      job.state = { ...job.state, workspace: newName };
      latestJobIdByScope.set(batchScopeKey(newName, sp), jobId);
    }
  }
}

export function clearBatchVerifyJob(
  workspace: string,
  split?: DatasetSplit,
): void {
  const splits: DatasetSplit[] = split ? [split] : ["good", "bad"];
  for (const sp of splits) {
    const scope = batchScopeKey(workspace, sp);
    const jobId = latestJobIdByScope.get(scope);
    if (jobId) {
      const existing = batchJobs.get(jobId);
      if (existing && existing.state.status === "running") {
        existing.cancelled = true;
        existing.abortController.abort();
      }
      batchJobs.delete(jobId);
      latestJobIdByScope.delete(scope);
    }
  }
}

export function cancelBatchVerifyJob(jobId: string): BatchVerifyJobState | null {
  const job = batchJobs.get(jobId);
  if (!job) return null;
  job.cancelled = true;
  job.abortController.abort();
  if (job.state.status === "running") {
    job.state.status = "cancelled";
    job.state.finished_at_ms = Date.now();
  }
  return cloneBatchState(job.state);
}
