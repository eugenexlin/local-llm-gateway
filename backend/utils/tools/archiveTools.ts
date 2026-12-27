import {
  getConversationExcerpt,
  searchConversationsFts,
} from "../conversationSearch";
import { ToolDefinition } from "./registry";

export const searchConversationsTool: ToolDefinition = {
  name: "search_conversations",
  description:
    "Search the current user's own past active and archived conversations in this gateway by keyword or phrase. Returns matching conversation IDs, titles, dates, match counts, and highlighted snippets.",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "Keywords or phrase to search across past conversations.",
      },
      includeArchived: {
        type: "boolean",
        description: "Whether to include archived conversations (default true).",
      },
      limit: {
        type: "integer",
        description: "Maximum number of matching conversations to return (1-15, default 6).",
      },
    },
    required: ["query"],
  },
  execute(ctx, args) {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (!query) {
      return { ok: false, summary: "query is required.", data: null };
    }

    const includeArchived = args.includeArchived !== false;
    const limit = Math.min(
      15,
      Math.max(1, typeof args.limit === "number" ? Math.floor(args.limit) : 6),
    );

    const hits = searchConversationsFts(ctx.userId, {
      q: query,
      filter: includeArchived ? "all" : "active",
      excludeConversationId: ctx.conversationId,
      limit,
    });

    const formatted = hits.map((h) => ({
      conversationId: h.conversation.id,
      title: h.conversation.displayTitle,
      archived: h.conversation.archived,
      updatedAt: new Date(h.conversation.updatedAt).toISOString().slice(0, 10),
      matchCount: h.matchCount,
      bestSeq: h.bestSeq,
      snippet: h.snippet,
      summaryText: h.conversation.summaryText,
    }));

    return {
      ok: true,
      summary: `Found ${formatted.length} matching past conversation${formatted.length === 1 ? "" : "s"}`,
      data: {
        query,
        count: formatted.length,
        matches: formatted,
      },
    };
  },
};

export const readConversationExcerptTool: ToolDefinition = {
  name: "read_conversation_excerpt",
  description:
    "Read a bounded excerpt of messages from one of the current user's past conversations (using a conversationId returned by search_conversations or the recent-chats digest).",
  parameters: {
    type: "object",
    properties: {
      conversationId: {
        type: "string",
        description: "ID of the past conversation to read.",
      },
      aroundSeq: {
        type: "integer",
        description: "Optional event sequence number (e.g. bestSeq from search_conversations) to center the excerpt around.",
      },
      maxChars: {
        type: "integer",
        description: "Maximum characters to return (800-10000, default 5000).",
      },
    },
    required: ["conversationId"],
  },
  execute(ctx, args) {
    const conversationId =
      typeof args.conversationId === "string" ? args.conversationId.trim() : "";
    if (!conversationId) {
      return { ok: false, summary: "conversationId is required.", data: null };
    }

    const aroundSeq =
      typeof args.aroundSeq === "number" && !isNaN(args.aroundSeq)
        ? Math.floor(args.aroundSeq)
        : undefined;
    const maxChars = Math.min(
      10_000,
      Math.max(
        800,
        typeof args.maxChars === "number" ? Math.floor(args.maxChars) : 5_000,
      ),
    );

    const excerpt = getConversationExcerpt(ctx.userId, conversationId, {
      aroundSeq,
      maxChars,
    });
    if (!excerpt) {
      return {
        ok: false,
        summary: `Conversation "${conversationId}" not found.`,
        data: null,
      };
    }

    return {
      ok: true,
      summary: `Read excerpt from "${excerpt.conversation.displayTitle}" (seq ${excerpt.returnedStartSeq}-${excerpt.returnedEndSeq})`,
      data: {
        conversationId: excerpt.conversation.id,
        title: excerpt.conversation.displayTitle,
        archived: excerpt.conversation.archived,
        totalMessages: excerpt.totalMessages,
        returnedStartSeq: excerpt.returnedStartSeq,
        returnedEndSeq: excerpt.returnedEndSeq,
        truncated: excerpt.truncated,
        excerptText: excerpt.excerptText,
      },
    };
  },
};
