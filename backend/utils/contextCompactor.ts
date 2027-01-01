import * as crypto from "crypto";
import * as database from "../database";
import {
  ContextContentPart,
  ConversationContextMessage,
  ConversationMessagePayload,
  ConversationSummary,
  rowToSummary,
} from "./conversationStore";
import { parseContextJson } from "./conversationTurns";
import { listScratchFiles } from "./scratchStore";

export const DEFAULT_UNKNOWN_CONTEXT_LENGTH =
  Math.max(4096, parseInt(process.env.DEFAULT_CONTEXT_LENGTH || "32768", 10) || 32768);
const AUTO_COMPACT_THRESHOLD = 0.82;
const TOOL_SCHEMA_OVERHEAD_TOKENS = 1200;

export interface ContextBudgetSnapshot {
  contextLength: number;
  reservedOutputTokens: number;
  toolOverheadTokens: number;
  usablePromptBudget: number;
  estimatedUsedTokens: number;
  utilizationRatio: number;
  shouldAutoCompact: boolean;
}

export interface CompactionResult {
  compacted: boolean;
  reason?: string;
  conversation: ConversationSummary;
  droppedMessagesCount: number;
  keptMessagesCount: number;
  beforeTokens: number;
  afterTokens: number;
  markerMessage?: ConversationMessagePayload;
}

export interface ResetContextResult {
  reset: boolean;
  conversation: ConversationSummary;
  markerMessage: ConversationMessagePayload;
}

function extractTextFromContextContent(
  content: ConversationContextMessage["content"],
): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (part.type === "text") return part.text;
      if (part.type === "image_ref") {
        return `[Image: ${part.filename || part.assetId}]`;
      }
      if (part.type === "document_ref") {
        return `[Document: ${part.filename} (${part.documentId})]`;
      }
      if (part.type === "conversation_ref") {
        return `[Referenced chat: ${part.title} (${part.conversationId})]`;
      }
      return "";
    })
    .filter(Boolean)
    .join(" ");
}

export function estimateContextTokens(
  context: ConversationContextMessage[],
): number {
  let total = 0;
  for (const msg of context) {
    if (typeof msg.content === "string") {
      total += Math.ceil(msg.content.length / 3.5);
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (part.type === "text") {
          total += Math.ceil(part.text.length / 3.5);
        } else if (part.type === "image_ref") {
          total += 512;
        } else if (part.type === "document_ref") {
          total += Math.min(8000, part.estimatedTokens || 500);
        } else if (part.type === "conversation_ref") {
          total += 900;
        }
      }
    }
    if (Array.isArray(msg.tool_calls)) {
      total += Math.ceil(JSON.stringify(msg.tool_calls).length / 3.5);
    }
    total += 6; // per-message role/framing overhead
  }
  return Math.max(0, total);
}

/**
 * Compute real token budgeting using discovered upstream contextLength
 * (falling back to a conservative configurable default) and real last
 * upstream prompt+completion token counts when available.
 */
export function computeContextBudget(input: {
  contextLength?: number | null;
  lastPromptTokens?: number;
  lastCompletionTokens?: number;
  context: ConversationContextMessage[];
  pendingDeltaTokens?: number;
}): ContextBudgetSnapshot {
  const contextLength =
    input.contextLength && input.contextLength > 0
      ? input.contextLength
      : DEFAULT_UNKNOWN_CONTEXT_LENGTH;

  const reservedOutputTokens = Math.min(
    8192,
    Math.max(1024, Math.floor(contextLength * 0.15)),
  );
  const toolOverheadTokens = Math.min(
    TOOL_SCHEMA_OVERHEAD_TOKENS,
    Math.floor(contextLength * 0.1),
  );
  const usablePromptBudget = Math.max(
    1024,
    contextLength - reservedOutputTokens - toolOverheadTokens,
  );

  const realBaseline =
    (input.lastPromptTokens || 0) + (input.lastCompletionTokens || 0);
  const structuralEstimate = estimateContextTokens(input.context);
  const estimatedUsedTokens =
    (realBaseline > 0 ? Math.max(realBaseline, Math.round(structuralEstimate * 0.6)) : structuralEstimate) +
    Math.max(0, input.pendingDeltaTokens || 0);

  const utilizationRatio = estimatedUsedTokens / usablePromptBudget;

  // Group non-system messages into logical turns to see if there is anything worth compacting
  const nonSystemCount = input.context.filter((m) => m.role !== "system").length;
  const shouldAutoCompact =
    utilizationRatio >= AUTO_COMPACT_THRESHOLD && nonSystemCount >= 6;

  return {
    contextLength,
    reservedOutputTokens,
    toolOverheadTokens,
    usablePromptBudget,
    estimatedUsedTokens,
    utilizationRatio,
    shouldAutoCompact,
  };
}

