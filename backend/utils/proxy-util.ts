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

export interface ActiveProxyRequest {
  request: http.ClientRequest;
  response?: http.IncomingMessage;
}

export const activeRequests = new Map<string, ActiveProxyRequest>();

// RFC 9110 hop-by-hop headers (plus host and content-length, which are set for the upstream request)
export const HOP_BY_HOP_REQUEST_HEADERS = new Set<string>([
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "content-length",
]);

// Gateway credentials and encoding headers that must never be forwarded upstream
export const SECRET_AND_UNSAFE_REQUEST_HEADERS = new Set<string>([
  "authorization",
  "cookie",
  "x-api-key",
  // Prevent upstream compression so raw UTF-8 SSE/JSON chunks can be parsed for usage & timing
  "accept-encoding",
]);

export const HOP_BY_HOP_RESPONSE_HEADERS = new Set<string>([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
]);

function parseConnectionTokens(
  connectionHeader: string | string[] | undefined,
): string[] {
  if (!connectionHeader) {
    return [];
  }
  const values = Array.isArray(connectionHeader)
    ? connectionHeader
    : [connectionHeader];
  return values
    .flatMap((v) => v.split(","))
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0);
}

function getHeaderValueIgnoreCase(
  headers: Record<string, any> | undefined,
  targetLowerKey: string,
): any {
  if (!headers) {
    return undefined;
  }
  if (targetLowerKey in headers) {
    return headers[targetLowerKey];
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === targetLowerKey) {
      return value;
    }
  }
  return undefined;
}

export function buildUpstreamHeaders(
  reqHeaders: http.IncomingHttpHeaders | Record<string, any> | undefined,
  options: {
    apiKeyId?: string;
    payloadByteLength?: number;
  } = {},
): http.OutgoingHttpHeaders {
  const upstreamHeaders: http.OutgoingHttpHeaders = {};

  const connectionTokens = parseConnectionTokens(
    getHeaderValueIgnoreCase(reqHeaders, "connection"),
  );
  const stripSet = new Set<string>([
    ...HOP_BY_HOP_REQUEST_HEADERS,
    ...SECRET_AND_UNSAFE_REQUEST_HEADERS,
    ...connectionTokens,
  ]);

  if (reqHeaders) {
    for (const [rawKey, value] of Object.entries(reqHeaders)) {
      if (value === undefined) {
        continue;
      }
      const lowerKey = rawKey.toLowerCase();
      if (stripSet.has(lowerKey)) {
        continue;
      }
      upstreamHeaders[lowerKey] = value;
    }
  }

  if (options.apiKeyId) {
    const sessionHeader = upstreamHeaders["x-session-id"];
    if (typeof sessionHeader === "string" && sessionHeader.length > 0) {
      upstreamHeaders["x-session-id"] = `${options.apiKeyId}:${sessionHeader}`;
    } else if (Array.isArray(sessionHeader)) {
      upstreamHeaders["x-session-id"] = sessionHeader.map((entry) =>
        entry.length > 0 ? `${options.apiKeyId}:${entry}` : entry,
      );
    }
  }

  if (options.payloadByteLength !== undefined) {
    if (!upstreamHeaders["content-type"]) {
      upstreamHeaders["content-type"] = "application/json";
    }
    upstreamHeaders["content-length"] = String(options.payloadByteLength);
  }

  if (!upstreamHeaders["user-agent"]) {
    upstreamHeaders["user-agent"] = "LLM-Gateway/1.0";
  }

  return upstreamHeaders;
}

export function prepareUpstreamBody(body: any, apiKeyId?: string): any {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return body;
  }

  const prepared: Record<string, any> = { ...body };

  if (prepared.stream === true) {
    prepared.stream_options = {
      ...(prepared.stream_options && typeof prepared.stream_options === "object"
        ? prepared.stream_options
        : {}),
      include_usage: true,
    };
  }

  if (
    apiKeyId &&
    typeof prepared.session_id === "string" &&
    prepared.session_id.length > 0
  ) {
    prepared.session_id = `${apiKeyId}:${prepared.session_id}`;
  }

  return prepared;
}

