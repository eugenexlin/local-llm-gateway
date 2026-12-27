import http from "http";
import { EventEmitter } from "events";
import express from "express";
import * as database from "../database";
import config from "../config";
import memoriesRouter from "../routes/memories";
import {
  createConversation,
  deleteConversationPermanently,
  updateConversation,
} from "../utils/conversationStore";
import {
  createUserMemory,
  deleteUserMemory,
  getMemoriesForPromptSnapshot,
  getUserMemoryById,
  listUserMemories,
  updateUserMemory,
} from "../utils/memoryStore";
import { runChatTurn } from "../utils/chatTurnRunner";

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

describe("Phase 5: User-Curated Durable Memory, Provenance Links & Harness Tools", () => {
  beforeAll(() => {
    database.init();
  });

  beforeEach(() => {
    database.clearDatabase();
  });

  afterAll(() => {
    database.close();
  });

  describe("memoryStore CRUD, ON DELETE SET NULL & cross-user isolation", () => {
    it("creates, deduplicates, pins, edits, survives archive/delete, and isolates users", () => {
      const conv = createConversation("user-a", { title: "Homelab Hardware" });

      const m1 = createUserMemory("user-a", {
        content: "Prefer TypeScript strict mode and Jest tests.",
        category: "preference",
        pinned: true,
        sourceConversationId: conv.id,
      });
      expect(m1.id).toMatch(/^mem-/);
      expect(m1.pinned).toBe(true);
      expect(m1.sourceConversationId).toBe(conv.id);
      expect(m1.sourceConversationTitle).toBe("Homelab Hardware");

      // Exact duplicate updates existing row rather than inserting a duplicate
      const m1Dup = createUserMemory("user-a", {
        content: "  prefer typescript strict mode and jest tests. ",
        category: "preference",
        pinned: false,
      });
      expect(m1Dup.id).toBe(m1.id);
      expect(m1Dup.pinned).toBe(true); // stays pinned
      expect(listUserMemories("user-a")).toHaveLength(1);

      const m2 = createUserMemory("user-a", {
        content: "Main inference server runs ROCm on gin.",
        category: "fact",
        sourceConversationId: conv.id,
      });

      // Cross-user isolation
      expect(listUserMemories("user-b")).toHaveLength(0);
      expect(getUserMemoryById("user-b", m1.id)).toBeNull();
      expect(updateUserMemory("user-b", m1.id, { content: "hacked" })).toBeNull();
      expect(deleteUserMemory("user-b", m1.id)).toBe(false);

      // Archiving conversation preserves memory + source link
      updateConversation("user-a", conv.id, { archived: true });
      const afterArchive = getUserMemoryById("user-a", m1.id)!;
      expect(afterArchive.sourceConversationId).toBe(conv.id);

      // Permanently deleting conversation clears source_conversation_id via ON DELETE SET NULL,
      // while preserving the user's explicitly saved memories!
      deleteConversationPermanently("user-a", conv.id);
      const afterDelete = getUserMemoryById("user-a", m1.id)!;
      expect(afterDelete).not.toBeNull();
      expect(afterDelete.content).toBe("Prefer TypeScript strict mode and Jest tests.");
      expect(afterDelete.sourceConversationId).toBeNull();
      expect(afterDelete.sourceConversationTitle).toBeNull();

      // Snapshot respects pinned-first ordering and character cap
      const snap = getMemoriesForPromptSnapshot("user-a", 10, 500);
      expect(snap.map((m) => m.id)).toEqual([m1.id, m2.id]);

      // Edit and delete
      const edited = updateUserMemory("user-a", m2.id, {
        content: "Main inference server runs flex-rocm-inference on gin.",
        category: "project",
      })!;
      expect(edited.category).toBe("project");
      expect(deleteUserMemory("user-a", m2.id)).toBe(true);
      expect(listUserMemories("user-a")).toHaveLength(1);
    });
  });

  describe("REST /api/memories routes", () => {
    let appServer: http.Server;
    let appPort: number;
    let activeUserId = "user-a";

    beforeAll(async () => {
      const app = express();
      app.use(express.json());
      app.use((req: any, _res, next) => {
        req.session = { id: "s-mem" };
        req.user = { id: activeUserId, email: `${activeUserId}@test.local` };
        next();
      });
      app.use("/api/memories", memoriesRouter);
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

    it("supports full CRUD and enforces cross-user 404 isolation", async () => {
      activeUserId = "user-a";
      const createRes = await fetch(`http://127.0.0.1:${appPort}/api/memories`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "Always use ISO 8601 dates in reports.",
          category: "preference",
          pinned: true,
        }),
      });
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as any;
      expect(created.id).toMatch(/^mem-/);

      const listRes = await fetch(
        `http://127.0.0.1:${appPort}/api/memories?category=preference`,
      );
      expect(listRes.status).toBe(200);
      expect(((await listRes.json()) as any).memories).toHaveLength(1);

      // User B cannot patch or delete User A's memory
      activeUserId = "user-b";
      const badPatch = await fetch(
        `http://127.0.0.1:${appPort}/api/memories/${created.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: "tampered" }),
        },
      );
      expect(badPatch.status).toBe(404);

      const badDel = await fetch(
        `http://127.0.0.1:${appPort}/api/memories/${created.id}`,
        { method: "DELETE" },
      );
      expect(badDel.status).toBe(404);

      // User A can update and delete
      activeUserId = "user-a";
      const okPatch = await fetch(
        `http://127.0.0.1:${appPort}/api/memories/${created.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pinned: false }),
        },
      );
      expect(okPatch.status).toBe(200);
      expect(((await okPatch.json()) as any).pinned).toBe(false);

      const okDel = await fetch(
        `http://127.0.0.1:${appPort}/api/memories/${created.id}`,
        { method: "DELETE" },
      );
      expect(okDel.status).toBe(200);
    });
  });

  describe("End-to-end memory tools & KV prefix stability during turns", () => {
    let mockServer: http.Server;
    let mockPort: number;
    let requestLog: any[] = [];
    let toolScenario: "save_and_list" | "forget" | "plain" = "plain";
    let targetForgetId = "";
    const originalServers = [...config.servers];

    beforeAll(async () => {
      mockServer = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          requestLog.push(body);
          res.writeHead(200, { "Content-Type": "text/event-stream" });

          if (toolScenario === "save_and_list" && requestLog.length === 1) {
            const frame = {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_mem_save",
                        type: "function",
                        function: {
                          name: "memory_save",
                          arguments: JSON.stringify({
                            content: "Project codename is Denpa Gateway.",
                            category: "project",
                            pinned: true,
                          }),
                        },
                      },
                      {
                        index: 1,
                        id: "call_mem_list",
                        type: "function",
                        function: {
                          name: "memory_list",
                          arguments: JSON.stringify({}),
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

          if (toolScenario === "forget" && requestLog.length === 1) {
            const frame = {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_mem_forget",
                        type: "function",
                        function: {
                          name: "memory_forget",
                          arguments: JSON.stringify({ memoryId: targetForgetId }),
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
              choices: [{ delta: { content: "Done updating your memories." } }],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              choices: [],
              usage: { prompt_tokens: 180, completion_tokens: 8, total_tokens: 188 },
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
          name: "MockMem",
          baseUrl: null,
          models: [
            { name: "mem-chat", url: `http://127.0.0.1:${mockPort}/v1` },
          ],
        },
      ];
    });

    beforeEach(() => {
      requestLog = [];
      toolScenario = "plain";
      targetForgetId = "";
      database.createUser({
        id: "user-1",
        email: "mem@example.com",
        name: "Mem User",
        oauth_id: null,
        oauth_provider: "test",
      });
      database.createApiKey({
        id: "key-1",
        name: "Mem Key",
        key_hash: "hash-mem-1",
        user_id: "user-1",
      });
    });

    afterAll(async () => {
      config.servers = originalServers;
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    });

    it("snapshots memories once on Turn 1, executes memory_save/list/forget, and keeps prefix immutable on Turn 2", async () => {
      const preExisting = createUserMemory("user-1", {
        content: "Use metric units everywhere.",
        category: "preference",
        pinned: true,
      });

      const conv = createConversation("user-1", { model: "mem-chat" });
      toolScenario = "save_and_list";
      const res1 = createMockExpressResponse();

      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "Mem Key",
        conversationId: conv.id,
        model: "mem-chat",
        message: "Remember that our project codename is Denpa Gateway.",
        includeMemories: true,
        incomingHeaders: {},
        res: res1,
      });

      // Turn 1 system message includes pre-existing saved memory snapshot
      const turn1System = requestLog[0].messages[0];
      expect(turn1System.content).toContain("Use metric units everywhere.");

      // memory_save persisted new memory linked to conv.id
      const allMems = listUserMemories("user-1");
      expect(allMems).toHaveLength(2);
      const createdMem = allMems.find((m) => m.content.includes("Denpa Gateway"))!;
      expect(createdMem.sourceConversationId).toBe(conv.id);

      // Turn 2: even though a new memory was added, context[0] stays byte-for-byte identical!
      requestLog = [];
      toolScenario = "forget";
      targetForgetId = preExisting.id;
      const res2 = createMockExpressResponse();

      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "Mem Key",
        conversationId: conv.id,
        model: "mem-chat",
        message: "Forget the metric units preference.",
        includeMemories: true,
        incomingHeaders: {},
        res: res2,
      });

      expect(requestLog[0].messages[0]).toEqual(turn1System);
      expect(getUserMemoryById("user-1", preExisting.id)).toBeNull();
      expect(listUserMemories("user-1")).toHaveLength(1);
    });
  });
});
