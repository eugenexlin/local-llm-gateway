import http from "http";
import https from "https";
import * as crypto from "crypto";
import { Response } from "express";
import database from "../database";
import config from "../config";
import { extractTokensFromStream } from "./streaming-token-parser";
import {
  createStreamTimingState,
  processStreamChunk,
  flushStreamTiming,
  computeStreamTiming,
  StreamTimingState,
} from "./stream-timing";

interface StreamMetrics {
  statusCode: number | null;
  startTime: number;
  timingState: StreamTimingState;
  error: string | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  chunks: Buffer[];
  idempotencyKey: string | null;
  hasLogged: boolean;
  usageFound: boolean;
}

export const activeRequests = new Map<string, { request: http.ClientRequest }>();

export function proxyRequestToLlama(
  fullUrl: string,
  body: any,
  apiKeyId: string | undefined,
  method: string,
  res: Response,
  reqHeaders: any,
  model: string = '',
): void {
  if (body && body.stream === true) {
    if (!body.stream_options) {
      body.stream_options = {};
    }
    if (!body.stream_options.include_usage) {
      body.stream_options.include_usage = true;
    }
  }

  const idempotencyKey = (reqHeaders["idempotency-key"] ||
    reqHeaders["x-idempotency-key"] ||
    null) as string | null;

  const startTime = Date.now();
  const metrics: StreamMetrics = {
    statusCode: null,
    startTime,
    timingState: createStreamTimingState(startTime),
    error: null,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    chunks: [],
    idempotencyKey,
    hasLogged: false,
    usageFound: false,
  };

  const url = new URL(fullUrl);
  const protocol = url.protocol === "https:" ? https : http;

  const contentType =
    (reqHeaders["content-type"] as string) || "application/json";

  const requestId = crypto.randomUUID();

  const options: http.RequestOptions = {
    hostname: url.hostname,
    port: url.port || (url.protocol === "https:" ? 443 : 80),
    path: url.pathname + url.search,
    method: method,
    headers: {
      "Content-Type": contentType,
      "User-Agent": "LLM-Gateway/1.0",
    },
    timeout: config.upstreamTimeoutMs,
  };

  const upstreamReq = protocol.request(
    options,
    (response: http.IncomingMessage) => {
      metrics.statusCode = response.statusCode ?? null;
      activeRequests.delete(requestId);
      response.pipe(res);

      response.on("data", (chunk: Buffer) => {
        metrics.chunks.push(chunk);
        processStreamChunk(metrics.timingState, chunk.toString("utf8"), Date.now());
      });

      response.on("end", () => {
        const endTime = Date.now();
        const duration = endTime - metrics.startTime;
        flushStreamTiming(metrics.timingState, endTime);

        if (metrics.idempotencyKey) {
          const existing = database
            .getDb()
            ?.prepare("SELECT 1 FROM usage_logs WHERE idempotency_key = ?")
            .get(metrics.idempotencyKey);

          if (existing) {
            if (process.env.SUPPRESS_CONSOLE !== "true") {
              console.log(
                "Duplicate request detected (idempotency key already used), skipping logging",
              );
            }
            metrics.hasLogged = true;
            return;
          }
        }

        const tokenResult = extractTokensFromStream(metrics.chunks);
        if (tokenResult) {
          metrics.promptTokens = tokenResult.promptTokens;
          metrics.completionTokens = tokenResult.completionTokens;
          metrics.totalTokens = tokenResult.totalTokens;
          metrics.usageFound = true;
        }

        const timing = computeStreamTiming({
          state: metrics.timingState,
          tEndMs: endTime,
          promptTokens: metrics.promptTokens,
          completionTokens: metrics.completionTokens,
          cacheReadTokens: tokenResult?.cacheReadInputTokens,
          serverTimings: tokenResult?.serverTimings,
        });

        setImmediate(() => {
          try {
            if (!metrics.usageFound || metrics.hasLogged) {
              return;
            }

            if (apiKeyId) {
              database.logUsage({
                api_key_id: apiKeyId,
                prompt_tokens: metrics.promptTokens,
                completion_tokens: metrics.completionTokens,
                total_tokens: metrics.totalTokens,
                duration_ms: duration,
                timestamp: new Date().toISOString(),
                idempotency_key: metrics.idempotencyKey,
                cache_creation_input_tokens:
                  tokenResult?.cacheCreationInputTokens || 0,
                cache_read_input_tokens: tokenResult?.cacheReadInputTokens || 0,
                ttft_ms: timing.ttftMs,
                stream_duration_ms: timing.streamDurationMs,
                model: model,
              });

              database.incrementApiKeyStats(apiKeyId);
            }

            metrics.hasLogged = true;
          } catch (logError) {
            console.error("Error logging response:", logError);
          }
        });

        const timingParts: string[] = [];
        if (timing.ttftMs !== null) {
          timingParts.push(`TTFT:${timing.ttftMs}ms`);
        }
        if (timing.streamDurationMs !== null) {
          timingParts.push(`Stream:${timing.streamDurationMs}ms`);
        }
        if (timing.decodeTps !== null) {
          timingParts.push(`Decode:${timing.decodeTps.toFixed(1)}tok/s`);
        }
        const timingSummary =
          timingParts.length > 0
            ? ` ${timingParts.join(" ")} (${timing.source})`
            : ` (timing:${timing.source})`;

        console.log(
          `[${metrics.statusCode}] ${duration}ms | Prompt:${metrics.promptTokens} Completion:${metrics.completionTokens} Total:${metrics.totalTokens}${timingSummary}`,
        );
      });
    },
  );

  upstreamReq.on("error", (error: Error) => {
    activeRequests.delete(requestId);
    metrics.error = error.message;
    const duration = Date.now() - metrics.startTime;

    console.error("Proxy error:", error);

    if (!res.headersSent) {
      res.status(500).json({ error: error.message });
    }

    if (!metrics.usageFound && !metrics.hasLogged) {
      setImmediate(() => {
        try {
          if (apiKeyId) {
             database.logUsage({
                api_key_id: apiKeyId,
                prompt_tokens: 0,
                completion_tokens: 0,
                total_tokens: 0,
                duration_ms: duration,
                timestamp: new Date().toISOString(),
                idempotency_key: metrics.idempotencyKey,
                model: model,
              });
          }
          metrics.hasLogged = true;
        } catch (logError) {
          console.error("Error logging error:", logError);
        }
      });
    }
  });

  upstreamReq.on("timeout", () => {
    activeRequests.delete(requestId);
    console.error(`[TIMEOUT] Request ${requestId} timed out after ${config.upstreamTimeoutMs}ms`);
    upstreamReq.destroy();
  });

  upstreamReq.write(JSON.stringify(body));
  upstreamReq.end();

  activeRequests.set(requestId, { request: upstreamReq });

  // Detect client disconnect and abort upstream request
  res.on("close", () => {
    if (!res.headersSent) {
      upstreamReq.destroy();
    }
  });

  // Log if client disconnected during streaming
  if (process.env.SUPPRESS_CONSOLE !== "true") {
    res.on("finish", () => {
      if (res.writableEnded && !metrics.usageFound) {
        console.log("[ABORTED] Client disconnected before stream completed");
      }
    });
  }
}