/**
 * Group non-system context entries into atomic turn blocks starting at each
 * `role === "user"` message so compaction never orphans an `assistant(tool_calls)`
 * message from its matching `role: "tool"` responses.
 */
function groupIntoTurnBlocks(
  entries: ConversationContextMessage[],
): ConversationContextMessage[][] {
  const blocks: ConversationContextMessage[][] = [];
  let current: ConversationContextMessage[] = [];

  for (const msg of entries) {
    if (msg.role === "user" && current.length > 0) {
      blocks.push(current);
      current = [msg];
    } else {
      current.push(msg);
    }
  }
  if (current.length > 0) {
    blocks.push(current);
  }
  return blocks;
}

function summarizeDroppedBlocks(blocks: ConversationContextMessage[][]): string {
  const lines: string[] = [
    `[Compacted conversation summary — ${blocks.length} earlier turn${blocks.length === 1 ? "" : "s"} condensed to save context space]`,
  ];

  const referencedFiles = new Set<string>();
  const maxTurnBullets = 16;
  let bulletCount = 0;

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    const userMsg = block.find((m) => m.role === "user");
    const finalAssistant = [...block]
      .reverse()
      .find((m) => m.role === "assistant" && extractTextFromContextContent(m.content).trim().length > 0);

    // Collect referenced docs/images/artifacts so the model retains IDs
    for (const m of block) {
      if (Array.isArray(m.content)) {
        for (const p of m.content as ContextContentPart[]) {
          if (p.type === "document_ref") {
            referencedFiles.add(`Document ${p.filename} (id=${p.documentId})`);
          } else if (p.type === "image_ref") {
            referencedFiles.add(`Image ${p.filename || p.assetId} (id=${p.assetId})`);
          } else if (p.type === "conversation_ref") {
            referencedFiles.add(`Past chat "${p.title}" (id=${p.conversationId})`);
          }
        }
      }
    }

    if (bulletCount < maxTurnBullets) {
      const userSnippet = userMsg
        ? extractTextFromContextContent(userMsg.content).replace(/\s+/g, " ").trim().slice(0, 140)
        : "";
      const assistantSnippet = finalAssistant
        ? extractTextFromContextContent(finalAssistant.content).replace(/\s+/g, " ").trim().slice(0, 180)
        : "";

      if (userSnippet || assistantSnippet) {
        const parts: string[] = [];
        if (userSnippet) parts.push(`User: ${userSnippet}`);
        if (assistantSnippet) parts.push(`Assistant: ${assistantSnippet}`);
        lines.push(`${bulletCount + 1}. ${parts.join(" -> ")}`);
        bulletCount++;
      }
    }
  }

  if (blocks.length > maxTurnBullets) {
    lines.push(`... (${blocks.length - maxTurnBullets} additional earlier turns omitted)`);
  }

  if (referencedFiles.size > 0) {
    lines.push(
      `Referenced items from compacted turns: ${Array.from(referencedFiles).slice(0, 12).join("; ")}`,
    );
  }

  return lines.join("\n");
}

