import http from "http";
import express from "express";
import database from "../database";
import {
  clearRequestRegistry,
  mintGatewayRequestId,
  resolveRequestForUser,
} from "../utils/requestRegistry";
import { extractModelMetadata } from "../utils/serverHealth";
import {
  activeRequests,
  extractMultipartField,
  proxyRequestToLlama,
} from "../utils/proxy-util";

jest.mock("../database", () => ({
  __esModule: true,
  default: {
    getDb: jest.fn(() => null),
    logUsage: jest.fn(),
    incrementApiKeyStats: jest.fn(),
  },
}));

const mockedDatabase = database as jest.Mocked<typeof database>;

describe("Model Modality Metadata & Multimodal Image Proxy", () => {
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
    clearRequestRegistry();
  });

  describe("extractModelMetadata", () => {
    it("extracts image modality and LoRA list from flex-rocm-inference /v1/models", () => {
      const meta = extractModelMetadata(
        {
          id: "flux2-dev",
          owned_by: "flex-rocm-inference",
          type: "image",
          context_window: 0,
          loras: ["cinematic-v2", "anime-lineart"],
        },
        "flux2-dev",
      );

      expect(meta).toEqual({
        id: "flux2-dev",
        configuredName: "flux2-dev",
        contextLength: 0,
        type: "image",
        loras: ["cinematic-v2", "anime-lineart"],
        provider: undefined,
        ownedBy: "flex-rocm-inference",
        created: undefined,
      });
    });

    it("extracts chat modality and context_window cleanly", () => {
      const meta = extractModelMetadata(
        {
          id: "Qwen3.8-Flash-Next",
          owned_by: "flex-rocm-inference",
          type: "chat",
          context_window: 262144,
        },
        "Qwen3.8-Flash-Next",
      );

      expect(meta.type).toBe("chat");
      expect(meta.loras).toBeUndefined();
      expect(meta.contextLength).toBe(262144);
    });
  });

  describe("extractMultipartField", () => {
    it("extracts the model field from a binary multipart/form-data payload without corruption", () => {
      const boundary = "----TestBoundary98765";
      const pngMagic = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff,
      ]);
      const body = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="image"; filename="input.png"\r\n` +
            `Content-Type: image/png\r\n\r\n`,
          "latin1",
        ),
        pngMagic,
        Buffer.from(
          `\r\n--${boundary}\r\n` +
            `Content-Disposition: form-data; name="model"\r\n\r\n` +
            `flux2-dev\r\n` +
            `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="prompt"\r\n\r\n` +
            `make the sky sunset orange\r\n` +
            `--${boundary}--\r\n`,
          "latin1",
        ),
      ]);

      const ct = `multipart/form-data; boundary="${boundary}"`;
      expect(extractMultipartField(body, ct, "model")).toBe("flux2-dev");
      expect(extractMultipartField(body, ct, "prompt")).toBe(
        "make the sky sunset orange",
      );
      expect(extractMultipartField(body, ct, "nonexistent")).toBeNull();
    });
  });

  describe("multipart image proxy + gateway request tracking", () => {
    let upstreamServer: http.Server;
    let gatewayServer: http.Server;
    let upstreamPort: number;
    let gatewayPort: number;
    let receivedBodyBuf: Buffer;
    let receivedHeaders: http.IncomingHttpHeaders;

    beforeEach(async () => {
      receivedBodyBuf = Buffer.alloc(0);
      receivedHeaders = {};

      upstreamServer = http.createServer((req, res) => {
        receivedHeaders = req.headers;
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          receivedBodyBuf = Buffer.concat(chunks);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              created: 1730000000,
              model: "flux2-dev",
              width: 1024,
              height: 1024,
              data: [{ b64_json: "iVBORw0KGgo=" }],
            }),
          );
        });
      });

      await new Promise<void>((resolve) =>
        upstreamServer.listen(0, "127.0.0.1", resolve),
      );
      upstreamPort = (upstreamServer.address() as any).port;

      const app = express();
      app.use(
        "/v1/images",
        express.raw({ type: "multipart/form-data", limit: "50mb" }),
      );
      app.post("/v1/images/edits", (req, res) => {
        const gwId = mintGatewayRequestId();
        proxyRequestToLlama(
          `http://127.0.0.1:${upstreamPort}/v1/images/edits`,
          req.body,
          "key-img-1",
          req.method,
          res,
          req.headers,
          "flux2-dev",
          {
            gatewayRequestId: gwId,
            kind: "image",
            userId: "user-img",
            apiKeyName: "StudioKey",
            source: "api",
            serverName: "gin",
          },
        );
      });

      gatewayServer = http.createServer(app);
      await new Promise<void>((resolve) =>
        gatewayServer.listen(0, "127.0.0.1", resolve),
      );
      gatewayPort = (gatewayServer.address() as any).port;
    });

    afterEach(async () => {
      gatewayServer.closeAllConnections?.();
      upstreamServer.closeAllConnections?.();
      await new Promise<void>((resolve) => gatewayServer.close(() => resolve()));
      await new Promise<void>((resolve) =>
        upstreamServer.close(() => resolve()),
      );
    });

    it("forwards raw multipart Buffer intact, overrides X-Request-ID, returns X-Gateway-Request-ID, and logs image usage", async () => {
      const boundary = "----MultipartImg123";
      const binaryBytes = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x00, 0xfe, 0xed,
      ]);
      const multipartPayload = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n`,
          "latin1",
        ),
        binaryBytes,
        Buffer.from(
          `\r\n--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nflux2-dev\r\n--${boundary}--\r\n`,
          "latin1",
        ),
      ]);

      const response = await new Promise<{
        statusCode: number | undefined;
        headers: http.IncomingHttpHeaders;
        body: string;
      }>((resolve, reject) => {
        const req = http.request(
          {
            hostname: "127.0.0.1",
            port: gatewayPort,
            path: "/v1/images/edits",
            method: "POST",
            headers: {
              "Content-Type": `multipart/form-data; boundary=${boundary}`,
              "Content-Length": multipartPayload.length,
              "X-Request-ID": "client-req-99",
            },
          },
          (res) => {
            let body = "";
            res.on("data", (c) => (body += c.toString("utf8")));
            res.on("end", () =>
              resolve({
                statusCode: res.statusCode,
                headers: res.headers,
                body,
              }),
            );
          },
        );
        req.on("error", reject);
        req.end(multipartPayload);
      });

      expect(response.statusCode).toBe(200);
      expect(receivedBodyBuf.equals(multipartPayload)).toBe(true);
      expect(receivedHeaders["content-type"]).toBe(
        `multipart/form-data; boundary=${boundary}`,
      );

      const gwHeader = response.headers["x-gateway-request-id"] as string;
      expect(gwHeader).toBeDefined();
      expect(gwHeader.startsWith("gw-")).toBe(true);
      expect(receivedHeaders["x-request-id"]).toBe(gwHeader);

      const owner = resolveRequestForUser("user-img", "client-req-99");
      expect(owner?.requestId).toBe(gwHeader);
      expect(owner?.apiKeyName).toBe("StudioKey");
      expect(owner?.kind).toBe("image");
      expect(owner?.finishedAt).not.toBeNull();

      await new Promise((resolve) => setImmediate(resolve));
      expect(mockedDatabase.logUsage).toHaveBeenCalledWith(
        expect.objectContaining({
          api_key_id: "key-img-1",
          model: "flux2-dev",
          total_tokens: 0,
        }),
      );
      expect(mockedDatabase.incrementApiKeyStats).toHaveBeenCalledWith(
        "key-img-1",
      );
    });
  });
});
