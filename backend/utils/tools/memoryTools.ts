import {
  createUserMemory,
  deleteUserMemory,
  listUserMemories,
  MemoryCategory,
  normalizeMemoryCategory,
} from "../memoryStore";
import { ToolDefinition } from "./registry";

export const memoryListTool: ToolDefinition = {
  name: "memory_list",
  description:
    "List the current user's explicitly saved durable memories (preferences, facts, project notes, and decisions).",
  parameters: {
    type: "object",
    properties: {
      category: {
        type: "string",
        enum: ["preference", "fact", "project", "decision"],
        description: "Optional category filter.",
      },
      query: {
        type: "string",
        description: "Optional substring filter over saved memories.",
      },
      limit: {
        type: "integer",
        description: "Maximum memories to return (1-50, default 25).",
      },
    },
  },
  execute(ctx, args) {
    const category: MemoryCategory | undefined =
      typeof args.category === "string" && args.category.trim()
        ? normalizeMemoryCategory(args.category)
        : undefined;
    const q = typeof args.query === "string" ? args.query.trim() : undefined;
    const limit = Math.min(
      50,
      Math.max(
        1,
        typeof args.limit === "number" ? Math.floor(args.limit) : 25,
      ),
    );

    const memories = listUserMemories(ctx.userId, { category, q, limit });
    return {
      ok: true,
      summary: `Listed ${memories.length} saved memor${memories.length === 1 ? "y" : "ies"}`,
      data: {
        count: memories.length,
        memories: memories.map((m) => ({
          id: m.id,
          category: m.category,
          content: m.content,
          pinned: m.pinned,
          sourceConversationId: m.sourceConversationId,
          updatedAt: new Date(m.updatedAt).toISOString().slice(0, 10),
        })),
      },
    };
  },
};

export const memorySaveTool: ToolDefinition = {
  name: "memory_save",
  description:
    "Save a durable preference, fact, project note, or decision to the current user's personal memory list. Only call this when the user explicitly asks you to remember something or confirms a lasting preference.",
  parameters: {
    type: "object",
    properties: {
      content: {
        type: "string",
        description: "Concise, self-contained statement to remember.",
      },
      category: {
        type: "string",
        enum: ["preference", "fact", "project", "decision"],
        description: "Kind of memory (default 'fact').",
      },
      pinned: {
        type: "boolean",
        description: "Whether to pin this memory to the top of the list (default false).",
      },
    },
    required: ["content"],
  },
  execute(ctx, args) {
    const content = typeof args.content === "string" ? args.content.trim() : "";
    if (!content) {
      return { ok: false, summary: "Memory content cannot be empty.", data: null };
    }
    const saved = createUserMemory(ctx.userId, {
      content,
      category: typeof args.category === "string" ? args.category : "fact",
      pinned: Boolean(args.pinned),
      sourceConversationId: ctx.conversationId,
    });
    return {
      ok: true,
      summary: `Saved ${saved.category} memory (${saved.id})`,
      data: {
        id: saved.id,
        category: saved.category,
        content: saved.content,
        pinned: saved.pinned,
      },
    };
  },
};

export const memoryForgetTool: ToolDefinition = {
  name: "memory_forget",
  description:
    "Permanently delete a saved memory by its ID (call memory_list first if you need to look up the ID).",
  parameters: {
    type: "object",
    properties: {
      memoryId: {
        type: "string",
        description: "The memory ID to delete (e.g. 'mem-...').",
      },
    },
    required: ["memoryId"],
  },
  execute(ctx, args) {
    const memoryId =
      typeof args.memoryId === "string" ? args.memoryId.trim() : "";
    if (!memoryId) {
      return { ok: false, summary: "memoryId is required.", data: null };
    }
    const deleted = deleteUserMemory(ctx.userId, memoryId);
    if (!deleted) {
      return {
        ok: false,
        summary: `Memory "${memoryId}" not found.`,
        data: null,
      };
    }
    return {
      ok: true,
      summary: `Deleted memory ${memoryId}`,
      data: { deleted: true, memoryId },
    };
  },
};
