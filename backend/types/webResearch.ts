export const WEB_SEARCH_PROVIDERS = [
  "ddg_html",
  "brave",
  "tavily",
  "exa",
  "serper",
  "searxng",
] as const;

export type WebSearchProvider = (typeof WEB_SEARCH_PROVIDERS)[number];

export interface WebResearchConfig {
  enabled: boolean;
  provider: string;
  apiKey?: string;
  baseUrl?: string;
  fetchMaxBytes: number;
  fetchTimeoutMs: number;
  searchTimeoutMs: number;
  allowDomains: string[];
  denyDomains: string[];
  cacheMaxEntries: number;
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResponse {
  query: string;
  provider: string;
  cached: boolean;
  results: WebSearchResult[];
}

export interface WebFetchResponse {
  url: string;
  final_url: string;
  status: number;
  content_type: string;
  title?: string;
  content: string;
  char_count: number;
  truncated: boolean;
  cached: boolean;
}

export interface WebPage {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  body: Buffer;
}

export interface WebUrlPolicy {
  allowDomains: string[];
  denyDomains: string[];
  /** Explicitly configured provider endpoints may use private addresses. */
  allowPrivate?: boolean;
}

export class WebResearchError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;

  constructor(
    status: number,
    code: string,
    message: string,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "WebResearchError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function isWebSearchProvider(
  provider: string,
): provider is WebSearchProvider {
  return (WEB_SEARCH_PROVIDERS as readonly string[]).includes(provider);
}
