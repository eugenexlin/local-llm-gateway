interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/** Bounded in-memory LRU with per-entry TTL. */
export class TtlLruCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries: number,
    private readonly now: () => number = Date.now,
  ) {}

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    // Refresh recency without extending the TTL.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T): void {
    this.entries.delete(key);
    this.entries.set(key, {
      value,
      expiresAt: this.now() + this.ttlMs,
    });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

interface BucketState {
  tokens: number;
  lastRefill: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterMs: number;
}

/** A per-key token bucket; failed requests do not consume tokens. */
export class TokenBucketRateLimiter {
  private readonly buckets = new Map<string, BucketState>();

  constructor(
    private readonly requestsPerSecond = 1,
    private readonly burst = 5,
    private readonly now: () => number = Date.now,
  ) {}

  consume(key: string): RateLimitDecision {
    const current = this.now();
    const state = this.buckets.get(key) ?? {
      tokens: this.burst,
      lastRefill: current,
    };
    const elapsedSeconds = Math.max(0, current - state.lastRefill) / 1000;
    state.tokens = Math.min(
      this.burst,
      state.tokens + elapsedSeconds * this.requestsPerSecond,
    );
    state.lastRefill = current;
    this.buckets.set(key, state);

    if (state.tokens >= 1) {
      state.tokens -= 1;
      return { allowed: true, retryAfterMs: 0 };
    }

    const retryAfterMs = Math.max(
      1,
      Math.ceil(((1 - state.tokens) / this.requestsPerSecond) * 1000),
    );
    return { allowed: false, retryAfterMs };
  }

  clear(): void {
    this.buckets.clear();
  }
}
