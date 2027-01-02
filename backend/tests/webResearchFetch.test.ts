import dns from "node:dns";
import {
  WebResearchError,
  type WebResearchConfig,
} from "../types/webResearch";
import { fetchWebPage, withTimeout } from "../utils/webResearch/fetcher";
import { createWebResearchService } from "../utils/webResearch/service";

const config = (): WebResearchConfig => ({
  enabled: true,
  provider: "ddg_html",
  fetchMaxBytes: 2 * 1024 * 1024,
  fetchTimeoutMs: 1000,
  searchTimeoutMs: 1000,
  allowDomains: [],
  denyDomains: [],
  cacheMaxEntries: 256,
});

function mockPublicDns(): void {
  jest.spyOn(dns.promises, "lookup").mockImplementation((async () => [
    { address: "93.184.216.34", family: 4 },
  ]) as any);
}

describe("web upstream fetching", () => {
  afterEach(() => jest.restoreAllMocks());

  it("fetches a bounded text response with clean headers", async () => {
    mockPublicDns();
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("hello", {
        status: 200,
        headers: { "Content-Type": "text/plain" },
      }),
    );
    const page = await fetchWebPage("https://example.com/docs", config());
    expect(page.body.toString()).toBe("hello");
    expect(page.finalUrl).toBe("https://example.com/docs");
    const [, init] = fetchMock.mock.calls[0];
    expect(init?.headers).toMatchObject({
      "User-Agent": "local-llm-gateway-web/1.0",
    });
    expect(init?.headers).not.toHaveProperty("Authorization");
    expect(init?.headers).not.toHaveProperty("Cookie");
  });

  it("rechecks SSRF policy on every redirect hop", async () => {
    mockPublicDns();
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { Location: "http://127.0.0.1/private" },
      }),
    );
    await expect(
      fetchWebPage("https://example.com/start", config()),
    ).rejects.toMatchObject({ status: 403, code: "ssrf_blocked" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects unsupported content types and oversized streams", async () => {
    mockPublicDns();
    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("image", {
        status: 200,
        headers: { "Content-Type": "image/png" },
      }),
    );
    await expect(
      fetchWebPage("https://example.com/image", config()),
    ).rejects.toMatchObject({ status: 415, code: "unsupported_content_type" });

    jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("123456789012", {
        status: 200,
        headers: { "Content-Type": "text/plain" },
      }),
    );
    await expect(
      fetchWebPage("https://example.com/large", { ...config(), fetchMaxBytes: 10 }),
    ).rejects.toMatchObject({ status: 502, code: "upstream_error" });
  });

  it("enforces timeout even when an upstream operation ignores abort", async () => {
    await expect(
      withTimeout(10, undefined, () => new Promise<Response>(() => {})),
    ).rejects.toMatchObject({ status: 504, code: "timeout" });
  });

  it("maps an upstream timeout to 504", async () => {
    mockPublicDns();
    jest.spyOn(globalThis, "fetch").mockImplementation(
      ((_url: any, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        })) as any,
    );
    await expect(
      withTimeout(10, undefined, (signal) =>
        fetchWebPage("https://example.com/slow", config(), signal),
      ),
    ).rejects.toMatchObject({ status: 504, code: "timeout" });
  });
});

