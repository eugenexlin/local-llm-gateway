import {
  WebResearchError,
  isWebSearchProvider,
  type WebFetchResponse,
  type WebResearchConfig,
  type WebSearchResponse,
} from "../../types/webResearch";
import { getWebResearchConfig } from "./config";
import { TtlLruCache, TokenBucketRateLimiter } from "./cache";
import { extractWebContent } from "./extract";
import { fetchWebPage, withTimeout } from "./fetcher";
import { searchWithProvider, type SearchInput } from "./providers";
import { assertDomainPolicy, parseWebUrl } from "./security";

const SEARCH_TTL_MS = 15 * 60 * 1000;
const FETCH_TTL_MS = 30 * 60 * 1000;
const DEFAULT_MAX_RESULTS = 5;
const DEFAULT_MAX_CHARS = 12_000;

export interface WebSearchRequest {
  query?: unknown;
  max_results?: unknown;
  domains?: unknown;
  recency_days?: unknown;
}

export interface WebFetchRequest {
  url?: unknown;
  max_chars?: unknown;
  format?: unknown;
}

export interface WebResearchService {
  search: (
    body: WebSearchRequest | undefined,
    clientKey: string,
    signal?: AbortSignal,
  ) => Promise<WebSearchResponse>;
  fetch: (
    body: WebFetchRequest | undefined,
    clientKey: string,
    signal?: AbortSignal,
  ) => Promise<WebFetchResponse>;
  capabilities: () => {
    web_search: boolean;
    web_fetch: boolean;
    web_search_provider: string;
  };
  clearCache: () => void;
}

function invalid(message: string): WebResearchError {
  return new WebResearchError(400, "invalid_request", message);
}

function numberOption(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw invalid(`${name} must be a number.`);
  }
  return Math.min(maximum, Math.max(minimum, Math.trunc(value)));
}

export function parseSearchRequest(body: WebSearchRequest | undefined): SearchInput & { query: string; recencyDays?: number } {
  const query = typeof body?.query === "string" ? body.query.trim() : "";
  if (!query) throw invalid("query is required and must be a non-empty string.");
  if (query.length > 400) throw invalid("query must be at most 400 characters.");

  let domains: string[] = [];
  if (body?.domains !== undefined) {
    if (!Array.isArray(body.domains) || body.domains.length > 5) {
      throw invalid("domains must be an array containing at most 5 hostnames.");
    }
    domains = body.domains.map((domain) => {
      if (typeof domain !== "string") throw invalid("domains must contain only hostnames.");
      const normalized = domain
        .trim()
        .toLowerCase()
        .replace(/^\*\./, "")
        .replace(/^\./, "")
        .replace(/\.$/, "");
      if (!normalized || normalized.includes("://") || normalized.includes("/") || normalized.includes(":")) {
        throw invalid("domains must contain valid hostnames without URL schemes or ports.");
      }
      return normalized;
    });
  }

  let recencyDays: number | undefined;
  if (body?.recency_days !== undefined) {
    if (typeof body.recency_days !== "number" || !Number.isFinite(body.recency_days) || body.recency_days < 0) {
      throw invalid("recency_days must be a non-negative number.");
    }
    recencyDays = body.recency_days;
  }
  return {
    query: query.replace(/\s+/g, " "),
    maxResults: numberOption(body?.max_results, DEFAULT_MAX_RESULTS, 1, 10, "max_results"),
    domains,
    recencyDays,
  };
}

export function parseFetchRequest(body: WebFetchRequest | undefined): {
  url: string;
  maxChars: number;
  format: "markdown" | "text";
} {
  if (typeof body?.url !== "string") throw invalid("url is required.");
  const url = parseWebUrl(body.url).toString();
  const format = body?.format ?? "markdown";
  if (format !== "markdown" && format !== "text") {
    throw invalid("format must be either markdown or text.");
  }
  return {
    url,
    maxChars: numberOption(body?.max_chars, DEFAULT_MAX_CHARS, 1000, 32_000, "max_chars"),
    format,
  };
}

function searchCacheKey(input: SearchInput): string {
  return JSON.stringify({
    query: input.query,
    max_results: input.maxResults,
    domains: [...input.domains].sort(),
    recency_days: input.recencyDays ?? null,
  });
}

function fetchCacheKey(input: ReturnType<typeof parseFetchRequest>): string {
  return JSON.stringify({
    url: input.url,
    format: input.format,
    max_chars: input.maxChars,
  });
}

function assertEnabled(config: WebResearchConfig): void {
  if (!config.enabled) {
    throw new WebResearchError(503, "web_disabled", "Web research is disabled in gateway config.");
  }
}

