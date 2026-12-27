import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { EventEmitter } from "events";
import express from "express";
import { Jimp } from "jimp";
import * as database from "../database";
import config from "../config";
import conversationsRouter from "../routes/conversations";
import {
  createConversation,
  forkConversation,
  getConversation,
} from "../utils/conversationStore";
import { appendCompletedTurn, prepareTurnContext } from "../utils/conversationTurns";
import {
  compactConversationContext,
  computeContextBudget,
  DEFAULT_UNKNOWN_CONTEXT_LENGTH,
  resetConversationContext,
} from "../utils/contextCompactor";
import { saveMediaAsset } from "../utils/mediaStore";
import { runChatTurn } from "../utils/chatTurnRunner";
import { editImageTool, listCapabilitiesTool } from "../utils/tools/localActionTools";

async function makeSmallPngBase64(): Promise<string> {
  const img = new Jimp({ width: 32, height: 32, color: 0x22aa66ff });
  const buf = await img.getBuffer("image/png");
  return buf.toString("base64");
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

function parseTypedSse(raw: string): Array<{ event: string; data: any }> {
  const events: Array<{ event: string; data: any }> = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    if (!block.trim()) continue;
    let event = "message";
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length > 0) {
      events.push({ event, data: JSON.parse(dataLines.join("\n")) });
    }
  }
  return events;
}