describe("web research service caching and disabled state", () => {
  afterEach(() => jest.restoreAllMocks());

  it("caches deterministic search responses", async () => {
    const fetchMock = jest.spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response(
          `<a class="result__a" href="https://bun.sh/docs">Bun Docs</a><a class="result__snippet">Documentation</a>`,
          { status: 200, headers: { "Content-Type": "text/html" } },
        )) as any,
    );
    const service = createWebResearchService(() => config(), () => 0);
    const first = await service.search({ query: "Bun" }, "client-a");
    const second = await service.search({ query: "Bun" }, "client-a");
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.results[0].url).toBe("https://bun.sh/docs");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("caches fetched pages and reports HIT semantics through cached flags", async () => {
    mockPublicDns();
    const fetchMock = jest.spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response("hello", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        })) as any,
    );
    const service = createWebResearchService(() => config(), () => 0);
    const first = await service.fetch({ url: "https://example.com" }, "client-a");
    const second = await service.fetch({ url: "https://example.com" }, "client-a");
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    expect(second.content).toBe("hello");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("revalidates both original and final domain policy on cached fetches", async () => {
    mockPublicDns();
    const fetchMock = jest.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { Location: "https://target.example.org/docs" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("hello", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        }),
      );
    const settings = config();
    const service = createWebResearchService(() => settings, () => 0);
    await service.fetch({ url: "https://origin.example.com/start" }, "client-a");

    settings.denyDomains = ["origin.example.com"];
    await expect(
      service.fetch({ url: "https://origin.example.com/start" }, "client-a"),
    ).rejects.toMatchObject({ status: 403, code: "domain_blocked" });

    settings.denyDomains = ["target.example.org"];
    await expect(
      service.fetch({ url: "https://origin.example.com/start" }, "client-a"),
    ).rejects.toMatchObject({ status: 403, code: "domain_blocked" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("allows legitimate DDG queries containing challenge keywords when results exist", async () => {
    const fetchMock = jest.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          `<input value="anomaly detection" /><a class="result__a" href="https://docs.python.org/anomaly">Anomaly Detection Guide</a><a class="result__snippet">Detecting anomalies and bot detection patterns.</a>`,
          { status: 200, headers: { "Content-Type": "text/html" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          `<html><body><div class="anomaly-modal">Please complete the captcha challenge</div></body></html>`,
          { status: 200, headers: { "Content-Type": "text/html" } },
        ),
      );
    const service = createWebResearchService(() => config(), () => 0);
    const ok = await service.search(
      { query: "anomaly detection", domains: ["docs.python.org"] },
      "client-a",
    );
    expect(ok.results).toHaveLength(1);
    expect(ok.results[0].url).toBe("https://docs.python.org/anomaly");
    expect(String(fetchMock.mock.calls[0][0])).toContain(
      encodeURIComponent("anomaly detection site:docs.python.org").replace(/%20/g, "+"),
    );

    await expect(
      service.search({ query: "blocked query" }, "client-a"),
    ).rejects.toMatchObject({ status: 503, code: "provider_blocked" });
  });

  it("forwards Brave freshness codes and domain filters upstream", async () => {
    const fetchMock = jest.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          web: {
            results: [
              { title: "Bun", url: "https://bun.sh/docs", description: "Fast" },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const service = createWebResearchService(
      () => ({ ...config(), provider: "brave", apiKey: "brave-key" }),
      () => 0,
    );
    const result = await service.search(
      { query: "Bun", domains: ["bun.sh"], recency_days: 7 },
      "client-a",
    );
    expect(result.results).toHaveLength(1);
    const requestedUrl = new URL(String(fetchMock.mock.calls[0][0]));
    expect(requestedUrl.searchParams.get("freshness")).toBe("pw");
    expect(requestedUrl.searchParams.get("fresh")).toBeNull();
    expect(requestedUrl.searchParams.get("q")).toBe("Bun site:bun.sh");
  });

  it("applies the shared DuckDuckGo upstream rate limit across clients", async () => {
    const fetchMock = jest.spyOn(globalThis, "fetch").mockImplementation(
      (async () =>
        new Response("<html><body></body></html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        })) as any,
    );
    const service = createWebResearchService(() => config(), () => 0);
    for (let index = 0; index < 5; index += 1) {
      await service.search({ query: `query-${index}` }, `client-${index}`);
    }
    await expect(
      service.search({ query: "query-5" }, "client-5"),
    ).rejects.toMatchObject({ status: 429, code: "rate_limited" });
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("fails closed when web research is disabled", async () => {
    const service = createWebResearchService(
      () => ({ ...config(), enabled: false }),
      () => 0,
    );
    await expect(service.search({ query: "Bun" }, "client-a")).rejects.toEqual(
      expect.objectContaining<Partial<WebResearchError>>({
        status: 503,
        code: "web_disabled",
      }),
    );
    await expect(
      service.fetch({ url: "https://example.com" }, "client-a"),
    ).rejects.toMatchObject({ status: 503, code: "web_disabled" });
  });
});
