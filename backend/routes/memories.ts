import express, { Response } from "express";
import { requireAuth, SessionRequest } from "../middleware/auth";
import {
  createUserMemory,
  deleteUserMemory,
  listUserMemories,
  MemoryCategory,
  updateUserMemory,
} from "../utils/memoryStore";

const router = express.Router();

const getQueryString = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
};

const getParamString = (value: string | string[] | undefined): string => {
  if (Array.isArray(value)) return value[0] || "";
  return value || "";
};

const VALID_CATEGORIES = new Set<MemoryCategory>([
  "preference",
  "fact",
  "project",
  "decision",
]);

router.get("/", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const userId = req.user.id;
    const rawCat = getQueryString(req.query.category)?.toLowerCase();
    const category =
      rawCat && VALID_CATEGORIES.has(rawCat as MemoryCategory)
        ? (rawCat as MemoryCategory)
        : undefined;
    const pinnedOnly = getQueryString(req.query.pinnedOnly) === "true";
    const q = getQueryString(req.query.q);
    const limitRaw = getQueryString(req.query.limit);
    const limit = limitRaw ? parseInt(limitRaw, 10) : undefined;

    const memories = listUserMemories(userId, {
      category,
      pinnedOnly,
      q,
      limit: limit && !isNaN(limit) ? limit : undefined,
    });
    return res.json({ memories });
  } catch (error) {
    console.error("Error listing memories:", error);
    return res.status(500).json({ error: "Failed to list memories" });
  }
});

router.post("/", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user.id;
    const { content, category, pinned, sourceConversationId } = req.body || {};

    if (typeof content !== "string" || !content.trim()) {
      return res.status(400).json({ error: "'content' is required" });
    }

    const created = createUserMemory(userId, {
      content,
      category: typeof category === "string" ? category : undefined,
      pinned: Boolean(pinned),
      sourceConversationId:
        typeof sourceConversationId === "string"
          ? sourceConversationId
          : undefined,
    });
    return res.status(201).json(created);
  } catch (error: any) {
    console.error("Error creating memory:", error);
    return res
      .status(400)
      .json({ error: error?.message || "Failed to save memory" });
  }
});

router.patch("/:id", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user.id;
    const id = getParamString(req.params.id);
    const { content, category, pinned } = req.body || {};

    const updated = updateUserMemory(userId, id, {
      content: typeof content === "string" ? content : undefined,
      category: typeof category === "string" ? category : undefined,
      pinned: typeof pinned === "boolean" ? pinned : undefined,
    });
    if (!updated) {
      return res.status(404).json({ error: "Memory not found" });
    }
    return res.json(updated);
  } catch (error: any) {
    console.error("Error updating memory:", error);
    return res
      .status(400)
      .json({ error: error?.message || "Failed to update memory" });
  }
});

router.delete("/:id", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user.id;
    const id = getParamString(req.params.id);
    const deleted = deleteUserMemory(userId, id);
    if (!deleted) {
      return res.status(404).json({ error: "Memory not found" });
    }
    return res.json({ deleted: true });
  } catch (error) {
    console.error("Error deleting memory:", error);
    return res.status(500).json({ error: "Failed to delete memory" });
  }
});

export default router;
