import {
  createStreamTimingState,
  processStreamChunk,
  flushStreamTiming,
  computeStreamTiming,
} from './stream-timing';

describe('Stream Timing & TPS Calculation', () => {
  it('Case 1: uses server-reported decode_tok_per_sec on flex-cli tool-only turns', () => {
    const t0 = 10_000;
    const state = createStreamTimingState(t0);

    // Single buffered tool_calls chunk at t = 1500ms
    processStreamChunk(
      state,
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"id":"call_1","function":{"name":"read","arguments":"{}"}}]}}]}\n\n',
      t0 + 1500,
    );
    // Final usage chunk at t = 1502ms
    processStreamChunk(
      state,
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":62723,"prefix_cached_tokens":60052,"completion_tokens":30,"total_tokens":62753,"prefill_tok_per_sec":1115.8,"decode_tok_per_sec":114.8}}\n\n',
      t0 + 1502,
    );
    processStreamChunk(state, 'data: [DONE]\n\n', t0 + 1503);
    flushStreamTiming(state, t0 + 1503);

    const timing = computeStreamTiming({
      state,
      tEndMs: t0 + 1503,
      promptTokens: 62723,
      completionTokens: 30,
      cacheReadTokens: 60052,
      serverTimings: {
        decodeTps: 114.8,
        prefillTps: 1115.8,
      },
    });

    expect(timing.source).toBe('server');
    expect(timing.decodeTps).toBeCloseTo(114.8, 2);
    expect(timing.streamDurationMs).toBe(261); // Math.round(30 / 114.8 * 1000)
    expect(timing.ttftMs).toBe(1242); // Math.round(1503 - 261.32)
  });

  it('Case 2: marks single-burst tool-only turn without server timing or role chunk as unavailable', () => {
    const t0 = 10_000;
    const state = createStreamTimingState(t0);

    processStreamChunk(
      state,
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"id":"call_1","function":{"name":"read","arguments":"{}"}}]}}]}\n\n',
      t0 + 1500,
    );
    processStreamChunk(state, 'data: [DONE]\n\n', t0 + 1503);
    flushStreamTiming(state, t0 + 1503);

    const timing = computeStreamTiming({
      state,
      tEndMs: t0 + 1503,
      promptTokens: 500,
      completionTokens: 30,
    });

    expect(timing.source).toBe('unavailable');
    expect(timing.streamDurationMs).toBeNull();
    expect(timing.decodeTps).toBeNull();
    expect(timing.ttftMs).toBeNull();
  });

  it('Case 3: uses initial assistant role chunk for tool-only turn when emitted at prefill end', () => {
    const t0 = 10_000;
    const state = createStreamTimingState(t0);

    // Initial role chunk right after prefill
    processStreamChunk(
      state,
      'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
      t0 + 1200,
    );
    // Buffered tool_calls arrives 300ms later
    processStreamChunk(
      state,
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"id":"call_1","function":{"name":"read","arguments":"{}"}}]}}]}\n\n',
      t0 + 1500,
    );
    processStreamChunk(state, 'data: [DONE]\n\n', t0 + 1503);

    const timing = computeStreamTiming({
      state,
      tEndMs: t0 + 1503,
      promptTokens: 500,
      completionTokens: 30,
    });

    expect(timing.source).toBe('role_to_end');
    expect(timing.ttftMs).toBe(1200);
    expect(timing.streamDurationMs).toBe(300);
    expect(timing.decodeTps).toBeCloseTo(100.0, 2);
  });

  it('Case 3b: rejects role chunk emitted in the same final flush burst (< 50ms)', () => {
    const t0 = 10_000;
    const state = createStreamTimingState(t0);

    processStreamChunk(
      state,
      'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\n',
      t0 + 1499,
    );
    processStreamChunk(
      state,
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"id":"call_1","function":{"name":"read","arguments":"{}"}}]}}]}\n\n',
      t0 + 1501,
    );

    const timing = computeStreamTiming({
      state,
      tEndMs: t0 + 1503,
      promptTokens: 500,
      completionTokens: 30,
    });

    expect(timing.source).toBe('unavailable');
    expect(timing.streamDurationMs).toBeNull();
    expect(timing.decodeTps).toBeNull();
  });

  it('Case 4: computes guarded inter-delta TPS with ITL adjustment on normal multi-chunk streams', () => {
    const t0 = 10_000;
    const state = createStreamTimingState(t0);

    const totalChunks = 200;
    const firstMs = t0 + 1200;
    const lastMs = t0 + 5644;
    for (let i = 0; i < totalChunks; i++) {
      const ts = firstMs + ((lastMs - firstMs) * i) / (totalChunks - 1);
      processStreamChunk(
        state,
        `data: {"choices":[{"index":0,"delta":{"content":"tok"}}]}\n\n`,
        ts,
      );
    }

    const timing = computeStreamTiming({
      state,
      tEndMs: lastMs + 5,
      promptTokens: 500,
      completionTokens: 200,
    });

    expect(timing.source).toBe('inter_delta');
    expect(timing.ttftMs).toBe(1200);
    // 199 / 4.444s = 44.7795 tok/s
    expect(timing.decodeTps).toBeCloseTo(44.78, 2);
    // Effective streamDurationMs = Math.round(200 * 1000 / 44.7795) = 4466
    expect(timing.streamDurationMs).toBe(4466);
    // DB formula reproduces ~44.78 tok/s
    const dbDerivedTps = (200 * 1000) / timing.streamDurationMs!;
    expect(dbDerivedTps).toBeCloseTo(44.78, 1);
  });

  it('prefers llama.cpp server timings (predicted_ms and prompt_ms) directly', () => {
    const t0 = 10_000;
    const state = createStreamTimingState(t0);

    const timing = computeStreamTiming({
      state,
      tEndMs: t0 + 1600,
      promptTokens: 1000,
      completionTokens: 80,
      serverTimings: {
        prefillDurationMs: 420.4,
        decodeDurationMs: 1120.6,
        decodeTps: 71.39,
      },
    });

    expect(timing.source).toBe('server');
    expect(timing.ttftMs).toBe(420);
    expect(timing.streamDurationMs).toBe(1121);
    expect(timing.decodeTps).toBeCloseTo(71.39, 2);
  });

  it('handles SSE lines split across TCP buffer boundaries', () => {
    const t0 = 10_000;
    const state = createStreamTimingState(t0);

    processStreamChunk(state, 'data: {"choices":[{"index":0,"delta":{"content":', t0 + 100);
    processStreamChunk(state, '"Hel"}}]}\n\n', t0 + 200);
    processStreamChunk(state, 'data: {"choices":[{"index":0,"delta":{"content":"lo"}}]}\n', t0 + 400);

    expect(state.tFirstDeltaMs).toBe(t0 + 200);
    expect(state.tLastDeltaMs).toBe(t0 + 400);
    expect(state.deltaChunkCount).toBe(2);
  });
});
