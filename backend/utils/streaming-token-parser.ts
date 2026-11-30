export interface ServerTimings {
  decodeTps?: number;
  prefillTps?: number;
  decodeDurationMs?: number;
  prefillDurationMs?: number;
}

export interface TokenExtractResult {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
  serverTimings?: ServerTimings;
  found: boolean;
}

function asPositiveNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

function asNonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined;
}

function mergeServerTimings(target: ServerTimings, obj: any): void {
  if (!obj || typeof obj !== 'object') return;

  const usage = obj.usage && typeof obj.usage === 'object' ? obj.usage : undefined;
  const timings = obj.timings && typeof obj.timings === 'object' ? obj.timings : undefined;
  const stats = obj.stats && typeof obj.stats === 'object' ? obj.stats : undefined;
  const groqUsage =
    obj.x_groq?.usage && typeof obj.x_groq.usage === 'object'
      ? obj.x_groq.usage
      : undefined;

  // 1. flex-cli format (inside usage)
  if (usage) {
    target.decodeTps ??= asPositiveNumber(usage.decode_tok_per_sec);
    target.prefillTps ??= asPositiveNumber(usage.prefill_tok_per_sec);

    // Groq / Cerebras style seconds inside usage
    const completionSec = asPositiveNumber(usage.completion_time);
    if (completionSec !== undefined) {
      target.decodeDurationMs ??= completionSec * 1000;
    }
    const promptSec = asPositiveNumber(usage.prompt_time);
    if (promptSec !== undefined) {
      target.prefillDurationMs ??= promptSec * 1000;
    }
  }

  // 2. llama.cpp format (top-level timings object)
  if (timings) {
    target.decodeDurationMs ??= asPositiveNumber(timings.predicted_ms);
    target.decodeTps ??= asPositiveNumber(timings.predicted_per_second);
    target.prefillDurationMs ??= asPositiveNumber(timings.prompt_ms);
    target.prefillTps ??= asPositiveNumber(timings.prompt_per_second);
  }

  // 3. Groq x_groq.usage (seconds)
  if (groqUsage) {
    const completionSec = asPositiveNumber(groqUsage.completion_time);
    if (completionSec !== undefined) {
      target.decodeDurationMs ??= completionSec * 1000;
    }
    const promptSec = asPositiveNumber(groqUsage.prompt_time);
    if (promptSec !== undefined) {
      target.prefillDurationMs ??= promptSec * 1000;
    }
  }

  // 4. LM Studio / MLX stats format
  if (stats) {
    target.decodeTps ??= asPositiveNumber(stats.tokens_per_second);
    const genSec = asPositiveNumber(stats.generation_time);
    if (genSec !== undefined) {
      target.decodeDurationMs ??= genSec * 1000;
    }
    const ttftSec = asPositiveNumber(stats.time_to_first_token);
    if (ttftSec !== undefined) {
      target.prefillDurationMs ??= ttftSec * 1000;
    }
  }

  // 5. Ollama native format (nanoseconds)
  const evalDurationNs = asPositiveNumber(obj.eval_duration);
  if (evalDurationNs !== undefined) {
    target.decodeDurationMs ??= evalDurationNs / 1e6;
    const evalCount = asPositiveNumber(obj.eval_count);
    if (evalCount !== undefined) {
      target.decodeTps ??= evalCount / (evalDurationNs / 1e9);
    }
  }
  const promptEvalDurationNs = asPositiveNumber(obj.prompt_eval_duration);
  if (promptEvalDurationNs !== undefined) {
    target.prefillDurationMs ??= promptEvalDurationNs / 1e6;
  }
}

function parsePayloadsFromResponse(combined: string): any[] {
  const trimmed = combined.trim();
  if (!trimmed) return [];

  // Fast path: non-streaming JSON response
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      return [JSON.parse(trimmed)];
    } catch {
      // Fall through to SSE/line parsing
    }
  }

  const payloads: any[] = [];
  const lines = combined.split(/\r?\n/);
  let pendingKind: 'data' | 'usage' | null = null;
  let pendingText = '';

  const flushPending = () => {
    if (!pendingKind || !pendingText) {
      pendingKind = null;
      pendingText = '';
      return;
    }
    const candidate = pendingText.trim();
    if (candidate && candidate !== '[DONE]') {
      try {
        const parsed = JSON.parse(candidate);
        if (pendingKind === 'usage' && parsed && typeof parsed === 'object' && !parsed.usage) {
          payloads.push({ usage: parsed });
        } else {
          payloads.push(parsed);
        }
      } catch {
        // Ignore unparseable fragment
      }
    }
    pendingKind = null;
    pendingText = '';
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (line === '') {
      flushPending();
      continue;
    }

    if (line.startsWith('data:')) {
      flushPending();
      const rest = line.slice(5).trim();
      if (!rest || rest === '[DONE]') continue;

      try {
        payloads.push(JSON.parse(rest));
      } catch {
        pendingKind = 'data';
        pendingText = rest;
      }
      continue;
    }

    if (line.startsWith('usage:')) {
      flushPending();
      const rest = line.slice(6).trim();
      if (!rest) continue;

      try {
        const parsed = JSON.parse(rest);
        payloads.push(parsed && typeof parsed === 'object' && !parsed.usage ? { usage: parsed } : parsed);
      } catch {
        pendingKind = 'usage';
        pendingText = rest;
      }
      continue;
    }

    if (pendingKind) {
      pendingText += '\n' + rawLine;
      try {
        const parsed = JSON.parse(pendingText.trim());
        if (pendingKind === 'usage' && parsed && typeof parsed === 'object' && !parsed.usage) {
          payloads.push({ usage: parsed });
        } else {
          payloads.push(parsed);
        }
        pendingKind = null;
        pendingText = '';
      } catch {
        // Keep accumulating multi-line JSON
      }
    }
  }

  flushPending();
  return payloads;
}

