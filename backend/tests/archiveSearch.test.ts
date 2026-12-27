import http from "http";
import { EventEmitter } from "events";
import express from "express";
import * as database from "../database";
import config from "../config";
import conversationsRouter from "../routes/conversations";
import {
  createConversation,
  deleteConversationPermanently,
  getConversation,
  revertConversation,
  syncConversationMessages,
  updateConversation,
} from "../utils/conversationStore";
import {
  backfillMissingConversationFts,
  buildSafeFtsQuery,
  getConversationExcerpt,
  listRecentConversationDigests,
  searchConversationsFts,
} from "../utils/conversationSearch";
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

describe("Phase 4: FTS5 Archive Search, Rolling Digests & Cross-Conversation Recall", () => {
  beforeAll(() => {
    database.init();
  });

  beforeEach(() => {
    database.clearDatabase();
  });

  afterAll(() => {
    database.close();
  });

  describe("FTS5 indexing, sync on revert/delete, snippets & user isolation", () => {
    it("indexes active and archived chats, supports safe queries, updates on revert/delete, and isolates users", () => {
      expect(buildSafeFtsQuery('  "kv:cache" (paging)* ')).toBe('"kv"* "cache"* "paging"*');
      expect(buildSafeFtsQuery("   !!!   ")).toBeNull();

      const cActive = createConversation("user-a", { title: "GPU Cluster Notes" });
      syncConversationMessages("user-a", cActive.id, {
        messages: [
          { role: "user", content: "How should we size NVMe tier3 swap?", timestamp: 100 },
          { role: "assistant", content: "Allocate 256GB NVMe for parked KV caches.", timestamp: 150 },
          { role: "user", content: "Also check zephyr cooling fan curves", timestamp: 200 },
          { role: "assistant", content: "Set aggressive fan curve above 72C.", timestamp: 250 },
        ],
      });

      const cArchived = createConversation("user-a", { title: "Q3 Tax Receipts" });
      syncConversationMessages("user-a", cArchived.id, {
        messages: [
          { role: "user", content: "Remember the cobalt invoice number 88421", timestamp: 300 },
          { role: "assistant", content: "Noted: cobalt invoice 88421 recorded.", timestamp: 350 },
        ],
      });
      updateConversation("user-a", cArchived.id, { archived: true });

      // Active + archived FTS5 search finds archived message body with snippet
      const archivedHits = searchConversationsFts("user-a", {
        q: "cobalt 88421",
        filter: "all",
      });
      expect(archivedHits).toHaveLength(1);
      expect(archivedHits[0].conversation.id).toBe(cArchived.id);
      expect(archivedHits[0].conversation.archived).toBe(true);
      expect(archivedHits[0].snippet).toContain("[[cobalt]]");
      expect(archivedHits[0].conversation.summaryText).toContain("cobalt");

      // Active-only filter excludes archived chat
      expect(
        searchConversationsFts("user-a", { q: "cobalt 88421", filter: "active" }),
      ).toHaveLength(0);

      // Punctuation / operator noise never throws
      expect(
        searchConversationsFts("user-a", { q: 'NVMe: (parked)* "tier3"' }),
      ).toHaveLength(1);

      // Cross-user isolation: user-b sees zero hits and cannot read excerpt
      expect(searchConversationsFts("user-b", { q: "cobalt" })).toHaveLength(0);
      expect(getConversationExcerpt("user-b", cArchived.id)).toBeNull();

      // Revert removes reverted turn text from FTS5
      expect(searchConversationsFts("user-a", { q: "zephyr" })).toHaveLength(1);
      revertConversation("user-a", cActive.id, 2);
      expect(searchConversationsFts("user-a", { q: "zephyr" })).toHaveLength(0);
      expect(searchConversationsFts("user-a", { q: "NVMe" })).toHaveLength(1);

      // Permanent delete removes conversation from FTS5
      deleteConversationPermanently("user-a", cArchived.id);
      expect(searchConversationsFts("user-a", { q: "cobalt" })).toHaveLength(0);

      // Backfill reindexes any rows missing from conversation_fts
      database.getDb()!.prepare(`DELETE FROM conversation_fts`).run();
      const countBefore = (
        database
          .getDb()!
          .prepare(`SELECT COUNT(*) AS cnt FROM conversation_fts`)
          .get() as { cnt: number }
      ).cnt;
      expect(countBefore).toBe(0);
      const backfilled = backfillMissingConversationFts();
      expect(backfilled).toBe(1);
      const postBackfillHits = searchConversationsFts("user-a", { q: "NVMe" });
      expect(postBackfillHits).toHaveLength(1);
      expect(postBackfillHits[0].snippet).toContain("[[NVMe]]");
    });

    it("lists compact recent conversation digests and bounded excerpts", () => {
      const c1 = createConversation("user-a", { title: "Older Thread" });
      syncConversationMessages("user-a", c1.id, {
        messages: [
          { role: "user", content: "Draft deployment checklist", timestamp: 100 },
          { role: "assistant", content: "Here is a 5-step checklist.", timestamp: 150 },
        ],
      });
      const c2 = createConversation("user-a", { title: "Empty Thread" });

      const digests = listRecentConversationDigests("user-a", {
        excludeConversationId: c2.id,
        limit: 5,
      });
      expect(digests).toHaveLength(1);
      expect(digests[0].id).toBe(c1.id);
      expect(digests[0].summaryText).toContain("deployment checklist");

      const excerpt = getConversationExcerpt("user-a", c1.id, { maxChars: 2000 })!;
      expect(excerpt.totalMessages).toBe(2);
      expect(excerpt.excerptText).toContain("Draft deployment checklist");
      expect(excerpt.excerptText).toContain("5-step checklist");
    });
  });

  describe("REST /api/conversations/search & /:id/excerpt routes", () => {
    let appServer: http.Server;
    let appPort: number;
    let activeUserId = "user-a";

    beforeAll(async () => {
      const app = express();
      app.use(express.json());
      app.use((req: any, _res, next) => {
        req.session = { id: "s1" };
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

    it("serves FTS5 search results and excerpts with strict user isolation", async () => {
      activeUserId = "user-a";
      const conv = createConversation("user-a", { title: "Solar Inverter Spec" });
      syncConversationMessages("user-a", conv.id, {
        messages: [
          { role: "user", content: "Peak output is 11.4kW hybrid inverter", timestamp: 100 },
          { role: "assistant", content: "Confirmed 11.4kW with 48V battery bus.", timestamp: 150 },
        ],
      });
      updateConversation("user-a", conv.id, { archived: true });

      const searchRes = await fetch(
        `http://127.0.0.1:${appPort}/api/conversations/search?q=hybrid+inverter&filter=all`,
      );
      expect(searchRes.status).toBe(200);
      const searchJson = (await searchRes.json()) as any;
      expect(searchJson.results).toHaveLength(1);
      expect(searchJson.results[0].conversation.id).toBe(conv.id);

      const exRes = await fetch(
        `http://127.0.0.1:${appPort}/api/conversations/${conv.id}/excerpt`,
      );
      expect(exRes.status).toBe(200);
      const exJson = (await exRes.json()) as any;
      expect(exJson.excerptText).toContain("48V battery bus");

      // User B receives 0 search hits and 404 on excerpt
      activeUserId = "user-b";
      const otherSearch = await fetch(
        `http://127.0.0.1:${appPort}/api/conversations/search?q=hybrid`,
      );
      expect(((await otherSearch.json()) as any).results).toHaveLength(0);
      const otherEx = await fetch(
        `http://127.0.0.1:${appPort}/api/conversations/${conv.id}/excerpt`,
      );
      expect(otherEx.status).toBe(404);
    });
  });

  describe("End-to-end recall tools, manual referenced chats & scrolling memory prefix stability", () => {
    let mockServer: http.Server;
    let mockPort: number;
    let requestLog: any[] = [];
    let mode: "recall_tools" | "simple" = "simple";
    const originalServers = [...config.servers];

    beforeAll(async () => {
      mockServer = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          requestLog.push(body);
          res.writeHead(200, { "Content-Type": "text/event-stream" });

          if (mode === "recall_tools" && requestLog.length === 1) {
            const frame = {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_search_chat",
                        type: "function",
                        function: {
                          name: "search_conversations",
                          arguments: JSON.stringify({ query: "obsidian vault" }),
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

          if (mode === "recall_tools" && requestLog.length === 2) {
            const lastTool = body.messages[body.messages.length - 1];
            const parsedTool = JSON.parse(lastTool.content);
            const foundConvId = parsedTool.data.matches[0]?.conversationId || "";
            const frame = {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_read_chat",
                        type: "function",
                        function: {
                          name: "read_conversation_excerpt",
                          arguments: JSON.stringify({ conversationId: foundConvId }),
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
              choices: [{ delta: { content: "Recalled your archived decision." } }],
            })}\n\n`,
          );
          res.write(
            `data: ${JSON.stringify({
              choices: [],
              usage: { prompt_tokens: 210, completion_tokens: 10, total_tokens: 220 },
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
          name: "MockArchive",
          baseUrl: null,
          models: [
            { name: "archive-chat", url: `http://127.0.0.1:${mockPort}/v1` },
          ],
        },
      ];
    });

    beforeEach(() => {
      requestLog = [];
      mode = "simple";
      database.createUser({
        id: "user-1",
        email: "arch@example.com",
        name: "Archive User",
        oauth_id: null,
        oauth_provider: "test",
      });
      database.createApiKey({
        id: "key-1",
        name: "Archive Key",
        key_hash: "hash-arch-1",
        user_id: "user-1",
      });
    });

    afterAll(async () => {
      config.servers = originalServers;
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    });

    it("executes search_conversations -> read_conversation_excerpt tool loop across archived chats", async () => {
      const archivedConv = createConversation("user-1", { title: "PKM Decision" });
      syncConversationMessages("user-1", archivedConv.id, {
        messages: [
          { role: "user", content: "We chose an Obsidian vault synced via Syncthing.", timestamp: 100 },
          { role: "assistant", content: "Recorded: Obsidian vault + Syncthing.", timestamp: 150 },
        ],
      });
      updateConversation("user-1", archivedConv.id, { archived: true });

      mode = "recall_tools";
      const activeConv = createConversation("user-1", { model: "archive-chat" });
      const res = createMockExpressResponse();

      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "Archive Key",
        conversationId: activeConv.id,
        model: "archive-chat",
        message: "What note tool did we pick in that archived chat?",
        incomingHeaders: {},
        res,
      });

      expect(requestLog).toHaveLength(3);
      const readToolResult = requestLog[2].messages.find(
        (m: any) => m.role === "tool" && m.name === "read_conversation_excerpt",
      );
      expect(readToolResult.content).toContain("Syncthing");

      const events = parseTypedSse(res.getRawBody());
      expect(events.filter((e) => e.event === "tool_call")).toHaveLength(2);
      expect(events[events.length - 1].event).toBe("done");
    });

    it("hydrates manual referencedConversationIds and pins includeRecentMemory prefix immutably", async () => {
      const past = createConversation("user-1", { title: "Server Rack Plan" });
      syncConversationMessages("user-1", past.id, {
        messages: [
          { role: "user", content: "Use 12U quiet rack with Noctua fans", timestamp: 100 },
          { role: "assistant", content: "12U rack + Noctua fans noted.", timestamp: 150 },
        ],
      });
      updateConversation("user-1", past.id, { archived: true });

      const otherUserPast = createConversation("user-2", { title: "Other Secret" });
      const current = createConversation("user-1", { model: "archive-chat" });

      // Cross-user reference is rejected with 404
      const resBad = createMockExpressResponse();
      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "Archive Key",
        conversationId: current.id,
        model: "archive-chat",
        message: "Read secret",
        referencedConversationIds: [otherUserPast.id],
        incomingHeaders: {},
        res: resBad,
      });
      expect(resBad.statusCode).toBe(404);

      // Turn 1 with includeRecentMemory=true + manual reference to archived chat
      const res1 = createMockExpressResponse();
      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "Archive Key",
        conversationId: current.id,
        model: "archive-chat",
        message: "Build a shopping list from this past chat",
        includeRecentMemory: true,
        referencedConversationIds: [past.id],
        incomingHeaders: {},
        res: res1,
      });

      expect(requestLog).toHaveLength(1);
      // System message includes recent digest snapshot
      expect(requestLog[0].messages[0].content).toContain("Recent conversations snapshot");
      expect(requestLog[0].messages[0].content).toContain("Server Rack Plan");
      // User message hydrates <referenced_conversation> block
      expect(requestLog[0].messages[1].content).toContain("<referenced_conversation ");
      expect(requestLog[0].messages[1].content).toContain("Noctua fans");

      // Create another brand-new conversation in between turns
      const newer = createConversation("user-1", { title: "Brand New Topic" });
      syncConversationMessages("user-1", newer.id, {
        messages: [{ role: "user", content: "Something totally new", timestamp: 500 }],
      });

      // Turn 2: context[0] MUST stay byte-for-byte identical to Turn 1 for KV cache hit!
      const res2 = createMockExpressResponse();
      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "Archive Key",
        conversationId: current.id,
        model: "archive-chat",
        message: "Follow-up question",
        includeRecentMemory: true,
        incomingHeaders: {},
        res: res2,
      });

      expect(requestLog).toHaveLength(2);
      expect(requestLog[1].messages[0]).toEqual(requestLog[0].messages[0]);

      const saved = getConversation("user-1", current.id)!;
      expect(saved.messages[0].referencedChats?.[0].id).toBe(past.id);
    });
  });
});
