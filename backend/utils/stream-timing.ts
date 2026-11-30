import type { ServerTimings } from './streaming-token-parser';

export type TimingSource = 'server' | 'role_to_end' | 'inter_delta' | 'unavailable';

export const MIN_PROXY_DECODE_WINDOW_MS = 50;

export interface StreamTimingState {
  tRequestStartMs: number;
  tDecodeStartMs: number | null;
  tFirstDeltaMs: number | null;
  tLastDeltaMs: number | null;
  deltaChunkCount: number;
  sawTextBeforeTools: boolean;
  sawToolCalls: boolean;
  sseLineBuffer: string;
}

export interface ComputedStreamTiming {
  ttftMs: number | null;
  streamDurationMs: number | null;
  decodeTps: number | null;
  source: TimingSource;
}

export function createStreamTimingState(tRequestStartMs: number): StreamTimingState {
  return {
    tRequestStartMs,
    tDecodeStartMs: null,
    tFirstDeltaMs: null,
    tLastDeltaMs: null,
    deltaChunkCount: 0,
    sawTextBeforeTools: false,
    sawToolCalls: false,
    sseLineBuffer: '',
  };
}

function handleSseLine(state: StreamTimingState, rawLine: string, nowMs: number): void {
  const line = rawLine.trim();
  if (!line.startsWith('data:')) return;

  const payload = line.slice(5).trim();
  if (!payload || payload === '[DONE]') return;

  let parsed: any;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return;
  }

  const delta = parsed?.choices?.[0]?.delta;
  if (!delta || typeof delta !== 'object') return;

  const hasText =
    (typeof delta.content === 'string' && delta.content.length > 0) ||
    (typeof delta.reasoning === 'string' && delta.reasoning.length > 0) ||
    (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0);
  const hasToolCalls = Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0;
  const hasOutput = hasText || hasToolCalls;

  // Initial assistant role-only chunk emitted right when prefill ends and decode starts
  if (delta.role === 'assistant' && !hasOutput && state.tDecodeStartMs === null) {
    state.tDecodeStartMs = nowMs;
    return;
  }

  if (hasOutput) {
    if (hasText && !state.sawToolCalls) {
      state.sawTextBeforeTools = true;
    }
    if (hasToolCalls) {
      state.sawToolCalls = true;
    }
    if (state.tFirstDeltaMs === null) {
      state.tFirstDeltaMs = nowMs;
    }
    state.tLastDeltaMs = nowMs;
    state.deltaChunkCount += 1;
  }
}

export function processStreamChunk(
  state: StreamTimingState,
  chunkText: string,
  nowMs: number,
): void {
  state.sseLineBuffer += chunkText;
  const lines = state.sseLineBuffer.split('\n');
  state.sseLineBuffer = lines.pop() ?? '';

  for (const line of lines) {
    handleSseLine(state, line, nowMs);
  }
}

export function flushStreamTiming(state: StreamTimingState, nowMs: number): void {
  if (state.sseLineBuffer.length > 0) {
    const remainder = state.sseLineBuffer;
    state.sseLineBuffer = '';
    handleSseLine(state, remainder, nowMs);
  }
}

