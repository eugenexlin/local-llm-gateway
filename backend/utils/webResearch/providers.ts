import {
  WebResearchError,
  isWebSearchProvider,
  type WebResearchConfig,
  type WebSearchResult,
} from "../../types/webResearch";
import { cancelResponse, readBoundedBody } from "./fetcher";
import { decodeHtmlEntities, stripHtmlToText } from "./extract";
import { domainMatches } from "./security";

export interface SearchInput {
  query: string;
  maxResults: number;
  domains: string[];
  recencyDays?: number;
}

const SEARCH_BODY_LIMIT = 2 * 1024 * 1024;

function providerError(message: string): WebResearchError {
  return new WebResearchError(502, "upstream_error", message);
}

function freshness(recencyDays: number | undefined): string | undefined {
  if (!recencyDays) return undefined;
  if (recencyDays <= 1) return "day";
  if (recencyDays <= 7) return "week";
  if (recencyDays <= 30) return "month";
  return "year";
}

function braveFreshness(recencyDays: number | undefined): string | undefined {
  if (!recencyDays) return undefined;
  if (recencyDays <= 1) return "pd";
  if (recencyDays <= 7) return "pw";
  if (recencyDays <= 30) return "pm";
  return "py";
}

function queryWithDomains(query: string, domains: string[]): string {
  if (domains.length === 0) return query;
  const clauses = domains.map((domain) => `site:${domain}`).join(" OR ");
  return domains.length > 1 ? `${query} (${clauses})` : `${query} ${clauses}`;
}

function withQuery(base: string, params: Record<string, string | number | undefined>): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url.toString();
}

async function providerResponse(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<{ response: Response; body: string }> {
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        "User-Agent": "local-llm-gateway-web/1.0",
        Accept: "application/json, text/html",
        ...init.headers,
      },
      signal,
    });
  } catch (error) {
    if (error instanceof WebResearchError) throw error;
    throw providerError(error instanceof Error ? error.message : "Search provider request failed.");
  }

  if (response.status === 429) {
    const retryAfter = Number(response.headers.get("retry-after"));
    await cancelResponse(response);
    throw new WebResearchError(
      429,
      "rate_limited",
      "Search provider rate limit reached.",
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
    );
  }
  const body = (await readBoundedBody(response, SEARCH_BODY_LIMIT)).toString("utf8");
  if (response.status === 202) {
    throw new WebResearchError(
      503,
      "provider_blocked",
      "Search provider returned an anti-bot challenge.",
    );
  }
  if (response.status === 403 && /captcha|challenge|anomaly|unusual traffic/i.test(body)) {
    throw new WebResearchError(
      503,
      "provider_blocked",
      "Search provider returned an anti-bot challenge.",
    );
  }
  if (!response.ok) {
    throw providerError(`Search provider returned HTTP ${response.status}.`);
  }
  return { response, body };
}

function parseJson(body: string): any {
  try {
    return JSON.parse(body);
  } catch {
    throw providerError("Search provider returned invalid JSON.");
  }
}

function normalizeResultUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  let value = decodeHtmlEntities(raw.trim());
  if (value.startsWith("//")) value = `https:${value}`;
  try {
    const url = new URL(value, "https://html.duckduckgo.com");
    if (
      /(^|\.)duckduckgo\.com$/i.test(url.hostname) &&
      url.pathname === "/l/" &&
      url.searchParams.get("uddg")
    ) {
      return normalizeResultUrl(url.searchParams.get("uddg"));
    }
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password &&
      !/(^|\.)duckduckgo\.com$/i.test(url.hostname)
    ) {
      return url.toString();
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function htmlAttribute(attributes: string, name: string): string | undefined {
  const match = attributes.match(
    new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"),
  );
  return match ? match[1] ?? match[2] ?? match[3] ?? "" : undefined;
}

/** Parse both DuckDuckGo HTML and Lite result markup without a DOM dependency. */
export function parseDdgHtml(html: string): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const seen = new Set<string>();
  const add = (titleValue: string, urlValue: unknown, snippetValue = ""): void => {
    const title = stripHtmlToText(titleValue);
    const url = normalizeResultUrl(urlValue);
    if (!title || !url || seen.has(url)) return;
    seen.add(url);
    results.push({ title, url, snippet: stripHtmlToText(snippetValue).slice(0, 300) });
  };

  const resultAnchor = /<a\b([^>]*class=["'][^"']*result__a[^"']*["'][^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = resultAnchor.exec(html))) {
    const href = htmlAttribute(match[1], "href");
    const after = html.slice(resultAnchor.lastIndex, resultAnchor.lastIndex + 2500);
    const snippet = after.match(
      /<a\b[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/a>/i,
    ) || after.match(/<div\b[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    add(match[2], href, snippet?.[1] ?? "");
  }
  if (results.length > 0) return results;

  // Lite layouts use ordinary table links rather than result__a classes.
  const link = /<a\b([^>]*href=["'][^"']+["'][^>]*)>([\s\S]*?)<\/a>/gi;
  while ((match = link.exec(html))) {
    const href = htmlAttribute(match[1], "href");
    const title = stripHtmlToText(match[2]);
    if (!title || /^\s*(next|previous|more|settings|help)\s*$/i.test(title)) continue;
    const after = html.slice(link.lastIndex, link.lastIndex + 1200);
    const snippet = after.match(/<td\b[^>]*>([\s\S]*?)<\/td>/i);
    add(match[2], href, snippet?.[1] ?? "");
  }
  return results;
}

function normalizeJsonResults(payload: any, key = "results"): any[] {
  if (Array.isArray(payload?.[key])) return payload[key];
  if (Array.isArray(payload?.web?.results)) return payload.web.results;
  if (Array.isArray(payload?.organic)) return payload.organic;
  return [];
}

function resultFromJson(item: any): { title: string; url: string; snippet: string } | null {
  const title = typeof item?.title === "string" ? item.title : "";
  const url = normalizeResultUrl(item?.url ?? item?.link);
  if (!title || !url) return null;
  const snippet = String(item?.description ?? item?.snippet ?? item?.content ?? item?.text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
  return { title: stripHtmlToText(title), url, snippet };
}

function jsonResults(body: string): Array<{ title: string; url: string; snippet: string }> {
  const payload = parseJson(body);
  const seen = new Set<string>();
  const results: Array<{ title: string; url: string; snippet: string }> = [];
  for (const item of normalizeJsonResults(payload)) {
    const result = resultFromJson(item);
    if (result && !seen.has(result.url)) {
      seen.add(result.url);
      results.push(result);
    }
  }
  return results;
}

function requireApiKey(config: WebResearchConfig): string {
  if (!config.apiKey) {
    throw new WebResearchError(
      503,
      "provider_blocked",
      `Search provider ${config.provider} requires WEB_SEARCH_API_KEY.`,
    );
  }
  return config.apiKey;
}

async function searchDdg(input: SearchInput, signal: AbortSignal) {
  const url = withQuery("https://html.duckduckgo.com/html/", {
    q: queryWithDomains(input.query, input.domains),
  });
  const { body } = await providerResponse(url, { method: "GET" }, signal);
  const results = parseDdgHtml(body);
  if (
    results.length === 0 &&
    /captcha|anomaly|unusual traffic|anti-bot challenge|are you a human|bot detection|challenge/i.test(body)
  ) {
    throw new WebResearchError(
      503,
      "provider_blocked",
      "Search provider returned an anti-bot challenge.",
    );
  }
  return results;
}

async function searchJsonProvider(
  config: WebResearchConfig,
  input: SearchInput,
  signal: AbortSignal,
) {
  const fresh = freshness(input.recencyDays);
  const scopedQuery = queryWithDomains(input.query, input.domains);
  let url: string;
  let init: RequestInit;
  switch (config.provider) {
    case "brave": {
      url = withQuery("https://api.search.brave.com/res/v1/web/search", {
        q: scopedQuery,
        count: input.maxResults,
        freshness: braveFreshness(input.recencyDays),
      });
      init = { method: "GET", headers: { "X-Subscription-Token": requireApiKey(config) } };
      break;
    }
    case "tavily":
      url = "https://api.tavily.com/search";
      init = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: requireApiKey(config),
          query: input.query,
          max_results: input.maxResults,
          time_range: fresh,
          ...(input.domains.length > 0 ? { include_domains: input.domains } : {}),
        }),
      };
      break;
    case "exa":
      url = "https://api.exa.ai/search";
      init = {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-api-key": requireApiKey(config) },
        body: JSON.stringify({
          query: input.query,
          numResults: input.maxResults,
          contents: { text: true },
          ...(input.domains.length > 0 ? { includeDomains: input.domains } : {}),
        }),
      };
      break;
    case "serper":
      url = "https://google.serper.dev/search";
      init = {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-API-Key": requireApiKey(config) },
        body: JSON.stringify({ q: scopedQuery, num: input.maxResults }),
      };
      break;
    case "searxng": {
      if (!config.baseUrl) {
        throw new WebResearchError(503, "provider_blocked", "searxng requires WEB_SEARCH_BASE_URL.");
      }
      let base: URL;
      try {
        base = new URL(config.baseUrl);
      } catch {
        throw new WebResearchError(503, "provider_blocked", "WEB_SEARCH_BASE_URL is invalid.");
      }
      if (base.protocol !== "http:" && base.protocol !== "https:") {
        throw new WebResearchError(503, "provider_blocked", "searxng base URL must use HTTP(S).");
      }
      if (base.username || base.password) {
        throw new WebResearchError(503, "provider_blocked", "searxng base URL must not contain userinfo.");
      }
      url = withQuery(`${config.baseUrl.replace(/\/+$/, "")}/search`, {
        q: scopedQuery,
        format: "json",
      });
      init = { method: "GET" };
      break;
    }
    default:
      throw new WebResearchError(503, "provider_blocked", `Unsupported search provider ${config.provider}.`);
  }
  const { body } = await providerResponse(url, init, signal);
  return jsonResults(body);
}

export async function searchWithProvider(
  config: WebResearchConfig,
  input: SearchInput,
  signal: AbortSignal,
): Promise<WebSearchResult[]> {
  if (!isWebSearchProvider(config.provider)) {
    throw new WebResearchError(503, "provider_blocked", `Unsupported search provider ${config.provider}.`);
  }
  const results = config.provider === "ddg_html"
    ? await searchDdg(input, signal)
    : await searchJsonProvider(config, input, signal);
  const allowed = new Set(input.domains.map((domain) => domain.toLowerCase()));
  const seen = new Set<string>();
  const normalized: WebSearchResult[] = [];
  for (const result of results) {
    let hostname = "";
    try {
      hostname = new URL(result.url).hostname.toLowerCase();
    } catch {
      continue;
    }
    if (allowed.size > 0 && ![...allowed].some((domain) => domainMatches(hostname, domain))) {
      continue;
    }
    if (seen.has(result.url)) continue;
    seen.add(result.url);
    normalized.push({
      title: stripHtmlToText(result.title),
      url: result.url,
      snippet: stripHtmlToText(result.snippet).slice(0, 300),
    });
    if (normalized.length >= input.maxResults) break;
  }
  return normalized;
}
