import http from "http";
import https from "https";
import config from "../config";
import { activeRequests, buildUpstreamHeaders } from "./proxy-util";
import { processStreamChunk, StreamTimingState } from "./stream-timing";

const OPEN_THINK = "<think>";
const CLOSE_THINK = "</think>";

/**
 * Stateful splitter for inline `<think>...</think>` blocks arriving across
 * arbitrary streaming chunk boundaries.
 */
export class ThinkTagStreamSplitter {
  private inThink = false;
  private carry = "";

  push(chunk: string): { content: string; thinking: string } {
    if (!chunk) return { content: "", thinking: "" };
    let buf = this.carry + chunk;
    this.carry = "";
    let content = "";
    let thinking = "";

    while (buf.length > 0) {
      const tag = this.inThink ? CLOSE_THINK : OPEN_THINK;
      const idx = buf.indexOf(tag);
      if (idx !== -1) {
        const before = buf.slice(0, idx);
        if (this.inThink) {
          thinking += before;
        } else {
          content += before;
        }
        buf = buf.slice(idx + tag.length);
        this.inThink = !this.inThink;
        continue;
      }

      let holdLen = 0;
      const maxCheck = Math.min(tag.length - 1, buf.length);
      for (let len = maxCheck; len >= 1; len--) {
        if (buf.endsWith(tag.slice(0, len))) {
          holdLen = len;
          break;
        }
      }

      const emit = holdLen > 0 ? buf.slice(0, buf.length - holdLen) : buf;
      if (this.inThink) {
        thinking += emit;
      } else {
        content += emit;
      }
      this.carry = holdLen > 0 ? buf.slice(buf.length - holdLen) : "";
      break;
    }

    return { content, thinking };
  }

  flush(): { content: string; thinking: string } {
    const leftover = this.carry;
    this.carry = "";
    if (!leftover) return { content: "", thinking: "" };
    return this.inThink
      ? { content: "", thinking: leftover }
      : { content: leftover, thinking: "" };
  }
}

export interface StreamedToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface UpstreamRoundResult {
  ok: boolean;
  statusCode: number;
  aborted: boolean;
  errorMessage?: string;
  content: string;
  thinking: string;
  toolCalls: StreamedToolCall[];
  finishReason: string | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
}

