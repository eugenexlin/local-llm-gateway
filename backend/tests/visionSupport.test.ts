import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { EventEmitter } from "events";
import express from "express";
import { Jimp } from "jimp";
import * as database from "../database";
import config from "../config";
import mediaRouter from "../routes/media";
import { extractModelMetadata } from "../utils/serverHealth";
import { createConversation, getConversation } from "../utils/conversationStore";
import { saveMediaAsset } from "../utils/mediaStore";
import {
  encodeImageForVision,
  hydrateUpstreamMessages,
} from "../utils/visionHydrator";
import { runChatTurn } from "../utils/chatTurnRunner";

async function makeTestPng(width: number, height: number): Promise<Buffer> {
  const img = new Jimp({ width, height, color: 0x3366ccff });
  return await img.getBuffer("image/png");
}

function createMockExpressResponse() {
  const emitter = new EventEmitter();
  const headers: Record<string, string> = {};
  const chunks: string[] = [];
  let jsonBody: any = null;

  const res: any = {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = String(value);
    },
    flushHeaders() {
      res.headersSent = true;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: any) {
      res.headersSent = true;
      res.writableEnded = true;
      jsonBody = body;
      return res;
    },
    write(chunk: string | Buffer) {
      res.headersSent = true;
      chunks.push(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
      return true;
    },
    end(chunk?: string | Buffer) {
      if (chunk) res.write(chunk);
      res.writableEnded = true;
      emitter.emit("close");
    },
    on: emitter.on.bind(emitter),
    off: emitter.off.bind(emitter),
    emit: emitter.emit.bind(emitter),
    getJson: () => jsonBody,
    getRawBody: () => chunks.join(""),
  };
  return res;
}

