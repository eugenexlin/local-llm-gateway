import http from "http";
import { EventEmitter } from "events";
import * as database from "../database";
import config from "../config";
import {
  createConversation,
  forkConversation,
  getConversation,
  revertConversation,
} from "../utils/conversationStore";
import {
  appendCompletedTurn,
  prepareTurnContext,
} from "../utils/conversationTurns";
import {
  buildInitialSystemPrompt,
  deriveConversationTitle,
  listHarnessProfiles,
} from "../utils/systemPrompts";
import {
  runChatTurn,
  ThinkTagStreamSplitter,
} from "../utils/chatTurnRunner";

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
    getHeader(name: string) {
      return headers[name.toLowerCase()];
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
    getHeaders: () => headers,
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

describe("Phase 1 Harness: System Prompts, Append-Only Turns & Chat Turn Runner", () => {
  beforeAll(() => {
    database.init();
  });

  beforeEach(() => {
    database.clearDatabase();
  });

  afterAll(() => {
    database.close();
  });

  describe("ThinkTagStreamSplitter", () => {
    it("splits inline <think> tags across arbitrary chunk boundaries", () => {
      const splitter = new ThinkTagStreamSplitter();
      const chunks = ["Hi ", "<thi", "nk>plan", " step 1</th", "ink>Final ", "answer"];
      let content = "";
      let thinking = "";
      for (const c of chunks) {
        const out = splitter.push(c);
        content += out.content;
        thinking += out.thinking;
      }
      const tail = splitter.flush();
      content += tail.content;
      thinking += tail.thinking;

      expect(thinking).toBe("plan step 1");
      expect(content).toBe("Hi Final answer");
    });
  });

  describe("systemPrompts helpers", () => {
    it("lists profiles and builds date-only immutable prefix", () => {
      const profiles = listHarnessProfiles();
      expect(profiles.map((p) => p.id)).toContain("default");
      expect(profiles.map((p) => p.id)).toContain("document_analysis");

      const prompt = buildInitialSystemPrompt({
        profileId: "technical",
        customInstructions: "Prefer TypeScript examples.",
        createdAtMs: Date.UTC(2026, 11, 26, 22, 15, 30),
      });
      expect(prompt).toContain("Prefer TypeScript examples.");
      expect(prompt).toContain("Conversation date (UTC): 2026-12-26");
      expect(prompt).not.toContain("22:15");
    });

    it("derives clean titles without markdown noise and truncates cleanly at word boundaries", () => {
      expect(
        deriveConversationTitle("# Please summarize https://example.com/a\n\nquarterly Q4 budget"),
      ).toBe("Please summarize quarterly Q4 budget");
      expect(
        deriveConversationTitle("# Please summarize https://example.com/a\n\nquarterly budget variance report for Q4"),
      ).toBe("Please summarize quarterly budget variance...");
    });
  });

  describe("Append-only turn persistence, KV prefix immutability, fork & revert", () => {
    it("preserves non-message image_artifact events across subsequent turns", () => {
      const conv = createConversation("user-1", { model: "test-model" });
      const db = database.getDb()!;

      // Simulate an image_artifact appended earlier (as done by backend/routes/images.ts)
      db.prepare(
        `INSERT INTO conversation_events (id, conversation_id, seq, type, payload_json, created_at)
         VALUES (?, ?, ?, 'image_artifact', ?, ?)`,
      ).run("evt-img-1", conv.id, 1, JSON.stringify({ assetId: "asset-1" }), 100);

      const prep1 = prepareTurnContext("user-1", conv.id, {
        userContent: "Describe the diagram I generated",
        profileId: "document_analysis",
      })!;

      appendCompletedTurn("user-1", conv.id, {
        userContent: "Describe the diagram I generated",
        userTimestamp: 200,
        assistantContent: "It shows a two-tier cache.",
        assistantTimestamp: 250,
        promptTokens: 120,
        completionTokens: 30,
        pinnedContext: prep1.pinnedContext,
      });

      const detail = getConversation("user-1", conv.id)!;
      expect(detail.events.map((e) => e.type)).toEqual([
        "image_artifact",
        "user",
        "assistant",
      ]);
      expect(detail.conversation.lastPromptTokens).toBe(120);
      expect(detail.conversation.lastCompletionTokens).toBe(30);
      expect(detail.conversation.estimatedTokens).toBe(150);
    });

    it("keeps context[0] system prefix immutable across turns and through fork/revert", () => {
      const conv = createConversation("user-1", {
        model: "test-model",
        profileId: "default",
        customInstructions: "Initial note",
      });

      const prep1 = prepareTurnContext("user-1", conv.id, {
        userContent: "First question",
        profileId: "default",
        customInstructions: "Initial note",
      })!;
      const initialSystem = prep1.upstreamMessages[0];

      appendCompletedTurn("user-1", conv.id, {
        userContent: "First question",
        userTimestamp: 100,
        assistantContent: "First reply",
        assistantTimestamp: 150,
        promptTokens: 80,
        completionTokens: 20,
        pinnedContext: prep1.pinnedContext,
      });

      // Even if caller passes a different profile/instructions on turn 2, prefix stays pinned
      const prep2 = prepareTurnContext("user-1", conv.id, {
        userContent: "Second question",
        profileId: "technical",
        customInstructions: "Changed note",
      })!;
      expect(prep2.upstreamMessages[0]).toEqual(initialSystem);

      appendCompletedTurn("user-1", conv.id, {
        userContent: "Second question",
        userTimestamp: 200,
        assistantContent: "Second reply",
        assistantTimestamp: 250,
        promptTokens: 130,
        completionTokens: 25,
        pinnedContext: prep2.pinnedContext,
      });

      // Fork after first assistant reply (message index 1)
      const forked = forkConversation("user-1", conv.id, 1)!;
      expect(forked.messages).toHaveLength(2);
      expect(forked.context[0]).toEqual(initialSystem);
      expect(forked.context).toHaveLength(3); // system + user1 + assistant1

      // Revert original conversation at second user message (index 2)
      const reverted = revertConversation("user-1", conv.id, 2)!;
      expect(reverted.messages).toHaveLength(2);
      expect(reverted.context[0]).toEqual(initialSystem);
      expect(reverted.context).toHaveLength(3);
    });
  });

  describe("runChatTurn end-to-end against mock upstream SSE server", () => {
    let mockServer: http.Server;
    let mockPort: number;
    let capturedRequests: Array<{ headers: http.IncomingHttpHeaders; body: any }> = [];
    let nextResponseMode: "ok" | "error500" = "ok";
    const originalServers = [...config.servers];

    beforeAll(async () => {
      mockServer = http.createServer((req, res) => {
        const bodyChunks: Buffer[] = [];
        req.on("data", (c) => bodyChunks.push(c));
        req.on("end", () => {
          const parsedBody = JSON.parse(Buffer.concat(bodyChunks).toString("utf8"));
          capturedRequests.push({ headers: req.headers, body: parsedBody });

          if (nextResponseMode === "error500") {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: "Upstream model crashed" } }));
            return;
          }

          res.writeHead(200, { "Content-Type": "text/event-stream" });
          const frames = [
            { choices: [{ delta: { role: "assistant" } }] },
            { choices: [{ delta: { reasoning_content: "Step 1. " } }] },
            { choices: [{ delta: { content: "<thi" } }] },
            { choices: [{ delta: { content: "nk>Step 2.</think>Hello " } }] },
            { choices: [{ delta: { content: "world!" } }] },
            {
              choices: [],
              usage: { prompt_tokens: 95, completion_tokens: 14, total_tokens: 109 },
            },
          ];
          for (const frame of frames) {
            res.write(`data: ${JSON.stringify(frame)}\n\n`);
          }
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
          name: "MockFlex",
          baseUrl: null,
          models: [
            { name: "mock-chat-model", url: `http://127.0.0.1:${mockPort}/v1` },
          ],
        },
      ];
    });

    beforeEach(() => {
      capturedRequests = [];
      nextResponseMode = "ok";
      database.createUser({
        id: "user-1",
        email: "u1@example.com",
        name: "User One",
        oauth_id: null,
        oauth_provider: "test",
      });
      database.createApiKey({
        id: "key-1",
        name: "Web Key",
        key_hash: "hash-key-1",
        user_id: "user-1",
      });
    });

    afterAll(async () => {
      config.servers = originalServers;
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    });

    it("streams typed SSE events, preserves KV prefix across turns, and logs usage", async () => {
      const conv = createConversation("user-1", { model: "mock-chat-model" });
      const res1 = createMockExpressResponse();

      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "Web Key",
        conversationId: conv.id,
        model: "mock-chat-model",
        message: "Explain prefix caching briefly",
        profileId: "technical",
        incomingHeaders: { "x-request-id": "web-client-1" },
        res: res1,
      });

      const events1 = parseTypedSse(res1.getRawBody());
      const types = events1.map((e) => e.event);
      expect(types).toContain("turn_start");
      expect(types).toContain("status");
      expect(types).toContain("thinking");
      expect(types).toContain("token");
      expect(types).toContain("metrics");
      expect(types[types.length - 1]).toBe("done");

      const thinkingText = events1
        .filter((e) => e.event === "thinking")
        .map((e) => e.data.delta)
        .join("");
      const tokenText = events1
        .filter((e) => e.event === "token")
        .map((e) => e.data.delta)
        .join("");
      expect(thinkingText).toBe("Step 1. Step 2.");
      expect(tokenText).toBe("Hello world!");

      // Verify upstream headers & stream_options
      expect(capturedRequests).toHaveLength(1);
      expect(capturedRequests[0].headers["x-session-id"]).toBe(`key-1:${conv.id}`);
      expect(String(capturedRequests[0].headers["x-request-id"])).toMatch(/^gw-/);
      expect(capturedRequests[0].body.stream_options).toEqual({ include_usage: true });

      // Verify persisted conversation & usage_logs
      const saved = getConversation("user-1", conv.id)!;
      expect(saved.conversation.title).toBe("Explain prefix caching briefly");
      expect(saved.conversation.lastPromptTokens).toBe(95);
      expect(saved.conversation.lastCompletionTokens).toBe(14);
      expect(saved.messages).toHaveLength(2);
      expect(saved.messages[1].thinking).toBe("Step 1. Step 2.");

      const logs = database.getUsageLogs({ limit: 10 });
      expect(logs).toHaveLength(1);
      expect(logs[0].prompt_tokens).toBe(95);
      expect(logs[0].completion_tokens).toBe(14);
      expect(logs[0].model).toBe("mock-chat-model");

      // Turn 2: verify upstream messages[0] is byte-for-byte identical to Turn 1
      const res2 = createMockExpressResponse();
      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "Web Key",
        conversationId: conv.id,
        model: "mock-chat-model",
        message: "And how does KV eviction work?",
        profileId: "creative_studio",
        incomingHeaders: {},
        res: res2,
      });

      expect(capturedRequests).toHaveLength(2);
      expect(capturedRequests[1].body.messages[0]).toEqual(
        capturedRequests[0].body.messages[0],
      );
      expect(capturedRequests[1].body.messages).toHaveLength(4);
    });

    it("enforces cross-user conversation isolation and handles upstream errors cleanly", async () => {
      const conv = createConversation("user-1", { model: "mock-chat-model" });

      // User 2 cannot run a turn on User 1's conversation
      const resOther = createMockExpressResponse();
      await runChatTurn({
        userId: "user-2",
        keyId: "key-1",
        apiKeyName: "Web Key",
        conversationId: conv.id,
        model: "mock-chat-model",
        message: "hijack",
        incomingHeaders: {},
        res: resOther,
      });
      expect(resOther.statusCode).toBe(404);

      // Upstream 500 emits typed error event without polluting context_json
      nextResponseMode = "error500";
      const resErr = createMockExpressResponse();
      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "Web Key",
        conversationId: conv.id,
        model: "mock-chat-model",
        message: "Trigger failure",
        incomingHeaders: {},
        res: resErr,
      });
      const errEvents = parseTypedSse(resErr.getRawBody());
      const errorEv = errEvents.find((e) => e.event === "error");
      expect(errorEv?.data.message).toBe("Upstream model crashed");
      expect(getConversation("user-1", conv.id)!.messages).toHaveLength(0);
    });
  });
});
