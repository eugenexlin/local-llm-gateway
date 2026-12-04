import http from "http";
import express from "express";
import database from "../database";
import {
  activeRequests,
  applyUpstreamResponseHeaders,
  buildUpstreamHeaders,
  prepareUpstreamBody,
  proxyRequestToLlama,
} from "./proxy-util";

jest.mock("../database", () => ({
  __esModule: true,
  default: {
    getDb: jest.fn(() => null),
    logUsage: jest.fn(),
    incrementApiKeyStats: jest.fn(),
  },
}));

const mockedDatabase = database as jest.Mocked<typeof database>;

describe("proxy-util", () => {
  const originalSuppressConsole = process.env.SUPPRESS_CONSOLE;

  beforeAll(() => {
    process.env.SUPPRESS_CONSOLE = "true";
  });

  afterAll(() => {
    http.globalAgent.destroy();
    if (originalSuppressConsole === undefined) {
      delete process.env.SUPPRESS_CONSOLE;
    } else {
      process.env.SUPPRESS_CONSOLE = originalSuppressConsole;
    }
  });

  beforeEach(() => {
    jest.clearAllMocks();
    activeRequests.clear();
  });

  describe("buildUpstreamHeaders", () => {
    it("strips RFC 9110 hop-by-hop headers, dynamic Connection tokens, secrets, and accept-encoding", () => {
      const headers = buildUpstreamHeaders(
        {
          host: "gateway.example.com",
          connection: "keep-alive, x-custom-hop",
          "keep-alive": "timeout=5",
          "proxy-authenticate": "Basic",
          "proxy-authorization": "Basic abc",
          te: "trailers",
          trailers: "Expires",
          "transfer-encoding": "chunked",
          upgrade: "websocket",
          "content-length": "999",
          authorization: "Bearer sk-gateway-secret",
          cookie: "connect.sid=secret-session",
          "x-api-key": "sk-alt-gateway-secret",
          "accept-encoding": "gzip, deflate, br",
          "x-custom-hop": "should-be-stripped",
          "content-type": "application/json; charset=utf-8",
          accept: "text/event-stream",
          "x-request-id": "req-123",
          "idempotency-key": "idem-456",
          "user-agent": "OpenCode/1.2.3",
        },
        { apiKeyId: "key-1", payloadByteLength: 42 },
      );

      // Stripped headers
      expect(headers["host"]).toBeUndefined();
      expect(headers["connection"]).toBeUndefined();
      expect(headers["keep-alive"]).toBeUndefined();
      expect(headers["proxy-authenticate"]).toBeUndefined();
      expect(headers["proxy-authorization"]).toBeUndefined();
      expect(headers["te"]).toBeUndefined();
      expect(headers["trailers"]).toBeUndefined();
      expect(headers["transfer-encoding"]).toBeUndefined();
      expect(headers["upgrade"]).toBeUndefined();
      expect(headers["authorization"]).toBeUndefined();
      expect(headers["cookie"]).toBeUndefined();
      expect(headers["x-api-key"]).toBeUndefined();
      expect(headers["accept-encoding"]).toBeUndefined();
      expect(headers["x-custom-hop"]).toBeUndefined();

      // Forwarded & recalculated headers
      expect(headers["content-type"]).toBe("application/json; charset=utf-8");
      expect(headers["content-length"]).toBe("42");
      expect(headers["accept"]).toBe("text/event-stream");
      expect(headers["x-request-id"]).toBe("req-123");
      expect(headers["idempotency-key"]).toBe("idem-456");
      expect(headers["user-agent"]).toBe("OpenCode/1.2.3");
    });

    it("namespaces X-Session-ID with apiKeyId when present and does not invent one when absent", () => {
      const incoming = { "x-session-id": "default" };
      const withSession = buildUpstreamHeaders(incoming, { apiKeyId: "key-abc" });
      expect(withSession["x-session-id"]).toBe("key-abc:default");
      // Does not mutate incoming headers
      expect(incoming["x-session-id"]).toBe("default");

      const withoutSession = buildUpstreamHeaders({}, { apiKeyId: "key-abc" });
      expect(withoutSession["x-session-id"]).toBeUndefined();

      const withoutKey = buildUpstreamHeaders({ "x-session-id": "default" });
      expect(withoutKey["x-session-id"]).toBe("default");
    });

    it("defaults content-type (when body present) and user-agent when absent", () => {
      const withBody = buildUpstreamHeaders({}, { payloadByteLength: 10 });
      expect(withBody["content-type"]).toBe("application/json");
      expect(withBody["content-length"]).toBe("10");
      expect(withBody["user-agent"]).toBe("LLM-Gateway/1.0");

      const withoutBody = buildUpstreamHeaders({});
      expect(withoutBody["content-type"]).toBeUndefined();
      expect(withoutBody["content-length"]).toBeUndefined();
      expect(withoutBody["user-agent"]).toBe("LLM-Gateway/1.0");
    });
  });

  describe("prepareUpstreamBody", () => {
    it("enables stream_options.include_usage and namespaces body.session_id without mutating input", () => {
      const original = {
        model: "qwen",
        stream: true,
        session_id: "default",
        stream_options: { continuous_usage_stats: true },
      };

      const prepared = prepareUpstreamBody(original, "key-xyz");

      expect(prepared).toEqual({
        model: "qwen",
        stream: true,
        session_id: "key-xyz:default",
        stream_options: {
          continuous_usage_stats: true,
          include_usage: true,
        },
      });
      expect(original.session_id).toBe("default");
      expect((original.stream_options as any).include_usage).toBeUndefined();
    });

    it("leaves body.session_id untouched when absent or when apiKeyId is undefined", () => {
      expect(prepareUpstreamBody({ model: "qwen" }, "key-xyz")).toEqual({
        model: "qwen",
      });
      expect(
        prepareUpstreamBody({ model: "qwen", session_id: "default" }, undefined),
      ).toEqual({
        model: "qwen",
        session_id: "default",
      });
    });
  });

  describe("applyUpstreamResponseHeaders", () => {
    function createMockRes() {
      const headers: Record<string, string | number | readonly string[]> = {};
      const flushHeaders = jest.fn();
      return {
        statusCode: 200,
        headers,
        flushHeaders,
        setHeader(name: string, value: string | number | readonly string[]) {
          headers[name.toLowerCase()] = value;
        },
      };
    }

    it("copies upstream error status and non-hop-by-hop headers", () => {
      const res = createMockRes();
      applyUpstreamResponseHeaders(
        {
          statusCode: 429,
          headers: {
            "content-type": "application/json",
            "retry-after": "15",
            "transfer-encoding": "chunked",
            connection: "keep-alive",
          },
        },
        res as any,
        true,
      );

      expect(res.statusCode).toBe(429);
      expect(res.headers["content-type"]).toBe("application/json");
      expect(res.headers["retry-after"]).toBe("15");
      expect(res.headers["transfer-encoding"]).toBeUndefined();
      expect(res.headers["connection"]).toBeUndefined();
      expect(res.headers["x-accel-buffering"]).toBeUndefined();
      expect(res.flushHeaders).not.toHaveBeenCalled();
    });

    it("preserves SSE headers, adds Cache-Control & X-Accel-Buffering, and flushes headers", () => {
      const res = createMockRes();
      applyUpstreamResponseHeaders(
        {
          statusCode: 200,
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "transfer-encoding": "chunked",
          },
        },
        res as any,
        true,
      );

      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toBe("text/event-stream; charset=utf-8");
      expect(res.headers["cache-control"]).toBe("no-cache");
      expect(res.headers["x-accel-buffering"]).toBe("no");
      expect(res.flushHeaders).toHaveBeenCalledTimes(1);
    });
  });

  describe("proxyRequestToLlama end-to-end HTTP behavior (mocked DB)", () => {
    let upstreamServer: http.Server;
    let gatewayServer: http.Server;
    let upstreamPort: number;
    let gatewayPort: number;
    let upstreamHandler: (req: http.IncomingMessage, res: http.ServerResponse) => void;

    beforeEach(async () => {
      upstreamHandler = (_req, res) => {
        res.statusCode = 200;
        res.end("{}");
      };

      upstreamServer = http.createServer((req, res) => upstreamHandler(req, res));
      await new Promise<void>((resolve) => upstreamServer.listen(0, "127.0.0.1", resolve));
      upstreamPort = (upstreamServer.address() as any).port;

      const app = express();
      app.use(express.json());
      app.all("/*", (req, res) => {
        const apiKeyId = (req.headers["x-test-key-id"] as string) || "key-test";
        proxyRequestToLlama(
          `http://127.0.0.1:${upstreamPort}${req.originalUrl}`,
          req.body,
          apiKeyId,
          req.method,
          res,
          req.headers,
          "test-model",
        );
      });

      gatewayServer = http.createServer(app);
      await new Promise<void>((resolve) => gatewayServer.listen(0, "127.0.0.1", resolve));
      gatewayPort = (gatewayServer.address() as any).port;
    });

    afterEach(async () => {
      gatewayServer.closeAllConnections?.();
      upstreamServer.closeAllConnections?.();
      await new Promise<void>((resolve) => gatewayServer.close(() => resolve()));
      await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
    });

    it("forwards safe headers, strips secrets, namespaces session ID, and preserves SSE headers", async () => {
      let receivedHeaders: http.IncomingHttpHeaders = {};
      let receivedBody = "";

      upstreamHandler = (req, res) => {
        receivedHeaders = req.headers;
        req.on("data", (chunk) => {
          receivedBody += chunk.toString("utf8");
        });
        req.on("end", () => {
          res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "X-Upstream-Trace": "trace-99",
          });
          res.write(
            'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
          );
          res.write(
            'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":5,"total_tokens":17}}\n\n',
          );
          res.write("data: [DONE]\n\n");
          res.end();
        });
      };

      const response = await new Promise<{
        statusCode: number | undefined;
        headers: http.IncomingHttpHeaders;
        body: string;
      }>((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: gatewayPort,
            path: "/v1/chat/completions",
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer super-secret-key",
              Cookie: "session=secret",
              "X-API-Key": "another-secret",
              "Accept-Encoding": "gzip, br",
              "X-Session-ID": "default",
              "X-Request-ID": "req-abc",
              "User-Agent": "OpenCode/Test",
              "X-Test-Key-Id": "key-42",
            },
          },
          (res) => {
            let body = "";
            res.on("data", (c) => (body += c.toString("utf8")));
            res.on("end", () =>
              resolve({ statusCode: res.statusCode, headers: res.headers, body }),
            );
          },
        );
        req.on("error", reject);
        req.end(
          JSON.stringify({
            model: "test-model",
            stream: true,
            session_id: "default",
            messages: [{ role: "user", content: "hi" }],
          }),
        );
      });

      // Upstream received filtered headers & namespaced session
      expect(receivedHeaders["authorization"]).toBeUndefined();
      expect(receivedHeaders["cookie"]).toBeUndefined();
      expect(receivedHeaders["x-api-key"]).toBeUndefined();
      expect(receivedHeaders["accept-encoding"]).toBeUndefined();
      expect(receivedHeaders["x-session-id"]).toBe("key-42:default");
      expect(receivedHeaders["x-request-id"]).toBe("req-abc");
      expect(receivedHeaders["user-agent"]).toBe("OpenCode/Test");

      const parsedBody = JSON.parse(receivedBody);
      expect(parsedBody.session_id).toBe("key-42:default");
      expect(parsedBody.stream_options).toEqual({ include_usage: true });

      // Client received SSE status & headers
      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]).toContain("text/event-stream");
      expect(response.headers["cache-control"]).toBe("no-cache");
      expect(response.headers["x-accel-buffering"]).toBe("no");
      expect(response.headers["x-upstream-trace"]).toBe("trace-99");
      expect(response.body).toContain("data: [DONE]");

      // Active requests map cleaned up
      expect(activeRequests.size).toBe(0);

      // Flush setImmediate usage log
      await new Promise((resolve) => setImmediate(resolve));
      expect(mockedDatabase.logUsage).toHaveBeenCalledWith(
        expect.objectContaining({
          api_key_id: "key-42",
          prompt_tokens: 12,
          completion_tokens: 5,
          total_tokens: 17,
          model: "test-model",
        }),
      );
    });

    it("preserves upstream error status codes and body", async () => {
      upstreamHandler = (_req, res) => {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "context length exceeded" } }));
      };

      const response = await new Promise<{
        statusCode: number | undefined;
        headers: http.IncomingHttpHeaders;
        body: string;
      }>((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: gatewayPort,
            path: "/v1/chat/completions",
            method: "POST",
            headers: { "Content-Type": "application/json" },
          },
          (res) => {
            let body = "";
            res.on("data", (c) => (body += c.toString("utf8")));
            res.on("end", () =>
              resolve({ statusCode: res.statusCode, headers: res.headers, body }),
            );
          },
        );
        req.on("error", reject);
        req.end(JSON.stringify({ model: "test-model", stream: true }));
      });

      expect(response.statusCode).toBe(400);
      expect(response.headers["content-type"]).toContain("application/json");
      expect(JSON.parse(response.body)).toEqual({
        error: { message: "context length exceeded" },
      });
    });

    it("aborts the upstream request immediately when the client disconnects mid-stream and logs usage", async () => {
      let resolveUpstreamClosed!: () => void;
      const upstreamClosedPromise = new Promise<void>((resolve) => {
        resolveUpstreamClosed = resolve;
      });

      let activeCountDuringStream = 0;

      upstreamHandler = (req, res) => {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write('data: {"choices":[{"delta":{"content":"chunk1"}}]}\n\n');

        req.on("close", () => {
          resolveUpstreamClosed();
        });
        res.on("close", () => {
          resolveUpstreamClosed();
        });
      };

      await new Promise<void>((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: gatewayPort,
            path: "/v1/chat/completions",
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-Test-Key-Id": "key-abort",
            },
          },
          (res) => {
            res.once("data", () => {
              activeCountDuringStream = activeRequests.size;
              // Simulate user hitting cancel mid-stream
              req.destroy();
              resolve();
            });
          },
        );
        req.on("error", () => {
          // Expected when client destroys the request
        });
        req.end(JSON.stringify({ model: "test-model", stream: true }));
      });

      // Wait for upstream server to observe the disconnect
      let timeoutHandle: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          upstreamClosedPromise,
          new Promise((_resolve, reject) => {
            timeoutHandle = setTimeout(
              () => reject(new Error("Upstream was not aborted on client disconnect")),
              2000,
            );
          }),
        ]);
      } finally {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
        }
      }

      // Give event loop a tick to finish cleanup & setImmediate logging
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(activeCountDuringStream).toBe(1);
      expect(activeRequests.size).toBe(0);
      expect(mockedDatabase.logUsage).toHaveBeenCalledTimes(1);
      expect(mockedDatabase.logUsage).toHaveBeenCalledWith(
        expect.objectContaining({
          api_key_id: "key-abort",
          prompt_tokens: 0,
          completion_tokens: 0,
          total_tokens: 0,
          model: "test-model",
        }),
      );
    });
  });
});
