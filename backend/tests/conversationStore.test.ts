import fs from "fs";
import os from "os";
import path from "path";
import * as database from "../database";
import {
  createConversation,
  deleteConversationPermanently,
  forkConversation,
  getConversation,
  importLegacyConversations,
  listConversations,
  revertConversation,
  syncConversationMessages,
  updateConversation,
} from "../utils/conversationStore";
import {
  getMediaAssetForUser,
  saveMediaAsset,
} from "../utils/mediaStore";

describe("Conversation & Media Persistence (Archive-by-Default)", () => {
  let tempMediaDir: string;
  const originalMediaDir = process.env.MEDIA_DIR;

  beforeAll(() => {
    tempMediaDir = fs.mkdtempSync(path.join(os.tmpdir(), "llm-gw-media-test-"));
    process.env.MEDIA_DIR = tempMediaDir;
    database.init();
  });

  beforeEach(() => {
    database.clearDatabase();
  });

  afterAll(() => {
    database.close();
    if (originalMediaDir === undefined) {
      delete process.env.MEDIA_DIR;
    } else {
      process.env.MEDIA_DIR = originalMediaDir;
    }
    fs.rmSync(tempMediaDir, { recursive: true, force: true });
  });

  it("supports create, message sync, pin, archive, unarchive, search, and counts", () => {
    const c1 = createConversation("user-1", {
      title: "Architecture Discussion",
      model: "Qwen3.8-Flash-Next",
    });
    const c2 = createConversation("user-1", {
      title: "FLUX.2 Prompt Ideas",
      model: "Qwen3.8-Flash-Next",
    });

    syncConversationMessages("user-1", c1.id, {
      messages: [
        { role: "user", content: "Explain KV cache paging", timestamp: 1000 },
        {
          role: "assistant",
          content: "Paged KV stores blocks in Host RAM.",
          thinking: "Let me summarize two-tier paging.",
          timestamp: 1050,
          promptTokens: 12,
          completionTokens: 20,
        },
      ],
    });

    // Pin c1 and archive c2
    updateConversation("user-1", c1.id, { pinned: true });
    updateConversation("user-1", c2.id, { archived: true });

    const active = listConversations("user-1", { filter: "active" });
    expect(active.activeCount).toBe(1);
    expect(active.archivedCount).toBe(1);
    expect(active.conversations.map((c) => c.id)).toEqual([c1.id]);
    expect(active.conversations[0].pinned).toBe(true);

    const archived = listConversations("user-1", { filter: "archived" });
    expect(archived.conversations.map((c) => c.id)).toEqual([c2.id]);
    expect(archived.conversations[0].archived).toBe(true);

    // Search matches event message content as well as titles
    const searchRes = listConversations("user-1", {
      filter: "all",
      q: "Host RAM",
    });
    expect(searchRes.conversations.map((c) => c.id)).toEqual([c1.id]);

    // Unarchive restores c2 to active
    updateConversation("user-1", c2.id, { archived: false });
    const afterRestore = listConversations("user-1", { filter: "active" });
    expect(afterRestore.activeCount).toBe(2);
    expect(afterRestore.archivedCount).toBe(0);

    // Detail preserves both feed messages and context
    const detail = getConversation("user-1", c1.id);
    expect(detail?.messages).toHaveLength(2);
    expect(detail?.messages[1].thinking).toBe(
      "Let me summarize two-tier paging.",
    );
    expect(detail?.context).toHaveLength(2);
  });

  it("supports fork and revert cleanly", () => {
    const conv = createConversation("user-1", { title: "Main Thread" });
    syncConversationMessages("user-1", conv.id, {
      messages: [
        { role: "user", content: "Turn 1", timestamp: 100 },
        { role: "assistant", content: "Reply 1", timestamp: 200 },
        { role: "user", content: "Turn 2", timestamp: 300 },
        { role: "assistant", content: "Reply 2", timestamp: 400 },
      ],
    });

    const forked = forkConversation("user-1", conv.id, 1);
    expect(forked).not.toBeNull();
    expect(forked!.conversation.title).toBe("Fork of Main Thread");
    expect(forked!.messages).toHaveLength(2);
    expect(forked!.messages[1].content).toBe("Reply 1");

    const reverted = revertConversation("user-1", conv.id, 2);
    expect(reverted).not.toBeNull();
    expect(reverted!.messages).toHaveLength(2);
    expect(reverted!.messages[1].content).toBe("Reply 1");
  });

  it("enforces strict per-user isolation and cleans up disk media on permanent delete", () => {
    const conv = createConversation("user-a", { title: "Private Chat" });
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const asset = saveMediaAsset({
      userId: "user-a",
      conversationId: conv.id,
      kind: "generated",
      mimeType: "image/png",
      data: pngBytes,
      width: 512,
      height: 512,
      metadata: { prompt: "secret art" },
    });

    const loadedA = getMediaAssetForUser(asset.id, "user-a");
    expect(loadedA).not.toBeNull();
    expect(fs.existsSync(loadedA!.diskPath)).toBe(true);

    // User B cannot access User A's conversation or media
    expect(getConversation("user-b", conv.id)).toBeNull();
    expect(updateConversation("user-b", conv.id, { archived: true })).toBeNull();
    expect(getMediaAssetForUser(asset.id, "user-b")).toBeNull();
    expect(deleteConversationPermanently("user-b", conv.id).deleted).toBe(false);

    // Permanent delete by User A removes DB row AND disk media file
    const delResult = deleteConversationPermanently("user-a", conv.id);
    expect(delResult.deleted).toBe(true);
    expect(delResult.deletedMediaCount).toBe(1);
    expect(fs.existsSync(loadedA!.diskPath)).toBe(false);
    expect(getConversation("user-a", conv.id)).toBeNull();
  });

  it("imports legacy browser conversations idempotently", () => {
    const legacy = [
      {
        id: "abc123",
        title: "Old Browser Chat",
        createdAt: 1700000000000,
        updatedAt: 1700000050000,
        messages: [
          { role: "user" as const, content: "hello", timestamp: 1700000000000 },
          { role: "assistant" as const, content: "hi there", timestamp: 1700000050000 },
        ],
      },
    ];

    const first = importLegacyConversations("user-1", legacy);
    expect(first).toEqual({ imported: 1, skipped: 0 });

    const second = importLegacyConversations("user-1", legacy);
    expect(second).toEqual({ imported: 0, skipped: 1 });

    const listed = listConversations("user-1", { filter: "all" });
    expect(listed.conversations).toHaveLength(1);
    expect(listed.conversations[0].title).toBe("Old Browser Chat");
  });
});
