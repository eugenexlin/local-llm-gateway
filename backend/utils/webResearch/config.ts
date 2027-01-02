import type { WebResearchConfig } from "../../types/webResearch";

const DEFAULT_FETCH_MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
const DEFAULT_SEARCH_TIMEOUT_MS = 10_000;
const DEFAULT_CACHE_ENTRIES = 256;

function positiveInteger(
  value: string | undefined,
  fallback: number,
): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0
    ? Math.floor(parsed)
    : fallback;
}

function booleanEnv(value: string | undefined, fallback = false): boolean {
  if (value === undefined) return fallback;
  return value.trim().toLowerCase() === "true" || value.trim() === "1";
}

function listEnv(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Read web settings at request time so tests and long-running gateways can
 * update their environment without rebuilding the process.
 */
export function getWebResearchConfig(): WebResearchConfig {
  const baseUrl = process.env.WEB_SEARCH_BASE_URL?.trim();
  const apiKey = process.env.WEB_SEARCH_API_KEY?.trim();

  return {
    enabled: booleanEnv(process.env.WEB_RESEARCH_ENABLED),
    provider: (
      process.env.WEB_SEARCH_PROVIDER || "ddg_html"
    )
      .trim()
      .toLowerCase(),
    apiKey: apiKey || undefined,
    baseUrl: baseUrl || undefined,
    fetchMaxBytes: positiveInteger(
      process.env.WEB_FETCH_MAX_BYTES,
      DEFAULT_FETCH_MAX_BYTES,
    ),
    fetchTimeoutMs: positiveInteger(
      process.env.WEB_FETCH_TIMEOUT_MS,
      DEFAULT_FETCH_TIMEOUT_MS,
    ),
    searchTimeoutMs: positiveInteger(
      process.env.WEB_SEARCH_TIMEOUT_MS,
      DEFAULT_SEARCH_TIMEOUT_MS,
    ),
    allowDomains: listEnv(process.env.WEB_ALLOW_DOMAINS),
    denyDomains: listEnv(process.env.WEB_DENY_DOMAINS),
    cacheMaxEntries: positiveInteger(
      process.env.WEB_CACHE_MAX_ENTRIES,
      DEFAULT_CACHE_ENTRIES,
    ),
  };
}