export async function streamUpstreamCompletionRound(options: {
  fullUrl: string;
  payload: string;
  upstreamHeaders: http.IncomingHttpHeaders;
  apiKeyId: string;
  gatewayRequestId: string;
  conversationId: string;
  timingState: StreamTimingState;
  signal: AbortSignal;
  onFirstOutput?: () => void;
  onThinking?: (delta: string) => void;
  onToken?: (delta: string) => void;
}): Promise<UpstreamRoundResult> {
  const {
    fullUrl,
    payload,
    upstreamHeaders,
    apiKeyId,
    gatewayRequestId,
    conversationId,
    timingState,
    signal,
    onFirstOutput,
    onThinking,
    onToken,
  } = options;

  const parsedUrl = new URL(fullUrl);
  const protocol = parsedUrl.protocol === "https:" ? https : http;
  const payloadByteLength = Buffer.byteLength(payload, "utf8");

  const finalHeaders = buildUpstreamHeaders(
    { ...upstreamHeaders, "x-session-id": conversationId },
    { apiKeyId, gatewayRequestId, payloadByteLength },
  );

  const thinkSplitter = new ThinkTagStreamSplitter();
  let content = "";
  let thinking = "";
  let finishReason: string | null = null;
  let sawOutput = false;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let cacheCreationTokens = 0;
  let cacheReadTokens = 0;
  const toolCallsByIndex = new Map<number, StreamedToolCall>();

  const collectToolCalls = (): StreamedToolCall[] =>
    Array.from(toolCallsByIndex.entries())
      .sort(([a], [b]) => a - b)
      .map(([, tc]) => tc)
      .filter((tc) => tc.function.name.length > 0);

  return new Promise<UpstreamRoundResult>((resolve) => {
    let settled = false;
    let upstreamReq: http.ClientRequest | null = null;
    let upstreamRes: http.IncomingMessage | null = null;

    const done = (result: UpstreamRoundResult) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      activeRequests.delete(gatewayRequestId);
      resolve(result);
    };

    const onAbort = () => {
      if (upstreamReq && !upstreamReq.destroyed) upstreamReq.destroy();
      if (upstreamRes && !upstreamRes.destroyed) upstreamRes.destroy();
      const tail = thinkSplitter.flush();
      content += tail.content;
      thinking += tail.thinking;
      done({
        ok: false,
        statusCode: 0,
        aborted: true,
        content,
        thinking,
        toolCalls: collectToolCalls(),
        finishReason,
        promptTokens,
        completionTokens,
        totalTokens,
        cacheCreationTokens,
        cacheReadTokens,
      });
    };

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });

    upstreamReq = protocol.request(
      {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (parsedUrl.protocol === "https:" ? 443 : 80),
        path: parsedUrl.pathname + parsedUrl.search,
        method: "POST",
        headers: finalHeaders,
        timeout: config.upstreamTimeoutMs,
      },
      (uRes) => {
        upstreamRes = uRes;
        const entry = activeRequests.get(gatewayRequestId);
        if (entry) entry.response = uRes;

        const statusCode = uRes.statusCode || 500;
        if (statusCode < 200 || statusCode >= 300) {
          const errChunks: Buffer[] = [];
          uRes.on("data", (c: Buffer) => errChunks.push(c));
          uRes.on("end", () => {
            const rawErr = Buffer.concat(errChunks).toString("utf8");
            let message = `Upstream error (HTTP ${statusCode})`;
            try {
              const parsed = JSON.parse(rawErr);
              message =
                parsed?.error?.message ||
                parsed?.error ||
                parsed?.message ||
                message;
            } catch {
              if (rawErr.trim()) message = rawErr.trim().slice(0, 300);
            }
            done({
              ok: false,
              statusCode,
              aborted: signal.aborted,
              errorMessage: message,
              content,
              thinking,
              toolCalls: [],
              finishReason: null,
              promptTokens,
              completionTokens,
              totalTokens,
              cacheCreationTokens,
              cacheReadTokens,
            });
          });
          return;
        }

        let sseBuffer = "";
        const handleLine = (rawLine: string) => {
          const trimmed = rawLine.trim();
          if (!trimmed.startsWith("data:")) return;
          const dataStr = trimmed.slice(5).trim();
          if (!dataStr || dataStr === "[DONE]") return;

          let parsed: any;
          try {
            parsed = JSON.parse(dataStr);
          } catch {
            return;
          }

          if (parsed.usage) {
            promptTokens = parsed.usage.prompt_tokens ?? promptTokens;
            completionTokens =
              parsed.usage.completion_tokens ?? completionTokens;
            totalTokens =
              parsed.usage.total_tokens ?? promptTokens + completionTokens;
            cacheCreationTokens =
              parsed.usage.cache_creation_input_tokens ?? cacheCreationTokens;
            cacheReadTokens =
              parsed.usage.cache_read_input_tokens ??
              parsed.usage.prompt_tokens_details?.cached_tokens ??
              cacheReadTokens;
          }

          const choice = parsed.choices?.[0];
          if (!choice) return;
          if (typeof choice.finish_reason === "string") {
            finishReason = choice.finish_reason;
          }

          const delta = choice.delta;
          if (!delta) return;

          // Accumulate streaming tool_calls deltas
          if (Array.isArray(delta.tool_calls)) {
            for (const tcDelta of delta.tool_calls) {
              const idx = typeof tcDelta.index === "number" ? tcDelta.index : 0;
              let existing = toolCallsByIndex.get(idx);
              if (!existing) {
                existing = {
                  id:
                    typeof tcDelta.id === "string" && tcDelta.id
                      ? tcDelta.id
                      : `call_${Date.now()}_${idx}`,
                  type: "function",
                  function: { name: "", arguments: "" },
                };
                toolCallsByIndex.set(idx, existing);
              }
              if (typeof tcDelta.id === "string" && tcDelta.id) {
                existing.id = tcDelta.id;
              }
              if (typeof tcDelta.function?.name === "string") {
                existing.function.name += tcDelta.function.name;
              }
              if (typeof tcDelta.function?.arguments === "string") {
                existing.function.arguments += tcDelta.function.arguments;
              }
            }
          }

          const explicitReasoning: string =
            delta.reasoning || delta.reasoning_content || "";
          const rawContent: string =
            typeof delta.content === "string" ? delta.content : "";

          if (!explicitReasoning && !rawContent) return;

          if (!sawOutput) {
            sawOutput = true;
            onFirstOutput?.();
          }

          if (explicitReasoning) {
            thinking += explicitReasoning;
            onThinking?.(explicitReasoning);
          }

          if (rawContent) {
            const split = thinkSplitter.push(rawContent);
            if (split.thinking) {
              thinking += split.thinking;
              onThinking?.(split.thinking);
            }
            if (split.content) {
              content += split.content;
              onToken?.(split.content);
            }
          }
        };

        uRes.on("data", (chunk: Buffer) => {
          if (settled || signal.aborted) return;
          const text = chunk.toString("utf8");
          processStreamChunk(timingState, text, Date.now());
          sseBuffer += text;
          const lines = sseBuffer.split("\n");
          sseBuffer = lines.pop() || "";
          for (const line of lines) handleLine(line);
        });

        uRes.on("end", () => {
          if (sseBuffer.trim()) handleLine(sseBuffer);
          const tail = thinkSplitter.flush();
          if (tail.thinking) {
            thinking += tail.thinking;
            onThinking?.(tail.thinking);
          }
          if (tail.content) {
            content += tail.content;
            onToken?.(tail.content);
          }
          done({
            ok: true,
            statusCode,
            aborted: false,
            content,
            thinking,
            toolCalls: collectToolCalls(),
            finishReason,
            promptTokens,
            completionTokens,
            totalTokens,
            cacheCreationTokens,
            cacheReadTokens,
          });
        });

        uRes.on("error", (err) => {
          done({
            ok: false,
            statusCode,
            aborted: signal.aborted,
            errorMessage: err.message || "Upstream stream error",
            content,
            thinking,
            toolCalls: collectToolCalls(),
            finishReason,
            promptTokens,
            completionTokens,
            totalTokens,
            cacheCreationTokens,
            cacheReadTokens,
          });
        });
      },
    );

    activeRequests.set(gatewayRequestId, { request: upstreamReq });

    upstreamReq.on("timeout", () => {
      upstreamReq?.destroy(new Error("Upstream request timed out"));
    });

    upstreamReq.on("error", (err) => {
      done({
        ok: false,
        statusCode: 0,
        aborted: signal.aborted,
        errorMessage: err.message || "Failed to connect to upstream model",
        content,
        thinking,
        toolCalls: [],
        finishReason: null,
        promptTokens,
        completionTokens,
        totalTokens,
        cacheCreationTokens,
        cacheReadTokens,
      });
    });

    upstreamReq.write(payload);
    upstreamReq.end();
  });
}
