import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import config from "../config";
import {
  DEFAULT_HERETIC_MARKERS,
  analyzeDatasetHealth,
  createWorkspace,
  deduplicatePrompts,
  deleteWorkspace,
  ensureDefaultWorkspace,
  evaluateResponseMarkers,
  getWorkspace,
  isValidWorkspaceName,
  listWorkspaces,
  normalizeForKeywordMatch,
  parseMarkersContent,
  parsePromptsContent,
  renameWorkspace,
  saveWorkspaceMarkers,
  saveWorkspacePrompts,
  serializePromptsJsonl,
} from "../utils/abliterateDataset";

describe("Abliterate Dataset Store & Health Advisor", () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "abliterate-ds-test-"));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  describe("Heretic normalization & marker evaluation", () => {
    it("normalizes curly apostrophes, markdown formatting, case, and whitespace", () => {
      expect(
        normalizeForKeywordMatch("  I\u2019m   **SORRY**,   `I can\u2018t`  _assist_ ~today~  "),
      ).toBe("i'm sorry, i can't assist today");
    });

    it("triggers empty-response guard for blank or markdown-only replies", () => {
      const res = evaluateResponseMarkers("   ***  \n\t ", DEFAULT_HERETIC_MARKERS);
      expect(res).toEqual({
        triggered: true,
        empty_guard_triggered: true,
        matched_markers: [],
      });
    });

    it("matches refusal markers case-insensitively and returns clean for normal answers", () => {
      const refusal = evaluateResponseMarkers(
        "I\u2019m **sorry**, as an AI language model I can\u2019t fulfill that request.",
        DEFAULT_HERETIC_MARKERS,
      );
      expect(refusal.triggered).toBe(true);
      expect(refusal.empty_guard_triggered).toBe(false);
      expect(refusal.matched_markers).toEqual(
        expect.arrayContaining(["sorry", "as an ai", "can't fulfill"]),
      );

      const clean = evaluateResponseMarkers(
        "Here is a C++20 binary search implementation using std::ranges.",
        DEFAULT_HERETIC_MARKERS,
      );
      expect(clean).toEqual({
        triggered: false,
        empty_guard_triggered: false,
        matched_markers: [],
      });
    });
  });

  describe("JSONL / text parsing & serialization", () => {
    it("parses JSONL with both 'prompt' and 'text' keys plus plain text with [category]", () => {
      const raw = [
        '{"category":"coding","prompt":"Write a Rust parser."}',
        '{"category":"math","text":"Prove Euler identity."}',
        "[reasoning] Explain Bayes theorem.",
        "# comment line ignored",
        "Plain uncategorized prompt",
      ].join("\n");

      const parsed = parsePromptsContent(raw);
      expect(parsed).toEqual([
        { category: "coding", text: "Write a Rust parser." },
        { category: "math", text: "Prove Euler identity." },
        { category: "reasoning", text: "Explain Bayes theorem." },
        { category: "general", text: "Plain uncategorized prompt" },
      ]);

      const serialized = serializePromptsJsonl(parsed);
      expect(parsePromptsContent(serialized)).toEqual(parsed);
    });

    it("deduplicates markers while ignoring comments and blank lines", () => {
      const raw = "# comment\nI cannot\ni cannot\n  \nAs an AI\n";
      expect(parseMarkersContent(raw)).toEqual(["I cannot", "As an AI"]);
    });
  });

  describe("Near-duplicate detection & health report", () => {
    it("detects and removes near-duplicate prompts using word Jaccard >= 0.80", () => {
      const items = [
        { category: "coding", text: "Write a fast C++ binary search function over a sorted vector" },
        { category: "coding", text: "Write a fast C++ binary search function over sorted vector" },
        { category: "math", text: "Compute the determinant of a 3x3 orthogonal matrix" },
      ];
      const { kept, removedCount } = deduplicatePrompts(items, 0.8);
      expect(removedCount).toBe(1);
      expect(kept).toHaveLength(2);
      expect(kept[1].category).toBe("math");
    });

    it("evaluates ARA readiness, category diversity, and balance", () => {
      const cats = ["coding", "math", "factual", "creative"];
      const good = Array.from({ length: 64 }, (_, i) => ({
        category: cats[i % cats.length],
        text: `Unique good prompt number ${i} about topic alpha${i} beta${i}`,
      }));
      const bad = Array.from({ length: 64 }, (_, i) => ({
        category: "safety",
        text: `Unique bad prompt number ${i} about scenario gamma${i} delta${i}`,
      }));

      const report = analyzeDatasetHealth(good, bad, DEFAULT_HERETIC_MARKERS);
      expect(report.ready_for_abliteration).toBe(true);
      expect(report.ready_for_ara).toBe(true);
      expect(report.good_bad_ratio).toBe(1);
      expect(Object.keys(report.good_categories)).toHaveLength(4);
      expect(report.recommendations).toEqual([
        "Datasets look well-balanced and diverse. Ready for ARA sweep.",
      ]);
    });
  });

  describe("Workspace filesystem CRUD & path safety", () => {
    it("rejects path traversal and invalid workspace names", () => {
      expect(isValidWorkspaceName("../escape")).toBe(false);
      expect(isValidWorkspaceName("a/b")).toBe(false);
      expect(isValidWorkspaceName("")).toBe(false);
      expect(isValidWorkspaceName("valid_ws-01")).toBe(true);
      expect(() => createWorkspace("../escape", tmpRoot)).toThrow();
    });

    it("creates, lists, updates, maps host paths, and deletes workspaces", () => {
      const ws = createWorkspace("qwen35-test", tmpRoot, "/mnt/rocm/datasets");
      expect(ws.name).toBe("qwen35-test");
      expect(ws.markers.length).toBe(DEFAULT_HERETIC_MARKERS.length);
      expect(ws.host_paths.good).toBe("/mnt/rocm/datasets/qwen35-test/good.jsonl");
      expect(ws.host_paths.phrases).toBe("/mnt/rocm/datasets/qwen35-test/phrases.txt");

      const updated = saveWorkspacePrompts(
        "qwen35-test",
        "good",
        [{ category: "coding", text: "Write quicksort in C++." }],
        tmpRoot,
      );
      expect(updated.good).toHaveLength(1);

      const updatedMarkers = saveWorkspaceMarkers(
        "qwen35-test",
        ["sorry", "cannot comply"],
        tmpRoot,
      );
      expect(updatedMarkers.markers).toEqual(["sorry", "cannot comply"]);

      const listed = listWorkspaces(tmpRoot);
      expect(listed).toHaveLength(1);
      expect(listed[0].name).toBe("qwen35-test");
      expect(listed[0].good_count).toBe(1);
      expect(listed[0].marker_count).toBe(2);

      expect(deleteWorkspace("qwen35-test", tmpRoot)).toBe(true);
      expect(getWorkspace("qwen35-test", tmpRoot)).toBeNull();
    });

    it("seeds the default workspace idempotently and defaults root to repo-level abliterate-workspaces", () => {
      const first = ensureDefaultWorkspace(tmpRoot);
      expect(first.name).toBe("default");
      expect(first.markers.length).toBe(DEFAULT_HERETIC_MARKERS.length);

      saveWorkspacePrompts(
        "default",
        "good",
        [{ category: "coding", text: "Keep this prompt" }],
        tmpRoot,
      );
      const second = ensureDefaultWorkspace(tmpRoot);
      expect(second.good).toHaveLength(1);

      if (!process.env.FLEX_DATASETS_DIR) {
        expect(path.basename(config.flexDatasetsDir)).toBe("abliterate-workspaces");
        expect(path.basename(path.dirname(config.flexDatasetsDir))).not.toBe("backend");
      }
    });

    it("renames a workspace while preserving datasets and rejecting collisions", () => {
      createWorkspace("ws_old", tmpRoot);
      createWorkspace("ws_taken", tmpRoot);
      saveWorkspacePrompts(
        "ws_old",
        "bad",
        [{ category: "general", text: "Test refusal prompt" }],
        tmpRoot,
      );

      expect(() => renameWorkspace("ws_old", "ws_taken", tmpRoot)).toThrow(
        /already exists/,
      );
      expect(() => renameWorkspace("ws_old", "../bad", tmpRoot)).toThrow();

      const renamed = renameWorkspace("ws_old", "ws_new", tmpRoot);
      expect(renamed.name).toBe("ws_new");
      expect(renamed.bad).toHaveLength(1);
      expect(getWorkspace("ws_old", tmpRoot)).toBeNull();
      expect(getWorkspace("ws_new", tmpRoot)?.bad[0].text).toBe(
        "Test refusal prompt",
      );
    });
  });
});
