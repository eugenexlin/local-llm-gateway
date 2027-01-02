import express from "express";
import http from "http";
import { hashKey } from "../utils/hash";
import { WebResearchError } from "../types/webResearch";
import { createWebRouter } from "../routes/web";
import type { WebResearchService } from "../utils/webResearch/service";

const API_KEY = "lf_web_research_test_key";
const KEY_RECORDS: Record<string, any> = {
  [hashKey(API_KEY)]: {
    id: "web-key",
    user_id: "user-a",
    name: "WebKey",
    key_prefix: "lf_web",
  },
};

jest.mock("../database", () => ({
  __esModule: true,
  isReady: jest.fn(() => true),
  validateApiKey: jest.fn((keyHash: string) => KEY_RECORDS[keyHash] ?? null),
  updateApiKeyPrefix: jest.fn(),
  default: {},
}));

const searchResponse = {
  query: "Bun",
  provider: "ddg_html",
  cached: false,
  results: [{ title: "Bun", url: "https://bun.sh", snippet: "Docs" }],
};
const fetchResponse = {
  url: "https://example.com",
  final_url: "https://example.com",
  status: 200,
  content_type: "text/plain",
  content: "hello",
  char_count: 5,
  truncated: false,
  cached: false,
};

describe("/v1 web research routes", () => {
  let server: http.Server;
  let baseUrl: string;
  let service: jest.Mocked<WebResearchService>;

  beforeAll(async () => {
    service = {
      search: jest.fn(),
      fetch: jest.fn(),
      capabilities: jest.fn(),
      clearCache: jest.fn(),
    } as any;
    const app = express();
    app.use(express.json());
    app.use("/v1", createWebRouter(service));
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    jest.clearAllMocks();
    service.search.mockResolvedValue(searchResponse);
    service.fetch.mockResolvedValue(fetchResponse);
    service.capabilities.mockReturnValue({
      web_search: true,
      web_fetch: true,
      web_search_provider: "ddg_html",
    });
  });

  const post = (path: string, body: any, authenticated = true) =>
    fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(authenticated ? { Authorization: `Bearer ${API_KEY}` } : {}),
      },
      body: JSON.stringify(body),
    });

  it("requires API-key authentication and uses the contract error envelope", async () => {
    const response = await post("/v1/web/search", { query: "Bun" }, false);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: {
        code: "unauthorized",
        message: "Invalid or missing gateway Bearer token.",
      },
    });
    expect(service.search).not.toHaveBeenCalled();
  });

  it("routes search requests with the authenticated client identity and cache header", async () => {
    const response = await post("/v1/web/search", { query: "Bun" });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-cache")).toBe("MISS");
    expect(await response.json()).toEqual(searchResponse);
    expect(service.search).toHaveBeenCalledWith(
      { query: "Bun" },
      "web-key",
      expect.any(AbortSignal),
    );

    service.search.mockResolvedValueOnce({ ...searchResponse, cached: true });
    const cached = await post("/v1/web/search", { query: "Bun" });
    expect(cached.headers.get("x-cache")).toBe("HIT");
  });

  it("routes fetch requests and returns cache metadata", async () => {
    const response = await post("/v1/web/fetch", { url: "https://example.com" });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-cache")).toBe("MISS");
    expect(await response.json()).toEqual(fetchResponse);
    expect(service.fetch).toHaveBeenCalledWith(
      { url: "https://example.com" },
      "web-key",
      expect.any(AbortSignal),
    );
  });

  it("maps gateway errors and rate-limit retry headers", async () => {
    service.fetch.mockRejectedValueOnce(
      new WebResearchError(403, "ssrf_blocked", "Private target."),
    );
    const blocked = await post("/v1/web/fetch", { url: "http://127.0.0.1" });
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toEqual({
      error: { code: "ssrf_blocked", message: "Private target." },
    });

    service.search.mockRejectedValueOnce(
      new WebResearchError(429, "rate_limited", "Slow down.", 3),
    );
    const limited = await post("/v1/web/search", { query: "Bun" });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("3");
    expect(await limited.json()).toEqual({
      error: { code: "rate_limited", message: "Slow down." },
    });
  });

  it("advertises capabilities without changing the route schema", async () => {
    const response = await fetch(`${baseUrl}/v1/status`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      capabilities: {
        web_search: true,
        web_fetch: true,
        web_search_provider: "ddg_html",
      },
    });
  });
});