function extractUsageViaRegexFallback(combined: string): TokenExtractResult | null {
  const usageMatch = combined.match(/(?:"usage"|usage)\s*:\s*\{[^}]*\}/);
  if (!usageMatch) {
    return null;
  }

  const usageStr = usageMatch[0];
  const promptMatch = usageStr.match(/"prompt_tokens"\s*:\s*(\d+)/);
  const completionMatch = usageStr.match(/"completion_tokens"\s*:\s*(\d+)/);
  const totalMatch = usageStr.match(/"total_tokens"\s*:\s*(\d+)/);

  const promptTokens = promptMatch ? parseInt(promptMatch[1], 10) : null;
  const completionTokens = completionMatch ? parseInt(completionMatch[1], 10) : null;
  const totalTokens = totalMatch ? parseInt(totalMatch[1], 10) : null;

  if (promptTokens === null || completionTokens === null || totalTokens === null) {
    return null;
  }

  const cacheCreationMatch = usageStr.match(/"cache_creation_input_tokens"\s*:\s*(\d+)/);
  const cacheReadMatch = usageStr.match(/"cache_read_input_tokens"\s*:\s*(\d+)/);
  const prefixCachedMatch = usageStr.match(/"prefix_cached_tokens"\s*:\s*(\d+)/);
  const decodeTpsMatch = usageStr.match(/"decode_tok_per_sec"\s*:\s*([0-9]+(?:\.[0-9]+)?)/);
  const prefillTpsMatch = usageStr.match(/"prefill_tok_per_sec"\s*:\s*([0-9]+(?:\.[0-9]+)?)/);

  const serverTimings: ServerTimings = {};
  if (decodeTpsMatch) {
    const val = parseFloat(decodeTpsMatch[1]);
    if (val > 0) serverTimings.decodeTps = val;
  }
  if (prefillTpsMatch) {
    const val = parseFloat(prefillTpsMatch[1]);
    if (val > 0) serverTimings.prefillTps = val;
  }

  const cacheReadTokens = cacheReadMatch
    ? parseInt(cacheReadMatch[1], 10)
    : prefixCachedMatch
      ? parseInt(prefixCachedMatch[1], 10)
      : undefined;

  return {
    promptTokens,
    completionTokens,
    totalTokens,
    cacheCreationInputTokens: cacheCreationMatch ? parseInt(cacheCreationMatch[1], 10) : undefined,
    cacheReadInputTokens: cacheReadTokens,
    ...(Object.keys(serverTimings).length > 0 ? { serverTimings } : {}),
    found: true,
  };
}

/**
 * Extracts token usage counts and optional server-reported timing metrics
 * from SSE streams (OpenAI / flex-cli / llama.cpp / vLLM) or non-streaming JSON responses.
 */
export function extractTokensFromStream(chunks: Buffer[]): TokenExtractResult | null {
  let combined = '';
  for (const chunk of chunks) {
    combined += chunk.toString('utf8');
  }

  const payloads = parsePayloadsFromResponse(combined);

  let promptTokens: number | null = null;
  let completionTokens: number | null = null;
  let totalTokens: number | null = null;
  let cacheCreationInputTokens: number | undefined;
  let cacheReadInputTokens: number | undefined;
  const serverTimings: ServerTimings = {};

  for (const obj of payloads) {
    if (!obj || typeof obj !== 'object') continue;

    mergeServerTimings(serverTimings, obj);

    const usage = obj.usage;
    if (usage && typeof usage === 'object') {
      const p = asNonNegativeInt(usage.prompt_tokens);
      const c = asNonNegativeInt(usage.completion_tokens);
      const t = asNonNegativeInt(usage.total_tokens);

      if (promptTokens === null && p !== undefined && c !== undefined) {
        promptTokens = p;
        completionTokens = c;
        totalTokens = t !== undefined ? t : p + c;

        cacheCreationInputTokens = asNonNegativeInt(usage.cache_creation_input_tokens);
        cacheReadInputTokens =
          asNonNegativeInt(usage.cache_read_input_tokens) ??
          asNonNegativeInt(usage.prefix_cached_tokens) ??
          asNonNegativeInt(usage.prompt_tokens_details?.cached_tokens);
      }
    }

    if (cacheReadInputTokens === undefined && obj.timings && typeof obj.timings === 'object') {
      cacheReadInputTokens = asNonNegativeInt(obj.timings.cache_n);
    }
  }

  if (promptTokens !== null && completionTokens !== null && totalTokens !== null) {
    return {
      promptTokens,
      completionTokens,
      totalTokens,
      cacheCreationInputTokens,
      cacheReadInputTokens,
      ...(Object.keys(serverTimings).length > 0 ? { serverTimings } : {}),
      found: true,
    };
  }

  return extractUsageViaRegexFallback(combined);
}