/**
 * Two-track deterministic context compaction:
 * - Preserves the full UI feed in `conversation_events` and appends a visible
 *   `system` compaction marker.
 * - Rewrites `conversations.context_json`, keeping `context[0]` (pinned system
 *   prefix), Turn 1 (original goal/attachments), and the last `keepRecentTurns`
 *   turns verbatim while condensing the middle turns into a structured digest.
 * - Flags `cache_purge_pending = 1` so the next upstream request purges stale KV.
 */
export function compactConversationContext(
  userId: string,
  conversationId: string,
  options: {
    keepRecentTurns?: number;
    preserveFirstTurn?: boolean;
    reason?: "manual" | "auto";
  } = {},
): CompactionResult | null {
  const db = database.getDb();
  if (!db) return null;

  const row = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(conversationId, userId) as any;
  if (!row) return null;

  const context = parseContextJson(row.context_json);
  const beforeTokens =
    (row.last_prompt_tokens || 0) + (row.last_completion_tokens || 0) ||
    estimateContextTokens(context);

  let prefixEnd = 0;
  while (prefixEnd < context.length && context[prefixEnd]?.role === "system") {
    prefixEnd++;
  }
  const systemPrefix = context.slice(0, prefixEnd);
  const turnBlocks = groupIntoTurnBlocks(context.slice(prefixEnd));

  const keepRecentTurns = Math.max(1, Math.min(8, options.keepRecentTurns ?? 2));
  const preserveFirstTurn = options.preserveFirstTurn !== false;

  const minBlocksRequired = preserveFirstTurn
    ? keepRecentTurns + 2
    : keepRecentTurns + 1;

  if (turnBlocks.length < minBlocksRequired) {
    return {
      compacted: false,
      reason: "Conversation does not have enough turns to compact yet.",
      conversation: rowToSummary(row),
      droppedMessagesCount: 0,
      keptMessagesCount: context.length,
      beforeTokens,
      afterTokens: beforeTokens,
    };
  }

  const headBlocks = preserveFirstTurn ? [turnBlocks[0]] : [];
  const middleStart = preserveFirstTurn ? 1 : 0;
  const tailStart = Math.max(middleStart, turnBlocks.length - keepRecentTurns);
  const middleBlocks = turnBlocks.slice(middleStart, tailStart);
  const tailBlocks = turnBlocks.slice(tailStart);

  if (middleBlocks.length === 0) {
    return {
      compacted: false,
      reason: "No middle turns available to compact.",
      conversation: rowToSummary(row),
      droppedMessagesCount: 0,
      keptMessagesCount: context.length,
      beforeTokens,
      afterTokens: beforeTokens,
    };
  }

  let digestText = summarizeDroppedBlocks(middleBlocks);
  const scratchFiles = listScratchFiles(userId, conversationId);
  if (scratchFiles.length > 0) {
    const fileList = scratchFiles
      .slice(0, 25)
      .map((f) => `${f.path} (${f.sizeBytes} B)`)
      .join(", ");
    const overflow =
      scratchFiles.length > 25
        ? ` (+${scratchFiles.length - 25} more)`
        : "";
    digestText += `\nActive private workspace files on disk (survive compaction; inspect with workspace_read): ${fileList}${overflow}`;
  }
  const compactedSummaryPair: ConversationContextMessage[] = [
    { role: "user", content: digestText },
    {
      role: "assistant",
      content:
        "Understood. I have the summary of our earlier turns and will continue from the recent messages.",
    },
  ];

  // Replace raw image_ref entries in Turn 1 (if preserved) with lightweight text notes
  // so Turn 1 doesn't re-send old images after compaction.
  const sanitizedHead = headBlocks.flat().map((m) => {
    if (!Array.isArray(m.content)) return m;
    const mapped = m.content.map((p) =>
      p.type === "image_ref"
        ? ({
            type: "text",
            text: `[Earlier attached image: ${p.filename || p.assetId}]`,
          } as ContextContentPart)
        : p,
    );
    return { ...m, content: mapped };
  });

  const nextContext: ConversationContextMessage[] = [
    ...systemPrefix,
    ...sanitizedHead,
    ...compactedSummaryPair,
    ...tailBlocks.flat(),
  ];

  const droppedMessagesCount = middleBlocks.reduce((acc, b) => acc + b.length, 0);
  const afterTokens = estimateContextTokens(nextContext);
  const now = Date.now();
  const reasonLabel =
    options.reason === "auto" ? "Auto-compacted" : "Compacted";
  const markerText = `${reasonLabel} context: condensed ${middleBlocks.length} earlier turn${middleBlocks.length === 1 ? "" : "s"} (${droppedMessagesCount} context messages) into a summary while keeping ${preserveFirstTurn ? "Turn 1 and " : ""}the last ${tailBlocks.length} turn${tailBlocks.length === 1 ? "" : "s"}. Full history remains visible above.`;

  const markerMessage: ConversationMessagePayload = {
    role: "system",
    content: markerText,
    timestamp: now,
  };

  const tx = db.transaction(() => {
    const seqRow = db
      .prepare(
        `SELECT MAX(seq) AS max_seq FROM conversation_events WHERE conversation_id = ?`,
      )
      .get(conversationId) as { max_seq: number | null } | undefined;
    const nextSeq = (seqRow?.max_seq ?? 0) + 1;

    db.prepare(
      `INSERT INTO conversation_events (id, conversation_id, seq, type, payload_json, created_at, turn_id)
       VALUES (?, ?, ?, 'system', ?, ?, NULL)`,
    ).run(
      `evt-${crypto.randomUUID()}`,
      conversationId,
      nextSeq,
      JSON.stringify(markerMessage),
      now,
    );

    db.prepare(
      `UPDATE conversations
       SET context_json = ?,
           estimated_tokens = ?,
           last_prompt_tokens = 0,
           last_completion_tokens = 0,
           compaction_count = COALESCE(compaction_count, 0) + 1,
           cache_purge_pending = 1,
           updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(
      JSON.stringify(nextContext),
      afterTokens,
      now,
      conversationId,
      userId,
    );
  });

  tx();

  const updated = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(conversationId, userId);

  return {
    compacted: true,
    conversation: rowToSummary(updated),
    droppedMessagesCount,
    keptMessagesCount: nextContext.length,
    beforeTokens,
    afterTokens,
    markerMessage,
  };
}

/**
 * Reset the model's LLM context snapshot (`context_json = []`) while keeping
 * the complete UI feed intact and appending a visible reset divider event.
 */
export function resetConversationContext(
  userId: string,
  conversationId: string,
): ResetContextResult | null {
  const db = database.getDb();
  if (!db) return null;

  const row = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(conversationId, userId) as any;
  if (!row) return null;

  const now = Date.now();
  const markerMessage: ConversationMessagePayload = {
    role: "system",
    content:
      "Context reset: the assistant will start with a fresh context window on the next message while earlier messages remain visible above.",
    timestamp: now,
  };

  const tx = db.transaction(() => {
    const seqRow = db
      .prepare(
        `SELECT MAX(seq) AS max_seq FROM conversation_events WHERE conversation_id = ?`,
      )
      .get(conversationId) as { max_seq: number | null } | undefined;
    const nextSeq = (seqRow?.max_seq ?? 0) + 1;

    db.prepare(
      `INSERT INTO conversation_events (id, conversation_id, seq, type, payload_json, created_at, turn_id)
       VALUES (?, ?, ?, 'system', ?, ?, NULL)`,
    ).run(
      `evt-${crypto.randomUUID()}`,
      conversationId,
      nextSeq,
      JSON.stringify(markerMessage),
      now,
    );

    db.prepare(
      `UPDATE conversations
       SET context_json = '[]',
           estimated_tokens = 0,
           last_prompt_tokens = 0,
           last_completion_tokens = 0,
           cache_purge_pending = 1,
           updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(now, conversationId, userId);
  });

  tx();

  const updated = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(conversationId, userId);

  return {
    reset: true,
    conversation: rowToSummary(updated),
    markerMessage,
  };
}
