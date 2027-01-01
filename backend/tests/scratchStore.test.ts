import fs from "fs";
import os from "os";
import path from "path";
import * as database from "../database";
import {
  createConversation,
  deleteConversationPermanently,
  forkConversation,
  updateConversation,
} from "../utils/conversationStore";
import {
  deleteScratchFile,
  editScratchFile,
  getConversationScratchDir,
  listScratchFiles,
  normalizeScratchRelPath,
  purgeExpiredScratchWorkspaces,
  readScratchFile,
  writeScratchFile,
} from "../utils/scratchStore";

describe("scratchStore & retention lifecycle", () => {
  let tmpRoot: string;

  beforeAll(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gw-scratch-test-"));
    process.env.DATABASE_PATH = path.join(tmpRoot, "test.sqlite");
    process.env.SCRATCH_DIR = path.join(tmpRoot, "scratch");
    database.init();
  });

  afterAll(() => {
    database.close();
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // ignore
    }
    delete process.env.SCRATCH_DIR;
  });

  test("rejects traversal, absolute paths, control chars, .git, and writes to uploads/", () => {
    expect(() => normalizeScratchRelPath("../secret.txt")).toThrow();
    expect(() => normalizeScratchRelPath("a/../../b.txt")).toThrow();
    expect(() => normalizeScratchRelPath("/etc/passwd")).toThrow();
    expect(() => normalizeScratchRelPath("C:\\Windows\\win.ini")).toThrow();
    expect(() => normalizeScratchRelPath("bad\x00name.txt")).toThrow();
    expect(() => normalizeScratchRelPath(".git/config")).toThrow();
    expect(() => normalizeScratchRelPath("uploads/data.csv")).toThrow();
    expect(
      normalizeScratchRelPath("uploads/data.csv", { allowUploadsPrefix: true }),
    ).toBe("uploads/data.csv");
    expect(normalizeScratchRelPath("sub\\dir/report.csv")).toBe(
      "sub/dir/report.csv",
    );
  });

  test("supports write, bounded read, targeted edit, list, delete, and quota limits", () => {
    const conv = createConversation("user-s1", { title: "Scratch CRUD" });
    writeScratchFile("user-s1", conv.id, "notes/plan.md", "line1\nline2\nline3\nline4");

    const listed = listScratchFiles("user-s1", conv.id);
    expect(listed.map((f) => f.path)).toEqual(["notes/plan.md"]);

    const read = readScratchFile("user-s1", conv.id, "notes/plan.md", {
      startLine: 2,
      maxLines: 2,
    });
    expect(read.content).toBe("line2\nline3");
    expect(read.hasMore).toBe(true);

    const edited = editScratchFile("user-s1", conv.id, "notes/plan.md", {
      target: "line2",
      replacement: "LINE_TWO",
    });
    expect(edited.replacements).toBe(1);
    expect(readScratchFile("user-s1", conv.id, "notes/plan.md").content).toContain(
      "LINE_TWO",
    );

    // Per-file quota rejection
    expect(() =>
      writeScratchFile("user-s1", conv.id, "big.txt", "x".repeat(500), {
        maxFileBytes: 100,
      }),
    ).toThrow(/exceeds max file size/i);

    // Per-conversation file count quota rejection
    expect(() =>
      writeScratchFile("user-s1", conv.id, "extra.txt", "ok", {
        maxConvFiles: 1,
      }),
    ).toThrow(/file count limit/i);

    expect(deleteScratchFile("user-s1", conv.id, "notes/plan.md")).toBe(true);
    expect(listScratchFiles("user-s1", conv.id)).toHaveLength(0);
  });

  test("copies workspace on fork and wipes immediately on permanent delete", () => {
    const source = createConversation("user-s2", { title: "Source Chat" });
    writeScratchFile("user-s2", source.id, "AGENTS.md", "Use CSV outputs");
    writeScratchFile("user-s2", source.id, "calc.py", "print(42)");

    const forked = forkConversation("user-s2", source.id, 0);
    expect(forked).not.toBeNull();
    expect(
      listScratchFiles("user-s2", forked!.conversation.id).map((f) => f.path),
    ).toEqual(["AGENTS.md", "calc.py"]);

    // Mutating fork does not mutate source
    writeScratchFile("user-s2", forked!.conversation.id, "AGENTS.md", "Forked");
    expect(
      readScratchFile("user-s2", source.id, "AGENTS.md").content,
    ).toBe("Use CSV outputs");

    deleteConversationPermanently("user-s2", source.id);
    expect(
      fs.existsSync(getConversationScratchDir("user-s2", source.id)),
    ).toBe(false);
    // Fork still intact
    expect(listScratchFiles("user-s2", forked!.conversation.id)).toHaveLength(2);
  });

  test("purges expired archived, idle active, orphan, and LRU-overflow workspaces", () => {
    const now = Date.now();
    const dayMs = 86_400_000;

    // 1. Freshly archived (2 days ago) -> must survive 7-day TTL
    const freshArchived = createConversation("user-r1", { title: "Fresh Arch" });
    updateConversation("user-r1", freshArchived.id, { archived: true });
    database
      .getDb()!
      .prepare(`UPDATE conversations SET archived_at = ? WHERE id = ?`)
      .run(now - 2 * dayMs, freshArchived.id);
    writeScratchFile("user-r1", freshArchived.id, "keep.txt", "stay");

    // 2. Expired archived (10 days ago) -> must be purged
    const oldArchived = createConversation("user-r1", { title: "Old Arch" });
    updateConversation("user-r1", oldArchived.id, { archived: true });
    database
      .getDb()!
      .prepare(`UPDATE conversations SET archived_at = ? WHERE id = ?`)
      .run(now - 10 * dayMs, oldArchived.id);
    writeScratchFile("user-r1", oldArchived.id, "expire.txt", "gone");

    // 3. Orphan directory (no DB row) -> must be purged
    writeScratchFile("user-r1", "conv-does-not-exist", "orphan.txt", "ghost");

    const res = purgeExpiredScratchWorkspaces({
      archiveTtlMs: 7 * dayMs,
      idleTtlMs: 30 * dayMs,
      nowMs: now,
    });

    expect(res.removedArchived).toBe(1);
    expect(res.removedOrphans).toBe(1);
    expect(listScratchFiles("user-r1", freshArchived.id)).toHaveLength(1);
    expect(listScratchFiles("user-r1", oldArchived.id)).toHaveLength(0);
    expect(listScratchFiles("user-r1", "conv-does-not-exist")).toHaveLength(0);

    // 4. Global LRU cap sweeps oldest survivor
    const activeA = createConversation("user-r2", { title: "Active A" });
    const activeB = createConversation("user-r2", { title: "Active B" });
    writeScratchFile("user-r2", activeA.id, "a.txt", "a".repeat(200));
    const oldTime = new Date(now - 5 * dayMs);
    fs.utimesSync(getConversationScratchDir("user-r2", activeA.id), oldTime, oldTime);
    fs.utimesSync(
      path.join(getConversationScratchDir("user-r2", activeA.id), "a.txt"),
      oldTime,
      oldTime,
    );
    writeScratchFile("user-r2", activeB.id, "b.txt", "b".repeat(200));

    const lruRes = purgeExpiredScratchWorkspaces({
      maxGlobalBytes: 250,
      nowMs: now,
    });
    expect(lruRes.removedLru).toBeGreaterThanOrEqual(1);
    expect(listScratchFiles("user-r2", activeA.id)).toHaveLength(0);
    expect(listScratchFiles("user-r2", activeB.id)).toHaveLength(1);
  });
});