export function applyUpstreamResponseHeaders(
  upstreamRes: Pick<http.IncomingMessage, "statusCode" | "headers">,
  clientRes: Pick<Response, "statusCode" | "setHeader" | "flushHeaders">,
  isStreamRequest: boolean,
): void {
  const statusCode = upstreamRes.statusCode || 200;
  clientRes.statusCode = statusCode;

  const connectionTokens = parseConnectionTokens(
    upstreamRes.headers["connection"],
  );
  const stripSet = new Set<string>([
    ...HOP_BY_HOP_RESPONSE_HEADERS,
    ...connectionTokens,
  ]);

  for (const [rawKey, value] of Object.entries(upstreamRes.headers)) {
    if (value === undefined) {
      continue;
    }
    const lowerKey = rawKey.toLowerCase();
    if (stripSet.has(lowerKey)) {
      continue;
    }
    clientRes.setHeader(rawKey, value);
  }

  const rawContentType = upstreamRes.headers["content-type"];
  const contentTypeStr = Array.isArray(rawContentType)
    ? rawContentType.join("; ")
    : rawContentType || "";

  const isSse =
    contentTypeStr.toLowerCase().includes("text/event-stream") ||
    (isStreamRequest &&
      !contentTypeStr &&
      statusCode >= 200 &&
      statusCode < 300);

  if (isSse) {
    if (!contentTypeStr) {
      clientRes.setHeader("Content-Type", "text/event-stream");
    }
    const rawCacheControl = upstreamRes.headers["cache-control"];
    const cacheControlStr = Array.isArray(rawCacheControl)
      ? rawCacheControl.join(", ")
      : rawCacheControl || "";
    if (!cacheControlStr.toLowerCase().includes("no-cache")) {
      clientRes.setHeader("Cache-Control", "no-cache");
    }
    clientRes.setHeader("X-Accel-Buffering", "no");
    clientRes.flushHeaders();
  }
}

