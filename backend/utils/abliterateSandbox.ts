import * as crypto from "crypto";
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

interface InternalBatchJob {
  state: BatchVerifyJobState;
  cancelled: boolean;
}

const batchJobs = new Map<string, InternalBatchJob>();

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

interface ConsumedStreamResult {
  content: string;
  reasoningContent: string;
  responseTokens: number;
  reasoningTokens: number;
  stoppedAtResponseLimit: boolean;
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

    if (rDelta.length > 0) {
      reasoningContent += rDelta;
      reasoningTokens += 1;
      onProgress?.({
        reasoning_delta: rDelta,
        response_tokens: responseTokens,
        reasoning_tokens: reasoningTokens,
      });
    }

    if (cDelta.length > 0) {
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
  };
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
      } else {
        // Fallback for non-streaming JSON response
        const chatJson = (await chatRes.json().catch(() => ({}))) as Record<
          string,
          unknown
        >;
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

function pruneOldBatchJobs(): void {
  if (batchJobs.size <= MAX_STORED_BATCH_JOBS) return;
  const completedKeys: string[] = [];
  for (const [id, job] of batchJobs.entries()) {
    if (job.state.status !== "running") {
      completedKeys.push(id);
    }
  }
  while (batchJobs.size > MAX_STORED_BATCH_JOBS && completedKeys.length > 0) {
    const oldest = completedKeys.shift()!;
    batchJobs.delete(oldest);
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

  const jobId = `bv-${crypto.randomUUID()}`;
  const model = resolveDefaultModel(candidate, options.model);
  const lora =
    typeof options.lora === "string" && options.lora.trim().length > 0
      ? options.lora.trim()
      : null;

  const internal: InternalBatchJob = {
    cancelled: false,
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
      const outcome = await runSandboxOneShot({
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
      });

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
  return job ? cloneBatchState(job.state) : null;
}

export function cancelBatchVerifyJob(jobId: string): BatchVerifyJobState | null {
  const job = batchJobs.get(jobId);
  if (!job) return null;
  job.cancelled = true;
  if (job.state.status === "running") {
    job.state.status = "cancelled";
    job.state.finished_at_ms = Date.now();
  }
  return cloneBatchState(job.state);
}