describe("Phase 6: Token Budgeting, Context Compaction & Local Action Tools", () => {
  let tempMediaDir: string;
  const originalMediaDir = process.env.MEDIA_DIR;

  beforeAll(() => {
    tempMediaDir = fs.mkdtempSync(path.join(os.tmpdir(), "llm-gw-p6-test-"));
    process.env.MEDIA_DIR = tempMediaDir;
    database.init();
  });

  beforeEach(() => {
    database.clearDatabase();
  });

  afterAll(async () => {
    await new Promise((r) => setTimeout(r, 100));
    database.close();
    if (originalMediaDir === undefined) {
      delete process.env.MEDIA_DIR;
    } else {
      process.env.MEDIA_DIR = originalMediaDir;
    }
    fs.rmSync(tempMediaDir, { recursive: true, force: true });
  });

  describe("Real token budgeting & two-track compaction / reset", () => {
    it("computes conservative fallback for unknown context and triggers auto-compact on small windows", () => {
      const sixMsgs = [
        { role: "system" as const, content: "System" },
        { role: "user" as const, content: "Turn 1" },
        { role: "assistant" as const, content: "Reply 1" },
        { role: "user" as const, content: "Turn 2" },
        { role: "assistant" as const, content: "Reply 2" },
        { role: "user" as const, content: "Turn 3" },
        { role: "assistant" as const, content: "Reply 3" },
      ];

      const unknownBudget = computeContextBudget({
        contextLength: null,
        context: sixMsgs,
      });
      expect(unknownBudget.contextLength).toBe(DEFAULT_UNKNOWN_CONTEXT_LENGTH);
      expect(unknownBudget.shouldAutoCompact).toBe(false);

      const tightBudget = computeContextBudget({
        contextLength: 4096,
        lastPromptTokens: 2500,
        lastCompletionTokens: 400,
        context: sixMsgs,
      });
      expect(tightBudget.shouldAutoCompact).toBe(true);
    });

    it("compacts middle turns while preserving Turn 1, recent turns, system prefix, and full UI feed", () => {
      const conv = createConversation("user-a", { title: "Long Architecture Chat" });

      for (let t = 1; t <= 5; t++) {
        const prep = prepareTurnContext("user-a", conv.id, {
          userContent: `Turn ${t} question about subsystem ${t}`,
        })!;
        appendCompletedTurn("user-a", conv.id, {
          userContent: `Turn ${t} question about subsystem ${t}`,
          userTimestamp: t * 100,
          assistantContent: `Turn ${t} detailed answer for subsystem ${t}.`,
          assistantTimestamp: t * 100 + 50,
          promptTokens: t * 400,
          completionTokens: 100,
          pinnedContext: prep.pinnedContext,
        });
      }

      const before = getConversation("user-a", conv.id)!;
      expect(before.messages).toHaveLength(10);
      expect(before.context).toHaveLength(11); // system + 5 pairs
      const pinnedSystem = before.context[0];

      const res = compactConversationContext("user-a", conv.id, {
        keepRecentTurns: 2,
        reason: "manual",
      })!;
      expect(res.compacted).toBe(true);
      expect(res.droppedMessagesCount).toBe(4); // turns 2 & 3 condensed
      expect(res.conversation.compactionCount).toBe(1);
      expect(res.conversation.cachePurgePending).toBe(true);

      const after = getConversation("user-a", conv.id)!;
      // Full UI feed is preserved + 1 visible system compaction marker!
      expect(after.messages).toHaveLength(11);
      expect(after.messages[10].role).toBe("system");
      expect(after.messages[10].content).toContain("Compacted context");

      // LLM context retains system[0], Turn 1, summary pair, and Turns 4 & 5
      expect(after.context[0]).toEqual(pinnedSystem);
      expect(after.context).toHaveLength(1 + 2 + 2 + 4);
      expect(String(after.context[3].content)).toContain("Compacted conversation summary");
      expect(String(after.context[3].content)).toContain("subsystem 2");
      expect(String(after.context[3].content)).toContain("subsystem 3");

      // Fork after compaction stays clean
      const forked = forkConversation("user-a", conv.id, 9)!;
      expect(forked.context[0]).toEqual(pinnedSystem);

      // Reset context clears context_json while keeping full UI feed intact
      const resetRes = resetConversationContext("user-a", conv.id)!;
      expect(resetRes.reset).toBe(true);
      expect(resetRes.conversation.cachePurgePending).toBe(true);
      const afterReset = getConversation("user-a", conv.id)!;
      expect(afterReset.context).toEqual([]);
      expect(afterReset.messages).toHaveLength(12);
      expect(afterReset.messages[11].content).toContain("Context reset");
    });
  });

  describe("REST /compact & /reset-context routes", () => {
    let appServer: http.Server;
    let appPort: number;
    let activeUserId = "user-a";

    beforeAll(async () => {
      const app = express();
      app.use(express.json());
      app.use((req: any, _res, next) => {
        req.session = { id: "s-p6" };
        req.user = { id: activeUserId, email: `${activeUserId}@test.local` };
        next();
      });
      app.use("/api/conversations", conversationsRouter);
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

    it("compacts and resets user-owned conversations while blocking other users with 404", async () => {
      activeUserId = "user-a";
      const conv = createConversation("user-a", { title: "Endpoint Test" });
      for (let t = 1; t <= 4; t++) {
        const prep = prepareTurnContext("user-a", conv.id, { userContent: `Msg ${t}` })!;
        appendCompletedTurn("user-a", conv.id, {
          userContent: `Msg ${t}`,
          userTimestamp: t * 10,
          assistantContent: `Ans ${t}`,
          assistantTimestamp: t * 10 + 5,
          pinnedContext: prep.pinnedContext,
        });
      }

      // User B gets 404
      activeUserId = "user-b";
      const badCompact = await fetch(
        `http://127.0.0.1:${appPort}/api/conversations/${conv.id}/compact`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
      );
      expect(badCompact.status).toBe(404);

      // User A compacts and resets cleanly
      activeUserId = "user-a";
      const okCompact = await fetch(
        `http://127.0.0.1:${appPort}/api/conversations/${conv.id}/compact`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ keepRecentTurns: 1 }) },
      );
      expect(okCompact.status).toBe(200);
      expect(((await okCompact.json()) as any).compacted).toBe(true);

      const okReset = await fetch(
        `http://127.0.0.1:${appPort}/api/conversations/${conv.id}/reset-context`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
      );
      expect(okReset.status).toBe(200);
      expect(((await okReset.json()) as any).reset).toBe(true);
    });
  });

  describe("End-to-end cache purge header & image action tools (generate_image / edit_image)", () => {
    let mockServer: http.Server;
    let mockPort: number;
    let chatReqs: Array<{ headers: http.IncomingHttpHeaders; body: any }> = [];
    let imageReqs: Array<{ path: string; body: any }> = [];
    let chatScenario: "plain" | "gen_then_edit" = "plain";
    let testPngB64 = "";
    const originalServers = [...config.servers];

    beforeAll(async () => {
      testPngB64 = await makeSmallPngBase64();

      mockServer = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));

          if (req.url?.includes("/images/generations") || req.url?.includes("/images/edits")) {
            imageReqs.push({ path: req.url, body });
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                created: Math.floor(Date.now() / 1000),
                model: body.model,
                width: 32,
                height: 32,
                timings_ms: { total: 420 },
                data: [{ b64_json: testPngB64 }],
              }),
            );
            return;
          }

          chatReqs.push({ headers: req.headers, body });
          res.writeHead(200, { "Content-Type": "text/event-stream" });

          if (chatScenario === "gen_then_edit" && chatReqs.length === 1) {
            const frame = {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_gen_1",
                        type: "function",
                        function: {
                          name: "generate_image",
                          arguments: JSON.stringify({
                            prompt: "minimalist poster of a mountain",
                            model: "mock-flux2",
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: "tool_calls",
                },
              ],
            };
            res.write(`data: ${JSON.stringify(frame)}\n\n`);
            res.write("data: [DONE]\n\n");
            res.end();
            return;
          }

          if (chatScenario === "gen_then_edit" && chatReqs.length === 2) {
            const lastTool = body.messages[body.messages.length - 1];
            const parsedTool = JSON.parse(lastTool.content);
            const genAssetId = parsedTool.data.assetId;
            const frame = {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_edit_1",
                        type: "function",
                        function: {
                          name: "edit_image",
                          arguments: JSON.stringify({
                            imageAssetId: genAssetId,
                            prompt: "add warm sunset lighting",
                            model: "mock-flux2",
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: "tool_calls",
                },
              ],
            };
            res.write(`data: ${JSON.stringify(frame)}\n\n`);
            res.write("data: [DONE]\n\n");
            res.end();
            return;
          }

          res.write(
            `data: ${JSON.stringify({
              choices: [{ delta: { content: "All done!" } }],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              choices: [],
              usage: { prompt_tokens: 150, completion_tokens: 5, total_tokens: 155 },
            })}\n\n`,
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
          name: "MockFlexP6",
          baseUrl: null,
          models: [
            { name: "p6-chat", url: `http://127.0.0.1:${mockPort}/v1` },
            { name: "mock-flux2", url: `http://127.0.0.1:${mockPort}/v1` },
          ],
        },
      ];
    });

    beforeEach(() => {
      chatReqs = [];
      imageReqs = [];
      chatScenario = "plain";
      database.createUser({
        id: "user-1",
        email: "p6@example.com",
        name: "P6 User",
        oauth_id: null,
        oauth_provider: "test",
      });
      database.createApiKey({
        id: "key-1",
        name: "P6 Key",
        key_hash: "hash-p6-1",
        user_id: "user-1",
      });
    });

    afterAll(async () => {
      config.servers = originalServers;
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    });

    it("sends X-Cache-Action: purge-parent & session_action: compact once after reset, then clears flag", async () => {
      const conv = createConversation("user-1", { model: "p6-chat" });
      resetConversationContext("user-1", conv.id);

      const res1 = createMockExpressResponse();
      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "P6 Key",
        conversationId: conv.id,
        model: "p6-chat",
        message: "Fresh start turn 1",
        incomingHeaders: {},
        res: res1,
      });

      expect(chatReqs).toHaveLength(1);
      expect(chatReqs[0].headers["x-cache-action"]).toBe("purge-parent");
      expect(chatReqs[0].body.session_action).toBe("compact");
      expect(getConversation("user-1", conv.id)!.conversation.cachePurgePending).toBe(false);

      // Next normal turn does NOT resend purge-parent
      const res2 = createMockExpressResponse();
      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "P6 Key",
        conversationId: conv.id,
        model: "p6-chat",
        message: "Follow-up turn 2",
        incomingHeaders: {},
        res: res2,
      });
      expect(chatReqs).toHaveLength(2);
      expect(chatReqs[1].headers["x-cache-action"]).toBeUndefined();
      expect(chatReqs[1].body.session_action).toBeUndefined();
    });

    it("runs list_capabilities, generate_image -> edit_image tool loop and enforces image asset ownership", async () => {
      const caps = await listCapabilitiesTool.execute(
        { userId: "user-1", conversationId: "c1", turnId: "t1" },
        {},
      );
      expect(caps.ok).toBe(true);

      // Cross-user edit_image is rejected cleanly
      const otherAsset = saveMediaAsset({
        userId: "user-2",
        kind: "upload",
        mimeType: "image/png",
        data: Buffer.from(testPngB64, "base64"),
      });
      const deniedEdit = await editImageTool.execute(
        { userId: "user-1", conversationId: "c1", turnId: "t1" },
        { imageAssetId: otherAsset.id, prompt: "steal" },
      );
      expect(deniedEdit.ok).toBe(false);

      // Full generate_image -> edit_image turn
      chatScenario = "gen_then_edit";
      const conv = createConversation("user-1", { model: "p6-chat" });
      const res = createMockExpressResponse();

      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "P6 Key",
        conversationId: conv.id,
        model: "p6-chat",
        message: "Generate a mountain poster then add warm sunset lighting.",
        incomingHeaders: {},
        res,
      });

      expect(imageReqs).toHaveLength(2);
      expect(imageReqs[0].path).toContain("/images/generations");
      expect(imageReqs[1].path).toContain("/images/edits");
      expect(imageReqs[1].body.images[0]).toMatch(/^data:image\/png;base64,/);

      const events = parseTypedSse(res.getRawBody());
      const imgEvents = events.filter((e) => e.event === "image_artifact");
      expect(imgEvents).toHaveLength(2);

      const saved = getConversation("user-1", conv.id)!;
      expect(saved.messages[1].attachments).toHaveLength(2);
    });
  });
});