function rateLimitError(retryAfterMs: number): WebResearchError {
  return new WebResearchError(
    429,
    "rate_limited",
    "Web research rate limit reached. Try again later.",
    Math.max(1, Math.ceil(retryAfterMs / 1000)),
  );
}

function rethrowUpstream(error: unknown): never {
  if (error instanceof WebResearchError) throw error;
  throw new WebResearchError(
    502,
    "upstream_error",
    error instanceof Error ? error.message : "Upstream web request failed.",
  );
}

export function createWebResearchService(
  getConfig: () => WebResearchConfig = getWebResearchConfig,
  now: () => number = Date.now,
): WebResearchService {
  let searchCache = new TtlLruCache<WebSearchResponse>(SEARCH_TTL_MS, 256, now);
  let fetchCache = new TtlLruCache<WebFetchResponse>(FETCH_TTL_MS, 256, now);
  let cacheCapacity = 256;
  const clientLimiter = new TokenBucketRateLimiter(1, 5, now);
  const ddgLimiter = new TokenBucketRateLimiter(1, 5, now);

  const ensureCapacity = (config: WebResearchConfig): void => {
    // Config is read per request; recreate bounded caches if the operator changes the cap.
    if (cacheCapacity !== config.cacheMaxEntries) {
      cacheCapacity = config.cacheMaxEntries;
      searchCache = new TtlLruCache<WebSearchResponse>(SEARCH_TTL_MS, cacheCapacity, now);
      fetchCache = new TtlLruCache<WebFetchResponse>(FETCH_TTL_MS, cacheCapacity, now);
    }
  };

  return {
    capabilities: () => {
      const config = getConfig();
      return {
        web_search: config.enabled,
        web_fetch: config.enabled,
        web_search_provider: config.provider,
      };
    },

    clearCache: () => {
      searchCache.clear();
      fetchCache.clear();
      clientLimiter.clear();
      ddgLimiter.clear();
    },

    search: async (body, clientKey, signal) => {
      const config = getConfig();
      assertEnabled(config);
      if (!isWebSearchProvider(config.provider)) {
        throw new WebResearchError(503, "provider_blocked", `Unsupported search provider ${config.provider}.`);
      }
      ensureCapacity(config);
      const input = parseSearchRequest(body);
      const key = searchCacheKey(input);
      const cached = searchCache.get(key);
      if (cached && cached.provider === config.provider) return { ...cached, cached: true };

      const clientDecision = clientLimiter.consume(clientKey);
      if (!clientDecision.allowed) throw rateLimitError(clientDecision.retryAfterMs);
      if (config.provider === "ddg_html") {
        const upstreamDecision = ddgLimiter.consume("ddg_html");
        if (!upstreamDecision.allowed) throw rateLimitError(upstreamDecision.retryAfterMs);
      }

      const results = await withTimeout(config.searchTimeoutMs, signal, async (requestSignal) => {
        try {
          return await searchWithProvider(config, input, requestSignal);
        } catch (error) {
          rethrowUpstream(error);
        }
      });
      const response: WebSearchResponse = {
        query: input.query,
        provider: config.provider,
        cached: false,
        results,
      };
      searchCache.set(key, response);
      return response;
    },

    fetch: async (body, clientKey, signal) => {
      const config = getConfig();
      assertEnabled(config);
      ensureCapacity(config);
      const input = parseFetchRequest(body);
      const key = fetchCacheKey(input);
      const cached = fetchCache.get(key);
      if (cached) {
        const domainPolicy = {
          allowDomains: config.allowDomains,
          denyDomains: config.denyDomains,
        };
        assertDomainPolicy(new URL(input.url), domainPolicy);
        if (cached.final_url && cached.final_url !== input.url) {
          assertDomainPolicy(new URL(cached.final_url), domainPolicy);
        }
        return { ...cached, cached: true };
      }

      const clientDecision = clientLimiter.consume(clientKey);
      if (!clientDecision.allowed) throw rateLimitError(clientDecision.retryAfterMs);

      const page = await withTimeout(config.fetchTimeoutMs, signal, async (requestSignal) => {
        try {
          return await fetchWebPage(input.url, config, requestSignal);
        } catch (error) {
          rethrowUpstream(error);
        }
      });
      const extracted = extractWebContent(
        page.body,
        page.contentType,
        page.finalUrl,
        input.maxChars,
        input.format,
      );
      const response: WebFetchResponse = {
        url: page.url,
        final_url: page.finalUrl,
        status: page.status,
        content_type: page.contentType,
        title: extracted.title,
        content: extracted.content,
        char_count: extracted.content.length,
        truncated: extracted.truncated,
        cached: false,
      };
      fetchCache.set(key, response);
      return response;
    },
  };
}