export function computeStreamTiming({
  state,
  tEndMs,
  promptTokens,
  completionTokens,
  cacheReadTokens,
  serverTimings,
}: {
  state: StreamTimingState;
  tEndMs: number;
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens?: number;
  serverTimings?: ServerTimings;
}): ComputedStreamTiming {
  const totalDurationMs = Math.max(0, tEndMs - state.tRequestStartMs);

  // 1. Authoritative server-reported decode timing (flex-cli, llama.cpp, etc.)
  let serverDecodeMs: number | null = null;
  if (completionTokens > 0 && serverTimings) {
    if (serverTimings.decodeDurationMs && serverTimings.decodeDurationMs > 0) {
      serverDecodeMs = serverTimings.decodeDurationMs;
    } else if (serverTimings.decodeTps && serverTimings.decodeTps > 0) {
      serverDecodeMs = (completionTokens / serverTimings.decodeTps) * 1000;
    }
  }

  if (serverDecodeMs !== null && serverDecodeMs > 0) {
    const streamDurationMs = Math.max(1, Math.round(serverDecodeMs));
    const decodeTps =
      serverTimings?.decodeTps && serverTimings.decodeTps > 0
        ? serverTimings.decodeTps
        : (completionTokens * 1000) / serverDecodeMs;

    let ttftMs: number | null = null;
    if (serverTimings?.prefillDurationMs && serverTimings.prefillDurationMs > 0) {
      ttftMs = Math.max(1, Math.round(serverTimings.prefillDurationMs));
    } else if (
      state.tDecodeStartMs !== null &&
      (state.tLastDeltaMs ?? tEndMs) - state.tDecodeStartMs >= MIN_PROXY_DECODE_WINDOW_MS
    ) {
      const raw = state.tDecodeStartMs - state.tRequestStartMs;
      ttftMs = raw > 0 ? Math.round(raw) : null;
    } else if (
      state.tFirstDeltaMs !== null &&
      state.tLastDeltaMs !== null &&
      state.deltaChunkCount >= 2 &&
      state.tLastDeltaMs - state.tFirstDeltaMs >= MIN_PROXY_DECODE_WINDOW_MS
    ) {
      const raw = state.tFirstDeltaMs - state.tRequestStartMs;
      ttftMs = raw > 0 ? Math.round(raw) : null;
    } else {
      // Buffered single-burst tool turn or non-streaming JSON:
      // total wall duration minus exact server decode time recovers TTFT
      const inferredTtft = totalDurationMs - serverDecodeMs;
      if (inferredTtft > 0) {
        ttftMs = Math.max(1, Math.round(inferredTtft));
      } else if (serverTimings?.prefillTps && serverTimings.prefillTps > 0 && promptTokens > 0) {
        const nonCached = Math.max(0, promptTokens - (cacheReadTokens ?? 0));
        const prefillTokens = nonCached > 0 ? nonCached : promptTokens;
        ttftMs = Math.max(1, Math.round((prefillTokens / serverTimings.prefillTps) * 1000));
      }
    }

    return {
      ttftMs,
      streamDurationMs,
      decodeTps,
      source: 'server',
    };
  }

  // 2. Backend emitted an initial role chunk at decode start (covers buffered tool calls)
  if (completionTokens > 0 && state.tDecodeStartMs !== null) {
    const decodeEndMs = state.tLastDeltaMs ?? tEndMs;
    const dtMs = decodeEndMs - state.tDecodeStartMs;
    if (dtMs >= MIN_PROXY_DECODE_WINDOW_MS) {
      const rawTtft = state.tDecodeStartMs - state.tRequestStartMs;
      return {
        ttftMs: rawTtft > 0 ? Math.round(rawTtft) : null,
        streamDurationMs: Math.round(dtMs),
        decodeTps: (completionTokens * 1000) / dtMs,
        source: 'role_to_end',
      };
    }
  }

  // 3. Fallback: guarded manual inter-delta timing (requires >= 2 output chunks and >= 50ms span)
  if (
    completionTokens > 0 &&
    state.deltaChunkCount >= 2 &&
    state.tFirstDeltaMs !== null &&
    state.tLastDeltaMs !== null
  ) {
    const dtMs = state.tLastDeltaMs - state.tFirstDeltaMs;
    if (dtMs >= MIN_PROXY_DECODE_WINDOW_MS) {
      // Inter-token latency covers tokens produced after the first delta arrived
      const effectiveTokens = Math.max(1, completionTokens - 1);
      const decodeTps = (effectiveTokens * 1000) / dtMs;
      // Store effective duration so DB formula (completion_tokens * 1000 / stream_duration_ms) matches decodeTps
      const streamDurationMs = Math.max(1, Math.round((completionTokens * 1000) / decodeTps));
      const rawTtft = state.tFirstDeltaMs - state.tRequestStartMs;
      return {
        ttftMs: rawTtft > 0 ? Math.round(rawTtft) : null,
        streamDurationMs,
        decodeTps,
        source: 'inter_delta',
      };
    }
  }

  // 4. Single buffered burst or unmeasurable decode span
  let ttftMs: number | null = null;
  if (serverTimings?.prefillDurationMs && serverTimings.prefillDurationMs > 0) {
    ttftMs = Math.max(1, Math.round(serverTimings.prefillDurationMs));
  } else if (state.tFirstDeltaMs !== null && !state.sawToolCalls && completionTokens <= 1) {
    const rawTtft = state.tFirstDeltaMs - state.tRequestStartMs;
    ttftMs = rawTtft > 0 ? Math.round(rawTtft) : null;
  }

  return {
    ttftMs,
    streamDurationMs: null,
    decodeTps: null,
    source: 'unavailable',
  };
}