describe("Phase 2: Native Vision Input, Media Upload & Multimodal Hydration", () => {
  let tempMediaDir: string;
  const originalMediaDir = process.env.MEDIA_DIR;

  beforeAll(() => {
    tempMediaDir = fs.mkdtempSync(path.join(os.tmpdir(), "llm-gw-vision-test-"));
    process.env.MEDIA_DIR = tempMediaDir;
    database.init();
  });

  beforeEach(() => {
    database.clearDatabase();
  });

  afterAll(async () => {
    // Allow fire-and-forget thumbnailer workers to settle before removing temp dir
    await new Promise((r) => setTimeout(r, 150));
    database.close();
    if (originalMediaDir === undefined) {
      delete process.env.MEDIA_DIR;
    } else {
      process.env.MEDIA_DIR = originalMediaDir;
    }
    fs.rmSync(tempMediaDir, { recursive: true, force: true });
  });

  describe("Model vision capability detection", () => {
    it("extracts supportsVision from common upstream metadata shapes", () => {
      expect(
        extractModelMetadata({ id: "qwen-vl", supports_vision: true }, "qwen-vl")
          .supportsVision,
      ).toBe(true);
      expect(
        extractModelMetadata({ id: "gemma3", modalities: ["text", "image"] }, "gemma3")
          .supportsVision,
      ).toBe(true);
      expect(
        extractModelMetadata({ id: "llava", mmproj: "mmproj-f16.gguf" }, "llava")
          .supportsVision,
      ).toBe(true);
      expect(
        extractModelMetadata({ id: "text-only", capabilities: { vision: false } }, "text-only")
          .supportsVision,
      ).toBe(false);
      expect(
        extractModelMetadata({ id: "unknown-meta" }, "unknown-meta")
          .supportsVision,
      ).toBeUndefined();
    });
  });

  describe("POST /api/media upload route", () => {
    let appServer: http.Server;
    let appPort: number;
    let activeTestUserId = "user-a";

    beforeAll(async () => {
      const app = express();
      app.use(express.json({ limit: "20mb" }));
      app.use((req: any, _res, next) => {
        req.session = { id: "test-session" };
        req.isAuthenticated = () => true;
        req.user = { id: activeTestUserId, email: `${activeTestUserId}@test.local` };
        next();
      });
      app.use("/api/media", mediaRouter);

      await new Promise<void>((resolve) => {
        appServer = app.listen(0, "127.0.0.1", () => {
          const addr = appServer.address();
          appPort = typeof addr === "object" && addr ? addr.port : 0;
          resolve();
        });
      });
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => appServer.close(() => resolve()));
    });

    it("uploads a valid PNG data URL, extracts dimensions, and rejects invalid MIME / cross-user conv", async () => {
      activeTestUserId = "user-a";
      const convA = createConversation("user-a", { title: "User A Chat" });
      const pngBuf = await makeTestPng(64, 48);
      const dataUrl = `data:image/png;base64,${pngBuf.toString("base64")}`;

      const uploadRes = await fetch(`http://127.0.0.1:${appPort}/api/media`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "upload",
          conversationId: convA.id,
          mimeType: "image/png",
          filename: "diagram.png",
          data: dataUrl,
        }),
      });
      expect(uploadRes.status).toBe(201);
      const uploaded = (await uploadRes.json()) as any;
      expect(uploaded.assetId).toMatch(/^asset-/);
      expect(uploaded.mimeType).toBe("image/png");
      expect(uploaded.width).toBe(64);
      expect(uploaded.height).toBe(48);

      // Reject unsupported MIME type
      const badMimeRes = await fetch(`http://127.0.0.1:${appPort}/api/media`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          data: `data:text/html;base64,${Buffer.from("<script>alert(1)</script>").toString("base64")}`,
        }),
      });
      expect(badMimeRes.status).toBe(415);

      // Reject attaching to another user's conversation
      activeTestUserId = "user-b";
      const crossUserRes = await fetch(`http://127.0.0.1:${appPort}/api/media`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: convA.id,
          data: dataUrl,
        }),
      });
      expect(crossUserRes.status).toBe(404);
    });
  });

  describe("Vision hydration, downscaling & recency window", () => {
    it("downscales oversized images and enforces recency window + user isolation", async () => {
      const bigPng = await makeTestPng(640, 320);
      const a1 = saveMediaAsset({
        userId: "user-1",
        kind: "upload",
        mimeType: "image/png",
        data: bigPng,
        width: 640,
        height: 320,
        metadata: { filename: "shot1.png" },
      });
      const a2 = saveMediaAsset({
        userId: "user-1",
        kind: "upload",
        mimeType: "image/png",
        data: bigPng,
        width: 640,
        height: 320,
        metadata: { filename: "shot2.png" },
      });
      const a3 = saveMediaAsset({
        userId: "user-1",
        kind: "upload",
        mimeType: "image/png",
        data: bigPng,
        width: 640,
        height: 320,
        metadata: { filename: "shot3.png" },
      });

      const encoded = await encodeImageForVision(
        path.join(tempMediaDir, a1.filePath),
        "image/png",
        { maxEdge: 256 },
      );
      expect(encoded.resized).toBe(true);
      expect(encoded.width).toBeLessThanOrEqual(256);
      expect(encoded.height).toBeLessThanOrEqual(256);
      expect(encoded.dataUrl).toMatch(/^data:image\/(jpeg|png);base64,/);

      const context = [
        { role: "system" as const, content: "You are helpful." },
        {
          role: "user" as const,
          content: [
            { type: "text" as const, text: "Look at 1" },
            { type: "image_ref" as const, assetId: a1.id, filename: "shot1.png" },
          ],
        },
        { role: "assistant" as const, content: "Saw 1." },
        {
          role: "user" as const,
          content: [
            { type: "text" as const, text: "Look at 2" },
            { type: "image_ref" as const, assetId: a2.id, filename: "shot2.png" },
          ],
        },
        { role: "assistant" as const, content: "Saw 2." },
        {
          role: "user" as const,
          content: [
            { type: "text" as const, text: "Look at 3" },
            { type: "image_ref" as const, assetId: a3.id, filename: "shot3.png" },
          ],
        },
      ];

      // Recency window = 2: shot1 becomes placeholder, shot2 & shot3 hydrate
      const hydrated = await hydrateUpstreamMessages("user-1", context, {
        allowVision: true,
        maxVisualTurns: 2,
        maxEdge: 256,
      });
      expect(hydrated.hydratedImageCount).toBe(2);
      expect(hydrated.placeholderImageCount).toBe(1);
      expect(typeof hydrated.messages[1].content).toBe("string");
      expect(String(hydrated.messages[1].content)).toContain("[Earlier attached image: shot1.png]");
      expect(Array.isArray(hydrated.messages[3].content)).toBe(true);
      expect(Array.isArray(hydrated.messages[5].content)).toBe(true);

      // Cross-user isolation: user-2 cannot hydrate user-1's assets
      const isolated = await hydrateUpstreamMessages("user-2", context, {
        allowVision: true,
        maxVisualTurns: 3,
      });
      expect(isolated.hydratedImageCount).toBe(0);
      expect(isolated.placeholderImageCount).toBe(3);

      // Text-only fallback omits all image bytes cleanly
      const textOnly = await hydrateUpstreamMessages("user-1", context, {
        allowVision: false,
      });
      expect(textOnly.hydratedImageCount).toBe(0);
      expect(textOnly.placeholderImageCount).toBe(3);
      expect(String(textOnly.messages[5].content)).toContain("text-only model");
    });
  });

  describe("Multimodal runChatTurn end-to-end", () => {
    let mockServer: http.Server;
    let mockPort: number;
    let capturedBodies: any[] = [];
    const originalServers = [...config.servers];

    beforeAll(async () => {
      mockServer = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write(
            `data: ${JSON.stringify({ choices: [{ delta: { content: "I see a blue square." } }] })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 410, completion_tokens: 8, total_tokens: 418 } })}\n\n`,
          );
          res.write("data: [DONE]\n\n");
          res.end();
        });
      });

      await new Promise<void>((resolve) => {
        mockServer.listen(0, "127.0.0.1", () => {
          const addr = mockServer.address();
          mockPort = typeof addr === "object" && addr ? addr.port : 0;
          resolve();
        });
      });

      config.servers = [
        {
          name: "MockVision",
          baseUrl: null,
          models: [
            {
              name: "vlm-chat",
              supportsVision: true,
              url: `http://127.0.0.1:${mockPort}/v1`,
            },
            {
              name: "text-chat",
              supportsVision: false,
              url: `http://127.0.0.1:${mockPort}/v1`,
            },
          ],
        },
      ];
    });

    beforeEach(() => {
      capturedBodies = [];
      database.createUser({
        id: "user-1",
        email: "v@example.com",
        name: "Vision User",
        oauth_id: null,
        oauth_provider: "test",
      });
      database.createApiKey({
        id: "key-1",
        name: "Vision Key",
        key_hash: "hash-v1",
        user_id: "user-1",
      });
    });

    afterAll(async () => {
      config.servers = originalServers;
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    });

    it("hydrates image_url for VLM, keeps SQLite base64-free, and enforces text-only guardrail", async () => {
      const pngBuf = await makeTestPng(80, 80);
      const asset = saveMediaAsset({
        userId: "user-1",
        kind: "upload",
        mimeType: "image/png",
        data: pngBuf,
        width: 80,
        height: 80,
        metadata: { filename: "square.png" },
      });

      const conv = createConversation("user-1", { model: "vlm-chat" });

      // 1. Text-only model rejects attached image with 400 VISION_NOT_SUPPORTED
      const resBlocked = createMockExpressResponse();
      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "Vision Key",
        conversationId: conv.id,
        model: "text-chat",
        message: "What is this?",
        attachments: [
          { assetId: asset.id, url: asset.url, mimeType: asset.mimeType, name: "square.png" },
        ],
        incomingHeaders: {},
        res: resBlocked,
      });
      expect(resBlocked.statusCode).toBe(400);
      expect(resBlocked.getJson().code).toBe("VISION_NOT_SUPPORTED");

      // 2. Vision model receives hydrated OpenAI image_url part
      const resVlm = createMockExpressResponse();
      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "Vision Key",
        conversationId: conv.id,
        model: "vlm-chat",
        message: "",
        attachments: [
          { assetId: asset.id, url: asset.url, mimeType: asset.mimeType, name: "square.png" },
        ],
        incomingHeaders: {},
        res: resVlm,
      });

      expect(capturedBodies).toHaveLength(1);
      const userMsgSent = capturedBodies[0].messages[1];
      expect(Array.isArray(userMsgSent.content)).toBe(true);
      expect(userMsgSent.content[0].type).toBe("text");
      expect(userMsgSent.content[1].type).toBe("image_url");
      expect(userMsgSent.content[1].image_url.url).toMatch(/^data:image\/png;base64,/);

      // Verify SQLite context_json stores ONLY image_ref, never base64
      const detail = getConversation("user-1", conv.id)!;
      const rawContextStr = JSON.stringify(detail.context);
      expect(rawContextStr).toContain('"type":"image_ref"');
      expect(rawContextStr).not.toContain("data:image/");

      // 3. Follow-up turn on text-only model replaces prior image_ref with placeholder cleanly
      const resFollowup = createMockExpressResponse();
      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "Vision Key",
        conversationId: conv.id,
        model: "text-chat",
        message: "Summarize what you just said.",
        incomingHeaders: {},
        res: resFollowup,
      });

      expect(capturedBodies).toHaveLength(2);
      expect(typeof capturedBodies[1].messages[1].content).toBe("string");
      expect(capturedBodies[1].messages[1].content).toContain("text-only model");
    });
  });
});
