import {
  assertWebUrlAllowed,
  isBlockedIp,
  parseWebUrl,
} from "../utils/webResearch/security";
import {
  extractWebContent,
  htmlToReadableText,
  isSupportedContentType,
} from "../utils/webResearch/extract";
import { parseDdgHtml } from "../utils/webResearch/providers";
import { TtlLruCache, TokenBucketRateLimiter } from "../utils/webResearch/cache";
import {
  parseFetchRequest,
  parseSearchRequest,
} from "../utils/webResearch/service";

describe("web research security", () => {
  it.each([
    "127.0.0.1",
    "10.0.0.1",
    "100.64.0.1",
    "169.254.169.254",
    "192.168.1.1",
    "240.0.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "64:ff9b::127.0.0.1",
    "64:ff9b:1::1",
    "fc00::1",
    "fe80::1",
    "ff02::1",
  ])("blocks %s", (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });

  it.each(["8.8.8.8", "2001:4860:4860::8888", "::ffff:8.8.8.8", "64:ff9b::8.8.8.8"])(
    "allows public %s",
    (ip) => expect(isBlockedIp(ip)).toBe(false),
  );

  it("rejects userinfo and non-HTTP schemes", () => {
    expect(() => parseWebUrl("https://user:pass@example.com")).toThrow(
      expect.objectContaining({ status: 400, code: "invalid_request" }),
    );
    expect(() => parseWebUrl("file:///etc/passwd")).toThrow(
      expect.objectContaining({ status: 400, code: "invalid_request" }),
    );
  });

  it("rejects localhost before making a DNS request", async () => {
    await expect(
      assertWebUrlAllowed(new URL("http://localhost/docs"), {
        allowDomains: [],
        denyDomains: [],
      }),
    ).rejects.toMatchObject({ status: 403, code: "ssrf_blocked" });
  });

  it("enforces allow and deny domain policies", async () => {
    const url = new URL("https://8.8.8.8/docs");
    await expect(
      assertWebUrlAllowed(url, {
        allowDomains: ["example.com"],
        denyDomains: [],
      }),
    ).rejects.toMatchObject({ status: 403, code: "domain_blocked" });
    await expect(
      assertWebUrlAllowed(url, {
        allowDomains: [],
        denyDomains: ["8.8.8.8"],
      }),
    ).rejects.toMatchObject({ status: 403, code: "domain_blocked" });
  });
});

describe("web content extraction", () => {
  it("extracts title, main content, headings, links, entities, and code", () => {
    const html = `<html><head><title>Example &amp; Docs</title><style>bad</style></head>
      <body><nav>navigation</nav><main><header>header</header>
      <h1>Overview</h1><p>Tom &amp; Jerry&nbsp;docs ${"Long documentation text ".repeat(10)}</p>
      <pre><code>const a = 1;\nconst b = 2;</code></pre>
      <a href="/next">Next page</a><a href="javascript:alert(1)">bad link</a>
      </main><footer>footer</footer></body></html>`;
    const result = htmlToReadableText(html, "https://example.com/docs/start", true);
    expect(result.title).toBe("Example & Docs");
    expect(result.content).toContain("# Overview");
    expect(result.content).toContain("Tom & Jerry docs");
    expect(result.content).toContain("```\nconst a = 1;\nconst b = 2;\n```");
    expect(result.content).toContain("[Next page](https://example.com/next)");
    expect(result.content).toContain("bad link");
    expect(result.content).not.toContain("navigation");
    expect(result.content).not.toContain("header");
    expect(result.content).not.toContain("footer");
    expect(result.content).not.toContain("javascript:");
  });

  it("removes navigation chrome even without a main container", () => {
    const result = htmlToReadableText(
      "<html><body><nav>Navigation</nav><h1>Docs</h1><p>Content</p></body></html>",
      "https://example.com",
      true,
    );
    expect(result.content).not.toContain("Navigation");
    expect(result.content).toContain("# Docs");
  });

  it("returns plain content directly and truncates at a newline when possible", () => {
    const result = extractWebContent(
      "first line\nsecond line\nthird line",
      "text/plain",
      "https://example.com",
      20,
      "text",
    );
    expect(result.truncated).toBe(true);
    expect(result.content.length).toBeLessThanOrEqual(20);
    expect(isSupportedContentType("application/problem+json")).toBe(true);
    expect(isSupportedContentType("image/png")).toBe(false);
  });

  it("adds a client-side rendering note for large empty HTML pages", () => {
    const result = htmlToReadableText(
      `<html><body><script>bad</script>${"<div></div>".repeat(600)}</body></html>`,
      "https://example.com",
      true,
    );
    expect(result.content).toContain("client-side JavaScript rendering");
  });
});

describe("search parsing and request validation", () => {
  it("parses DuckDuckGo HTML results and decodes redirect URLs", () => {
    const html = `<div class="result results_links">
      <h2><a class="result__a" href="https://bun.sh/docs/api/sqlite">Bun &amp; SQLite</a></h2>
      <a class="result__snippet">Fast &amp; native SQLite</a></div>
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs">Example</a>`;
    const results = parseDdgHtml(html);
    expect(results[0]).toEqual({
      title: "Bun & SQLite",
      url: "https://bun.sh/docs/api/sqlite",
      snippet: "Fast & native SQLite",
    });
    expect(results[1]?.url).toBe("https://example.com/docs");
  });

  it("normalizes and clamps search options", () => {
    expect(
      parseSearchRequest({
        query: "  Bun   docs ",
        max_results: 99,
        domains: ["Bun.sh", "sqlite.org"],
      }),
    ).toMatchObject({
      query: "Bun docs",
      maxResults: 10,
      domains: ["bun.sh", "sqlite.org"],
    });
    expect(() => parseSearchRequest({ query: "" })).toThrow(
      expect.objectContaining({ status: 400 }),
    );
  });

  it("validates fetch options", () => {
    expect(parseFetchRequest({ url: "https://example.com", max_chars: 1 })).toMatchObject({
      maxChars: 1000,
      format: "markdown",
    });
    expect(() => parseFetchRequest({ url: "https://example.com", format: "html" })).toThrow(
      expect.objectContaining({ status: 400 }),
    );
  });
});

describe("web cache and rate limiter", () => {
  it("expires entries and evicts the least recently used entry", () => {
    let now = 0;
    const cache = new TtlLruCache<string>(100, 2, () => now);
    cache.set("a", "a");
    cache.set("b", "b");
    expect(cache.get("a")).toBe("a");
    cache.set("c", "c");
    expect(cache.get("b")).toBeUndefined();
    now = 101;
    expect(cache.get("a")).toBeUndefined();
  });

  it("refills token buckets and reports a retry delay", () => {
    let now = 0;
    const limiter = new TokenBucketRateLimiter(1, 2, () => now);
    expect(limiter.consume("client").allowed).toBe(true);
    expect(limiter.consume("client").allowed).toBe(true);
    expect(limiter.consume("client")).toMatchObject({ allowed: false, retryAfterMs: 1000 });
    now = 1000;
    expect(limiter.consume("client").allowed).toBe(true);
  });
});
