import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { EventEmitter } from "events";
import express from "express";
import { PDFDocument } from "pdf-lib";
import * as database from "../database";
import config from "../config";
import documentsRouter from "../routes/documents";
import {
  createConversation,
  deleteConversationPermanently,
  getConversation,
} from "../utils/conversationStore";
import {
  getDocumentForUser,
  saveDocumentArtifact,
} from "../utils/documentStore";
import { parseUploadedDocument } from "../utils/documentParser";
import {
  convertContentToExportFormat,
  exportToDocxBuffer,
  exportToPdfBuffer,
  exportToXlsxBuffer,
} from "../utils/documentExporter";
import { hydrateUpstreamMessages } from "../utils/visionHydrator";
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

async function makeBlankPdfBuffer(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

describe("Phase 3: Document Ingestion, Deterministic Export & Bounded Tool Loop", () => {
  let tempDocsDir: string;
  const originalDocsDir = process.env.DOCUMENTS_DIR;

  beforeAll(() => {
    tempDocsDir = fs.mkdtempSync(path.join(os.tmpdir(), "llm-gw-docs-test-"));
    process.env.DOCUMENTS_DIR = tempDocsDir;
    database.init();
  });

  beforeEach(() => {
    database.clearDatabase();
  });

  afterAll(() => {
    database.close();
    if (originalDocsDir === undefined) {
      delete process.env.DOCUMENTS_DIR;
    } else {
      process.env.DOCUMENTS_DIR = originalDocsDir;
    }
    fs.rmSync(tempDocsDir, { recursive: true, force: true });
  });

  describe("Multi-format document parsing & deterministic export", () => {
    it("round-trips DOCX, PDF, XLSX, CSV and detects scanned/empty PDFs", async () => {
      // DOCX round-trip
      const docxBuf = await exportToDocxBuffer(
        "# Q4 Report\n\n- Revenue rose 18%\n\n| Region | Sales |\n| --- | --- |\n| West | 420 |",
      );
      expect(docxBuf.subarray(0, 2).toString("ascii")).toBe("PK");
      const parsedDocx = await parseUploadedDocument(docxBuf, "q4-report.docx");
      expect(parsedDocx.format).toBe("docx");
      expect(parsedDocx.extractedText).toContain("Q4 Report");
      expect(parsedDocx.extractedText).toContain("Revenue rose 18%");

      // PDF round-trip
      const pdfBuf = await exportToPdfBuffer(
        "# Architecture Notes\n\nTwo-tier KV caching keeps latency low across turns.",
      );
      expect(pdfBuf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
      const parsedPdf = await parseUploadedDocument(pdfBuf, "notes.pdf");
      expect(parsedPdf.format).toBe("pdf");
      expect(parsedPdf.metadata.pageCount).toBe(1);
      expect(parsedPdf.metadata.isScannedPdf).toBe(false);
      expect(parsedPdf.extractedText).toContain("Two-tier KV caching");

      // Scanned / blank PDF detection
      const blankPdf = await makeBlankPdfBuffer();
      const parsedBlank = await parseUploadedDocument(blankPdf, "scan.pdf");
      expect(parsedBlank.metadata.isScannedPdf).toBe(true);

      // XLSX round-trip from Markdown table
      const xlsxBuf = await exportToXlsxBuffer(
        "| Item | Qty | Price |\n| --- | --- | --- |\n| GPU | 2 | 1200 |\n| NVMe | 4 | 150 |",
        "Hardware",
      );
      expect(xlsxBuf.subarray(0, 2).toString("ascii")).toBe("PK");
      const parsedXlsx = await parseUploadedDocument(xlsxBuf, "bom.xlsx");
      expect(parsedXlsx.format).toBe("xlsx");
      expect(parsedXlsx.metadata.sheetNames).toEqual(["Hardware"]);
      expect(parsedXlsx.extractedText).toContain("GPU,2,1200");

      // CSV column metadata
      const csvParsed = await parseUploadedDocument(
        Buffer.from("name,role,score\nAlice,Eng,99\nBob,Ops,95\n", "utf8"),
        "team.csv",
      );
      expect(csvParsed.format).toBe("csv");
      expect(csvParsed.metadata.columns).toEqual(["name", "role", "score"]);

      // Rejects unsupported binary
      await expect(
        parseUploadedDocument(Buffer.from([0x4d, 0x5a, 0x00, 0x00]), "app.exe"),
      ).rejects.toThrow(/Unsupported/);

      // Direct converter produces valid CSV from JSON array
      const csvOut = await convertContentToExportFormat(
        JSON.stringify([{ a: "hello, world", b: 42 }]),
        "csv",
        "data.json",
      );
      expect(csvOut.filename).toBe("data.csv");
      expect(csvOut.buffer.toString("utf8")).toContain('"hello, world",42');
    });
  });

  describe("/api/documents upload, download conversion, isolation & cleanup", () => {
    let appServer: http.Server;
    let appPort: number;
    let activeUserId = "user-a";

    beforeAll(async () => {
      const app = express();
      app.use(express.json({ limit: "20mb" }));
      app.use((req: any, _res, next) => {
        req.session = { id: "test-sess" };
        req.user = { id: activeUserId, email: `${activeUserId}@test.local` };
        next();
      });
      app.use("/api/documents", documentsRouter);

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

    it("uploads, converts on download, enforces user isolation, and cleans up on conversation delete", async () => {
      activeUserId = "user-a";
      const conv = createConversation("user-a", { title: "Docs Chat" });
      const mdContent = "# Meeting Summary\n\n- Action 1: Ship Phase 3\n";

      const uploadRes = await fetch(`http://127.0.0.1:${appPort}/api/documents/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: "meeting.md",
          conversationId: conv.id,
          data: `data:text/markdown;base64,${Buffer.from(mdContent, "utf8").toString("base64")}`,
        }),
      });
      expect(uploadRes.status).toBe(201);
      const uploaded = (await uploadRes.json()) as any;
      expect(uploaded.id).toMatch(/^doc-/);
      expect(uploaded.format).toBe("md");

      // Download converted to DOCX with safe headers
      const docxRes = await fetch(
        `http://127.0.0.1:${appPort}/api/documents/${uploaded.id}/download?format=docx`,
      );
      expect(docxRes.status).toBe(200);
      expect(docxRes.headers.get("content-disposition")).toContain('filename="meeting.docx"');
      expect(docxRes.headers.get("x-content-type-options")).toBe("nosniff");
      const docxBytes = Buffer.from(await docxRes.arrayBuffer());
      expect(docxBytes.subarray(0, 2).toString("ascii")).toBe("PK");

      // Direct one-click export endpoint -> PDF
      const expRes = await fetch(`http://127.0.0.1:${appPort}/api/documents/export`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: "# Quick Export\n\nBody paragraph.",
          format: "pdf",
          filename: "quick",
        }),
      });
      expect(expRes.status).toBe(200);
      expect(expRes.headers.get("content-disposition")).toContain('filename="quick.pdf"');
      const pdfBytes = Buffer.from(await expRes.arrayBuffer());
      expect(pdfBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");

      // User B cannot access User A's document
      activeUserId = "user-b";
      const forbiddenRes = await fetch(
        `http://127.0.0.1:${appPort}/api/documents/${uploaded.id}`,
      );
      expect(forbiddenRes.status).toBe(404);

      // Deleting conversation permanently removes disk file & DB row
      const storedBefore = getDocumentForUser(uploaded.id, "user-a")!;
      expect(fs.existsSync(storedBefore.diskPath)).toBe(true);
      deleteConversationPermanently("user-a", conv.id);
      expect(fs.existsSync(storedBefore.diskPath)).toBe(false);
      expect(getDocumentForUser(uploaded.id, "user-a")).toBeNull();
    });
  });

  describe("Budget-aware document hydration & bounded tool loop end-to-end", () => {
    let mockServer: http.Server;
    let mockPort: number;
    let requestLog: any[] = [];
    let serverScenario: "tool_loop" | "reject_tools_once" = "tool_loop";
    const originalServers = [...config.servers];

    beforeAll(async () => {
      mockServer = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          requestLog.push(body);

          if (serverScenario === "reject_tools_once" && body.tools) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                error: { message: "Model does not support tool calling" },
              }),
            );
            return;
          }

          res.writeHead(200, { "Content-Type": "text/event-stream" });

          // On round 0 of tool_loop, emit two tool calls: search_document + create_artifact
          if (serverScenario === "tool_loop" && requestLog.length === 1) {
            const userText = String(body.messages[1]?.content || "");
            const docIdMatch = userText.match(/id="(doc-[^"]+)"/);
            const docId = docIdMatch?.[1] || "";

            const frames = [
              {
                choices: [
                  {
                    delta: {
                      reasoning_content: "Let me search and export.",
                    },
                  },
                ],
              },
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 0,
                          id: "call_search_1",
                          type: "function",
                          function: {
                            name: "search_document",
                            arguments: JSON.stringify({
                              documentId: docId,
                              query: "secret milestone",
                            }),
                          },
                        },
                      ],
                    },
                  },
                ],
              },
              {
                choices: [
                  {
                    delta: {
                      tool_calls: [
                        {
                          index: 1,
                          id: "call_art_1",
                          type: "function",
                          function: {
                            name: "create_artifact",
                            arguments: JSON.stringify({
                              filename: "summary-table.csv",
                              format: "csv",
                              title: "Milestone Summary",
                              content: "Milestone,Status\nPhase 3,Complete\n",
                            }),
                          },
                        },
                      ],
                    },
                    finish_reason: "tool_calls",
                  },
                ],
                usage: { prompt_tokens: 300, completion_tokens: 40, total_tokens: 340 },
              },
            ];
            for (const f of frames) res.write(`data: ${JSON.stringify(f)}\n\n`);
            res.write("data: [DONE]\n\n");
            res.end();
            return;
          }

          // Final answer round
          const frames = [
            {
              choices: [
                {
                  delta: {
                    content:
                      "I searched your file and generated summary-table.csv.",
                  },
                },
              ],
            },
            {
              choices: [],
              usage: { prompt_tokens: 450, completion_tokens: 16, total_tokens: 466 },
            },
          ];
          for (const f of frames) res.write(`data: ${JSON.stringify(f)}\n\n`);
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
          name: "MockDocsFlex",
          baseUrl: null,
          models: [
            { name: "tool-chat", url: `http://127.0.0.1:${mockPort}/v1` },
          ],
        },
      ];
    });

    beforeEach(() => {
      requestLog = [];
      serverScenario = "tool_loop";
      database.createUser({
        id: "user-1",
        email: "doc@example.com",
        name: "Doc User",
        oauth_id: null,
        oauth_provider: "test",
      });
      database.createApiKey({
        id: "key-1",
        name: "Doc Key",
        key_hash: "hash-doc-1",
        user_id: "user-1",
      });
    });

    afterAll(async () => {
      config.servers = originalServers;
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    });

    it("hydrates small docs directly and large docs as manifests", async () => {
      const smallDoc = saveDocumentArtifact({
        userId: "user-1",
        direction: "upload",
        filename: "small.txt",
        mimeType: "text/plain",
        format: "txt",
        data: Buffer.from("Short note."),
        extractedText: "Short note.",
        estimatedTokens: 5,
      });
      const hugeText = "A".repeat(20_000);
      const bigDoc = saveDocumentArtifact({
        userId: "user-1",
        direction: "upload",
        filename: "huge.txt",
        mimeType: "text/plain",
        format: "txt",
        data: Buffer.from(hugeText),
        extractedText: hugeText,
        estimatedTokens: 6_000,
      });

      const res = await hydrateUpstreamMessages(
        "user-1",
        [
          {
            role: "user",
            content: [
              { type: "text", text: "Compare both" },
              {
                type: "document_ref",
                documentId: smallDoc.id,
                filename: smallDoc.filename,
                format: smallDoc.format,
              },
              {
                type: "document_ref",
                documentId: bigDoc.id,
                filename: bigDoc.filename,
                format: bigDoc.format,
              },
            ],
          },
        ],
        { directDocBudgetTokens: 500 },
      );

      expect(res.directDocumentCount).toBe(1);
      expect(res.manifestDocumentCount).toBe(1);
      const content = String(res.messages[0].content);
      expect(content).toContain("<attached_document ");
      expect(content).toContain("Short note.");
      expect(content).toContain("<attached_document_manifest ");
      expect(content).toContain("search_document");
    });

    it("executes multi-step tool calls, emits artifact SSE, and persists full turn cleanly", async () => {
      const docText = "Header\nProject secret milestone: Launch Q4.\nFooter";
      const uploaded = saveDocumentArtifact({
        userId: "user-1",
        direction: "upload",
        filename: "plan.txt",
        mimeType: "text/plain",
        format: "txt",
        data: Buffer.from(docText),
        extractedText: docText,
        estimatedTokens: 20,
      });

      const conv = createConversation("user-1", { model: "tool-chat" });
      const res = createMockExpressResponse();

      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "Doc Key",
        conversationId: conv.id,
        model: "tool-chat",
        message: "Find the milestone and export a CSV summary.",
        documentIds: [uploaded.id],
        incomingHeaders: {},
        res,
      });

      // Verify 2 rounds occurred and round 1 received tool results
      expect(requestLog).toHaveLength(2);
      expect(requestLog[0].tools.map((t: any) => t.function.name)).toEqual([
        "create_artifact",
        "search_document",
        "read_document_section",
        "search_conversations",
        "read_conversation_excerpt",
        "memory_list",
        "memory_save",
        "memory_forget",
        "list_capabilities",
        "generate_image",
        "edit_image",
        "workspace_list",
        "workspace_read",
        "workspace_write",
        "workspace_edit",
        "publish_workspace_file",
      ]);
      const assistantToolRoundMsg = requestLog[1].messages.find(
        (m: any) => m.role === "assistant" && Array.isArray(m.tool_calls),
      );
      expect(assistantToolRoundMsg?.reasoning_content).toBe(
        "Let me search and export.",
      );

      const toolMsgs = requestLog[1].messages.filter((m: any) => m.role === "tool");
      expect(toolMsgs).toHaveLength(2);
      expect(toolMsgs[0].content).toContain("Launch Q4");
      expect(toolMsgs[1].content).toContain("summary-table.csv");

      // Verify SSE events streamed to client
      const events = parseTypedSse(res.getRawBody());
      expect(events.filter((e) => e.event === "tool_call")).toHaveLength(2);
      expect(events.filter((e) => e.event === "tool_result")).toHaveLength(2);
      const artEvents = events.filter((e) => e.event === "artifact");
      expect(artEvents).toHaveLength(1);
      expect(artEvents[0].data.artifact.filename).toBe("summary-table.csv");

      // Verify persisted conversation state (reasoning cleared from persisted context for future turns)
      const saved = getConversation("user-1", conv.id)!;
      expect(saved.messages).toHaveLength(2);
      expect(saved.messages[0].documents?.[0].filename).toBe("plan.txt");
      expect(saved.messages[1].toolCalls).toHaveLength(2);
      expect(saved.messages[1].artifacts?.[0].filename).toBe("summary-table.csv");
      expect(saved.context.some((c) => c.role === "tool")).toBe(true);
      expect(
        saved.context.some((c: any) => Boolean(c.reasoning_content)),
      ).toBe(false);
      expect(
        saved.context.some(
          (c) => typeof c.content === "string" && c.content.includes("<think>"),
        ),
      ).toBe(false);
    });

    it("falls back cleanly without tools when upstream rejects tool calling", async () => {
      serverScenario = "reject_tools_once";
      const conv = createConversation("user-1", { model: "tool-chat" });
      const res = createMockExpressResponse();

      await runChatTurn({
        userId: "user-1",
        keyId: "key-1",
        apiKeyName: "Doc Key",
        conversationId: conv.id,
        model: "tool-chat",
        message: "Hello without tools",
        incomingHeaders: {},
        res,
      });

      expect(requestLog).toHaveLength(2);
      expect(requestLog[0].tools).toBeDefined();
      expect(requestLog[1].tools).toBeUndefined();
      const events = parseTypedSse(res.getRawBody());
      expect(events[events.length - 1].event).toBe("done");
    });
  });
});
