import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import * as database from "../database";
import { createConversation } from "../utils/conversationStore";
import { appendCompletedTurn, prepareTurnContext } from "../utils/conversationTurns";
import { compactConversationContext } from "../utils/contextCompactor";
import {
  DocumentArtifactSummary,
  getDocumentForUser,
  saveDocumentArtifact,
} from "../utils/documentStore";
import { buildDefaultHarnessToolRegistry } from "../utils/tools/documentTools";
import { checkSandboxHealth } from "../utils/sandboxClient";
import {
  listScratchFiles,
  writeScratchBinaryFile,
  writeScratchFile,
} from "../utils/scratchStore";

describe("workspace tools, sandbox client & compaction manifest", () => {
  let tmpRoot: string;
  let mockSandboxServer: http.Server;
  let mockSandboxUrl: string;
  let lastReceivedToken = "";
  let mockDelayMs = 0;

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gw-workspace-tools-"));
    process.env.DATABASE_PATH = path.join(tmpRoot, "test.sqlite");
    process.env.DOCUMENTS_DIR = path.join(tmpRoot, "docs");
    process.env.MEDIA_DIR = path.join(tmpRoot, "media");
    process.env.SCRATCH_DIR = path.join(tmpRoot, "scratch");
    database.init();

    mockSandboxServer = http.createServer((req, res) => {
      if (req.method === "GET" && req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            status: "ok",
            image: "local-llm-gateway-sandbox:latest",
            active: 0,
            queued: 0,
            maxConcurrent: 2,
          }),
        );
        return;
      }
      lastReceivedToken = String(req.headers["x-sandbox-token"] || "");
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const respond = () => {
          if (res.writableEnded || res.destroyed) return;
          const uploadCsv = body.readOnlyFiles?.["uploads/sales.csv"] || "";
          const outCsv = `rows_seen\n${uploadCsv.trim().split("\n").length - 1}\n`;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              ok: true,
              exitCode: 0,
              timedOut: false,
              stdout: `Ran ${body.scriptPath} with ${Object.keys(body.readOnlyFiles || {}).length} upload(s)\n`,
              stderr: "",
              stdoutTruncated: false,
              stderrTruncated: false,
              files: {
                "out/summary.csv": outCsv,
                "../escape.txt": "should-be-rejected",
              },
              deletedPaths: [],
              warnings: [],
            }),
          );
        };
        if (mockDelayMs > 0) {
          setTimeout(respond, mockDelayMs);
        } else {
          respond();
        }
      });
    });

    await new Promise<void>((resolve) => {
      mockSandboxServer.listen(0, "127.0.0.1", () => {
        const addr = mockSandboxServer.address() as { port: number };
        mockSandboxUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    delete process.env.SANDBOX_URL;
    delete process.env.SANDBOX_AUTH_TOKEN;
    delete process.env.DOCUMENTS_DIR;
    delete process.env.MEDIA_DIR;
    delete process.env.SCRATCH_DIR;
    await new Promise<void>((resolve) => mockSandboxServer.close(() => resolve()));
    database.close();
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  test("fails closed: omits workspace_run when SANDBOX_URL is unset and registers it when set", () => {
    delete process.env.SANDBOX_URL;
    const withoutSandbox = buildDefaultHarnessToolRegistry();
    expect(withoutSandbox.get("workspace_list")).toBeDefined();
    expect(withoutSandbox.get("workspace_write")).toBeDefined();
    expect(withoutSandbox.get("publish_workspace_file")).toBeDefined();
    expect(withoutSandbox.get("workspace_run")).toBeUndefined();

    process.env.SANDBOX_URL = mockSandboxUrl;
    const withSandbox = buildDefaultHarnessToolRegistry();
    expect(withSandbox.get("workspace_run")).toBeDefined();
  });

  test("runs full write -> run -> edit -> publish loop with upload staging and user isolation", async () => {
    process.env.SANDBOX_URL = mockSandboxUrl;
    process.env.SANDBOX_AUTH_TOKEN = "unit-test-secret";
    mockDelayMs = 0;

    const convA = createConversation("user-a", { title: "Sales Analysis" });
    const convB = createConversation("user-b", { title: "Other User" });

    // Attach uploaded CSV to user-a's conversation
    const csvText = "region,amount\nNorth,100\nSouth,250\n";
    saveDocumentArtifact({
      userId: "user-a",
      conversationId: convA.id,
      direction: "upload",
      filename: "sales.csv",
      mimeType: "text/csv",
      format: "csv",
      data: Buffer.from(csvText, "utf8"),
      extractedText: csvText,
      estimatedTokens: 20,
    });

    const registry = buildDefaultHarnessToolRegistry();
    const publishedArtifacts: DocumentArtifactSummary[] = [];
    const ctxA = {
      userId: "user-a",
      conversationId: convA.id,
      turnId: "turn-1",
      onArtifactCreated: (art: DocumentArtifactSummary) => {
        publishedArtifacts.push(art);
      },
    };

    // 1. workspace_list exposes read-only upload
    const listRec = await registry.execute("c1", "workspace_list", "{}", ctxA);
    expect(listRec.ok).toBe(true);
    expect(listRec.resultText).toContain("uploads/sales.csv");

    // 2. workspace_read reads uploads/sales.csv
    const readUp = await registry.execute(
      "c2",
      "workspace_read",
      JSON.stringify({ path: "uploads/sales.csv" }),
      ctxA,
    );
    expect(readUp.ok).toBe(true);
    expect(readUp.resultText).toContain("North,100");

    // 3. workspace_write creates script
    const writeRec = await registry.execute(
      "c3",
      "workspace_write",
      JSON.stringify({ path: "analyze.py", content: "print('hi')\n" }),
      ctxA,
    );
    expect(writeRec.ok).toBe(true);

    // 4. workspace_run executes script via sandbox, persists valid output, rejects traversal output
    const runRec = await registry.execute(
      "c4",
      "workspace_run",
      JSON.stringify({ scriptPath: "analyze.py" }),
      ctxA,
    );
    expect(runRec.ok).toBe(true);
    expect(lastReceivedToken).toBe("unit-test-secret");
    expect(runRec.output?.exitCode).toBe(0);
    expect(String(runRec.output?.stdout || "")).toContain("Ran analyze.py");
    expect(runRec.resultText).toContain("out/summary.csv");
    expect(runRec.resultText).toContain("Rejected workspace outputs");
    expect(listScratchFiles("user-a", convA.id).map((f) => f.path)).toContain(
      "out/summary.csv",
    );

    // 5. Cross-user isolation: user-b sees zero files from user-a
    const listB = await registry.execute("c5", "workspace_list", "{}", {
      userId: "user-b",
      conversationId: convB.id,
      turnId: "turn-b1",
    });
    expect(listB.ok).toBe(true);
    expect(listB.resultText).not.toContain("sales.csv");
    expect(listB.resultText).not.toContain("summary.csv");

    // 6. publish_workspace_file promotes out/summary.csv into a downloadable artifact
    const pubRec = await registry.execute(
      "c6",
      "publish_workspace_file",
      JSON.stringify({ path: "out/summary.csv", title: "Sales Summary" }),
      ctxA,
    );
    expect(pubRec.ok).toBe(true);
    expect(publishedArtifacts).toHaveLength(1);
    expect(publishedArtifacts[0].filename).toBe("summary.csv");
    const persisted = getDocumentForUser(publishedArtifacts[0].id, "user-a");
    expect(persisted?.doc.extractedText).toContain("rows_seen\n2");

    // 7. publish_workspace_file supports SVG charts & publish_workspace_image publishes PNG charts
    writeScratchFile(
      "user-a",
      convA.id,
      "out/chart.svg",
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect width="100" height="50" fill="blue"/></svg>',
    );
    const svgPub = await registry.execute(
      "c7",
      "publish_workspace_file",
      JSON.stringify({ path: "out/chart.svg", title: "Revenue Chart" }),
      ctxA,
    );
    expect(svgPub.ok).toBe(true);
    expect(publishedArtifacts[1].format).toBe("svg");

    const tinyPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      "base64",
    );
    writeScratchBinaryFile("user-a", convA.id, "out/plot.png", tinyPng);
    const publishedImages: Array<{ assetId: string; url: string }> = [];
    const imgPub = await registry.execute(
      "c8",
      "publish_workspace_image",
      JSON.stringify({ path: "out/plot.png", title: "Plot" }),
      {
        ...ctxA,
        onImageCreated: (img) => publishedImages.push({ assetId: img.assetId, url: img.url }),
      },
    );
    expect(imgPub.ok).toBe(true);
    expect(publishedImages).toHaveLength(1);

    // 8. Sandbox health check reports live mock status
    const health = await checkSandboxHealth();
    expect(health.configured).toBe(true);
    expect(health.healthy).toBe(true);
    expect(health.maxConcurrent).toBe(2);
  });

  test("propagates AbortSignal to cancel an in-flight workspace_run", async () => {
    process.env.SANDBOX_URL = mockSandboxUrl;
    mockDelayMs = 500;

    const conv = createConversation("user-abort", { title: "Abort Test" });
    writeScratchFile("user-abort", conv.id, "slow.py", "import time; time.sleep(5)");

    const registry = buildDefaultHarnessToolRegistry();
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 40);

    const rec = await registry.execute(
      "c-abort",
      "workspace_run",
      JSON.stringify({ scriptPath: "slow.py" }),
      {
        userId: "user-abort",
        conversationId: conv.id,
        turnId: "turn-abort",
        signal: ac.signal,
      },
    );
    mockDelayMs = 0;
    expect(rec.ok).toBe(false);
    expect(rec.summary.toLowerCase()).toContain("abort");
  });

  test("includes active scratch workspace files in compaction digest while preserving context[0]", () => {
    const conv = createConversation("user-cmp", { title: "Compaction + Scratch" });
    writeScratchFile("user-cmp", conv.id, "AGENTS.md", "Keep numbers exact.");
    writeScratchFile("user-cmp", conv.id, "clean.csv", "a,b\n1,2\n");

    let initialSystemPrompt = "";
    for (let i = 1; i <= 5; i++) {
      const prepared = prepareTurnContext("user-cmp", conv.id, {
        userContent: `Turn ${i} prompt`,
      })!;
      if (i === 1) {
        initialSystemPrompt = String(prepared.pinnedContext[0].content);
      }
      appendCompletedTurn("user-cmp", conv.id, {
        userContent: `Turn ${i} prompt`,
        userTimestamp: Date.now() + i,
        assistantContent: `Turn ${i} answer`,
        assistantTimestamp: Date.now() + i + 1,
        pinnedContext: prepared.pinnedContext,
      });
    }

    const result = compactConversationContext("user-cmp", conv.id, {
      keepRecentTurns: 2,
      preserveFirstTurn: true,
    });
    expect(result?.compacted).toBe(true);

    const after = prepareTurnContext("user-cmp", conv.id, {
      userContent: "Follow-up after compaction",
    })!;
    // context[0] stays byte-for-byte immutable for KV cache
    expect(after.pinnedContext[0].content).toBe(initialSystemPrompt);
    // Compacted middle summary mentions surviving scratch files
    const fullContextText = JSON.stringify(after.pinnedContext);
    expect(fullContextText).toContain("AGENTS.md");
    expect(fullContextText).toContain("clean.csv");
  });
});