export function proxyRequestToLlama(
  fullUrl: string,
  body: any,
  apiKeyId: string | undefined,
  method: string,
  res: Response,
  reqHeaders: any,
  model: string = '',
): void {
  const preparedBody = prepareUpstreamBody(body, apiKeyId);
  const isStreamRequest = Boolean(
    preparedBody &&
      typeof preparedBody === "object" &&
      preparedBody.stream === true,
  );

  const upperMethod = method.toUpperCase();
  const hasBody =
    upperMethod !== "GET" &&
    upperMethod !== "HEAD" &&
    preparedBody !== undefined &&
    preparedBody !== null;
  const payload = hasBody
    ? typeof preparedBody === "string"
      ? preparedBody
      : JSON.stringify(preparedBody)
    : undefined;

  const idempotencyKey = (getHeaderValueIgnoreCase(
    reqHeaders,
    "idempotency-key",
  ) ||
    getHeaderValueIgnoreCase(reqHeaders, "x-idempotency-key") ||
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

  const requestId = crypto.randomUUID();
  let upstreamRes: http.IncomingMessage | null = null;
  let clientAborted = false;

  const upstreamHeaders = buildUpstreamHeaders(reqHeaders, {
    apiKeyId,
    payloadByteLength:
      payload !== undefined ? Buffer.byteLength(payload) : undefined,
  });

  const options: http.RequestOptions = {
    hostname: url.hostname,
    port: url.port || (url.protocol === "https:" ? 443 : 80),
    path: url.pathname + url.search,
    method: method,
    headers: upstreamHeaders,
    timeout: config.upstreamTimeoutMs,
  };

  const isDuplicateIdempotencyKey = (): boolean => {
    if (!metrics.idempotencyKey) {
      return false;
    }
    const existing = database
      .getDb()
      ?.prepare("SELECT 1 FROM usage_logs WHERE idempotency_key = ?")
      .get(metrics.idempotencyKey);
    return Boolean(existing);
  };

  const logUsageOnce = (
    duration: number,
    options: {
      allowZeroTokenLog: boolean;
      ttftMs?: number | null;
      streamDurationMs?: number | null;
      cacheCreationInputTokens?: number;
      cacheReadInputTokens?: number;
      incrementStats?: boolean;
    },
  ): void => {
    if (metrics.hasLogged) {
      return;
    }
    if (!metrics.usageFound && !options.allowZeroTokenLog) {
      return;
    }
    metrics.hasLogged = true;

    setImmediate(() => {
      try {
        if (isDuplicateIdempotencyKey()) {
          if (process.env.SUPPRESS_CONSOLE !== "true") {
            console.log(
              "Duplicate request detected (idempotency key already used), skipping logging",
            );
          }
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
            cache_creation_input_tokens: options.cacheCreationInputTokens || 0,
            cache_read_input_tokens: options.cacheReadInputTokens || 0,
            ttft_ms: options.ttftMs ?? null,
            stream_duration_ms: options.streamDurationMs ?? null,
            model: model,
          });

          if (options.incrementStats) {
            database.incrementApiKeyStats(apiKeyId);
          }
        }
      } catch (logError) {
        console.error("Error logging response:", logError);
      }
    });
  };

  const upstreamReq = protocol.request(
    options,
    (response: http.IncomingMessage) => {
      if (clientAborted || res.destroyed) {
        activeRequests.delete(requestId);
        response.destroy();
        return;
      }

      upstreamRes = response;
      activeRequests.set(requestId, { request: upstreamReq, response });
      metrics.statusCode = response.statusCode ?? null;

      if (!res.headersSent) {
        applyUpstreamResponseHeaders(response, res, isStreamRequest);
      }
      response.pipe(res);

      response.on("data", (chunk: Buffer) => {
        metrics.chunks.push(chunk);
        processStreamChunk(
          metrics.timingState,
          chunk.toString("utf8"),
          Date.now(),
        );
      });

      response.on("end", () => {
        activeRequests.delete(requestId);
        if (clientAborted) {
          return;
        }
        const endTime = Date.now();
        const duration = endTime - metrics.startTime;
        flushStreamTiming(metrics.timingState, endTime);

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

        logUsageOnce(duration, {
          allowZeroTokenLog: false,
          ttftMs: timing.ttftMs,
          streamDurationMs: timing.streamDurationMs,
          cacheCreationInputTokens: tokenResult?.cacheCreationInputTokens || 0,
          cacheReadInputTokens: tokenResult?.cacheReadInputTokens || 0,
          incrementStats: true,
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

        if (process.env.SUPPRESS_CONSOLE !== "true") {
          console.log(
            `[${metrics.statusCode}] ${duration}ms | Prompt:${metrics.promptTokens} Completion:${metrics.completionTokens} Total:${metrics.totalTokens}${timingSummary}`,
          );
        }
      });

      response.on("close", () => {
        activeRequests.delete(requestId);
        if (!response.complete && !clientAborted) {
          if (!res.writableEnded) {
            res.end();
          }
          logUsageOnce(Date.now() - metrics.startTime, {
            allowZeroTokenLog: true,
          });
        }
      });
    },
  );

  upstreamReq.on("error", (error: Error) => {
    activeRequests.delete(requestId);
    metrics.error = error.message;
    const duration = Date.now() - metrics.startTime;

    if (clientAborted) {
      return;
    }

    if (process.env.SUPPRESS_CONSOLE !== "true") {
      console.error("Proxy error:", error);
    }

    if (!res.headersSent) {
      res.status(500).json({ error: error.message });
    } else if (!res.writableEnded) {
      res.end();
    }

    logUsageOnce(duration, {
      allowZeroTokenLog: true,
    });
  });

  upstreamReq.on("timeout", () => {
    activeRequests.delete(requestId);
    if (process.env.SUPPRESS_CONSOLE !== "true") {
      console.error(
        `[TIMEOUT] Request ${requestId} timed out after ${config.upstreamTimeoutMs}ms`,
      );
    }
    upstreamRes?.destroy();
    upstreamReq.destroy();
  });

  if (payload !== undefined) {
    upstreamReq.write(payload);
  }
  upstreamReq.end();

  activeRequests.set(requestId, { request: upstreamReq });

  // Detect client disconnect (both before headers and mid-stream) and abort upstream request
  res.on("close", () => {
    if (!res.writableEnded) {
      clientAborted = true;
      activeRequests.delete(requestId);

      const abortTime = Date.now();
      const duration = abortTime - metrics.startTime;

      if (process.env.SUPPRESS_CONSOLE !== "true") {
        console.log("[ABORTED] Client disconnected before stream completed");
      }

      upstreamRes?.destroy();
      upstreamReq.destroy();

      flushStreamTiming(metrics.timingState, abortTime);
      const tokenResult = extractTokensFromStream(metrics.chunks);
      if (tokenResult) {
        metrics.promptTokens = tokenResult.promptTokens;
        metrics.completionTokens = tokenResult.completionTokens;
        metrics.totalTokens = tokenResult.totalTokens;
        metrics.usageFound = true;
      }

      logUsageOnce(duration, {
        allowZeroTokenLog: true,
        cacheCreationInputTokens: tokenResult?.cacheCreationInputTokens || 0,
        cacheReadInputTokens: tokenResult?.cacheReadInputTokens || 0,
        incrementStats: Boolean(tokenResult),
      });
    }
  });
}
