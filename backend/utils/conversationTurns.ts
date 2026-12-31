import * as crypto from "crypto";
import * as database from "../database";
import {
  ContextContentPart,
  ConversationContextMessage,
  ConversationEvent,
  ConversationMessageBlock,
  ConversationMessagePayload,
  ConversationSummary,
  rowToSummary,
} from "./conversationStore";
import {
  buildInitialSystemPrompt,
  deriveConversationTitle,
  getHarnessProfile,
} from "./systemPrompts";
import {
  listRecentConversationDigests,
  reindexConversationFts,
} from "./conversationSearch";
import { getMemoriesForPromptSnapshot } from "./memoryStore";

export interface PreparedTurnContext {
  conversation: ConversationSummary;
  pinnedContext: ConversationContextMessage[];
  contextForTurn: ConversationContextMessage[];
  upstreamMessages: Array<Record<string, unknown>>;
  effectiveProfileId: string;
  effectiveCustomInstructions: string | null;
}

export function buildUserContextContent(
  userText: string,
  attachments?: ConversationMessagePayload["attachments"],
  documents?: ConversationMessagePayload["documents"],
  referencedChats?: ConversationMessagePayload["referencedChats"],
): string | ContextContentPart[] {
  const hasImages = Boolean(attachments && attachments.length > 0);
  const hasDocs = Boolean(documents && documents.length > 0);
  const hasRefs = Boolean(referencedChats && referencedChats.length > 0);
  if (!hasImages && !hasDocs && !hasRefs) {
    return userText;
  }
  const parts: ContextContentPart[] = [];
  const trimmed = userText.trim();
  if (trimmed) {
    parts.push({ type: "text", text: trimmed });
  }
  for (const ref of referencedChats || []) {
    parts.push({
      type: "conversation_ref",
      conversationId: ref.id,
      title: ref.title,
    });
  }
  for (const doc of documents || []) {
    parts.push({
      type: "document_ref",
      documentId: doc.id,
      filename: doc.filename,
      format: doc.format,
      estimatedTokens: doc.estimatedTokens,
    });
  }
  for (const att of attachments || []) {
    parts.push({
      type: "image_ref",
      assetId: att.assetId,
      ...(att.name ? { filename: att.name } : {}),
      mimeType: att.mimeType,
      width: att.width ?? null,
      height: att.height ?? null,
    });
  }
  return parts;
}

export interface AppendTurnInput {
  turnId?: string;
  userContent: string;
  userTimestamp: number;
  attachments?: ConversationMessagePayload["attachments"];
  documents?: ConversationMessagePayload["documents"];
  referencedChats?: ConversationMessagePayload["referencedChats"];
  assistantContent: string;
  assistantThinking?: string;
  assistantBlocks?: ConversationMessageBlock[];
  assistantTimestamp: number;
  assistantAttachments?: ConversationMessagePayload["attachments"];
  artifacts?: ConversationMessagePayload["artifacts"];
  toolCalls?: Array<Record<string, unknown>>;
  clearCachePurgePending?: boolean;
  /** Optional intermediate tool_call + tool result context entries from multi-round execution. */
  intermediateContextMessages?: ConversationContextMessage[];
  streamStartMs?: number;
  promptTokens?: number;
  promptSeconds?: number;
  completionTokens?: number;
  completionSeconds?: number;
  includeReasoningInContext?: boolean;
  model?: string;
  profileId?: string;
  customInstructions?: string | null;
  pinnedContext: ConversationContextMessage[];
}

export interface AppendTurnResult {
  conversation: ConversationSummary;
  turnId: string;
  userMessage: ConversationMessagePayload;
  assistantMessage: ConversationMessagePayload;
}

export function parseContextJson(
  raw: string | null | undefined,
): ConversationContextMessage[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Convert stored context entries into clean OpenAI Chat Completions messages,
 * stripping internal harness fields such as turnId.
 */
export function toUpstreamMessages(
  context: ConversationContextMessage[],
): Array<Record<string, unknown>> {
  return context.map((msg) => {
    const out: Record<string, unknown> = {
      role: msg.role,
      content: msg.content,
    };
    if (msg.tool_calls !== undefined) out.tool_calls = msg.tool_calls;
    if (msg.tool_call_id !== undefined) out.tool_call_id = msg.tool_call_id;
    if (msg.name !== undefined) out.name = msg.name;
    return out;
  });
}

/**
 * Prepare the upstream prompt for a turn while guaranteeing prefix immutability:
 * if context[0] is already a system message, it is preserved byte-for-byte so
 * upstream prefix KV caches (e.g. flex-rocm-inference) hit across turns.
 */
export function prepareTurnContext(
  userId: string,
  conversationId: string,
  options: {
    userContent: string;
    attachments?: ConversationMessagePayload["attachments"];
    documents?: ConversationMessagePayload["documents"];
    referencedChats?: ConversationMessagePayload["referencedChats"];
    includeMemories?: boolean;
    includeRecentMemory?: boolean;
    profileId?: string;
    customInstructions?: string | null;
  },
): PreparedTurnContext | null {
  const db = database.getDb();
  if (!db) return null;

  const row = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(conversationId, userId) as any;
  if (!row) return null;

  const summary = rowToSummary(row);
  const existingContext = parseContextJson(row.context_json);

  const effectiveProfileId = getHarnessProfile(
    options.profileId ?? row.profile_id,
  ).id;
  const effectiveCustomInstructions =
    options.customInstructions !== undefined
      ? options.customInstructions?.trim() || null
      : (row.custom_instructions ?? null);

  let pinnedContext: ConversationContextMessage[];
  if (existingContext.length > 0 && existingContext[0]?.role === "system") {
    // Prefix already pinned — keep context[0] byte-for-byte immutable.
    pinnedContext = existingContext;
  } else {
    const savedMemories =
      options.includeMemories !== false
        ? getMemoriesForPromptSnapshot(userId, 25)
        : undefined;
    const recentDigests = options.includeRecentMemory
      ? listRecentConversationDigests(userId, {
          excludeConversationId: conversationId,
          limit: 5,
          includeArchived: true,
        })
      : undefined;
    const systemPrompt = buildInitialSystemPrompt({
      profileId: effectiveProfileId,
      customInstructions: effectiveCustomInstructions,
      createdAtMs: row.created_at || Date.now(),
      savedMemories,
      recentDigests,
    });
    pinnedContext = [
      { role: "system", content: systemPrompt },
      ...existingContext,
    ];
  }

  const userContextContent = buildUserContextContent(
    options.userContent,
    options.attachments,
    options.documents,
    options.referencedChats,
  );
  const contextForTurn: ConversationContextMessage[] = [
    ...pinnedContext,
    { role: "user", content: userContextContent },
  ];
  const upstreamMessages = toUpstreamMessages(contextForTurn);

  return {
    conversation: summary,
    pinnedContext,
    contextForTurn,
    upstreamMessages,
    effectiveProfileId,
    effectiveCustomInstructions,
  };
}

/**
 * Atomically append a completed (or cancelled/errored) turn to conversation_events
 * and conversations.context_json without overwriting prior non-message events
 * (such as image_artifact, tool_call, or compaction markers).
 */
export function appendCompletedTurn(
  userId: string,
  conversationId: string,
  input: AppendTurnInput,
): AppendTurnResult | null {
  const db = database.getDb();
  if (!db) return null;

  const existing = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(conversationId, userId) as any;
  if (!existing) return null;

  const now = Date.now();
  const turnId = input.turnId || `turn-${crypto.randomUUID()}`;

  const userMessage: ConversationMessagePayload = {
    role: "user",
    content: input.userContent,
    timestamp: input.userTimestamp,
    turnId,
    ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    ...(input.documents?.length ? { documents: input.documents } : {}),
    ...(input.referencedChats?.length
      ? { referencedChats: input.referencedChats }
      : {}),
  };

  const assistantMessage: ConversationMessagePayload = {
    role: "assistant",
    content: input.assistantContent,
    ...(input.assistantThinking ? { thinking: input.assistantThinking } : {}),
    ...(input.assistantBlocks?.length ? { blocks: input.assistantBlocks } : {}),
    timestamp: input.assistantTimestamp,
    turnId,
    ...(input.assistantAttachments?.length
      ? { attachments: input.assistantAttachments }
      : {}),
    ...(input.artifacts?.length ? { artifacts: input.artifacts } : {}),
    ...(input.toolCalls?.length ? { toolCalls: input.toolCalls } : {}),
    ...(typeof input.streamStartMs === "number"
      ? { streamStartMs: input.streamStartMs }
      : {}),
    ...(typeof input.promptTokens === "number"
      ? { promptTokens: input.promptTokens }
      : {}),
    ...(typeof input.promptSeconds === "number"
      ? { promptSeconds: input.promptSeconds }
      : {}),
    ...(typeof input.completionTokens === "number"
      ? { completionTokens: input.completionTokens }
      : {}),
    ...(typeof input.completionSeconds === "number"
      ? { completionSeconds: input.completionSeconds }
      : {}),
  };

  const assistantContextContent =
    input.includeReasoningInContext && input.assistantThinking
      ? `<think>${input.assistantThinking}</think>${input.assistantContent}`
      : input.assistantContent;

  const userContextContent = buildUserContextContent(
    input.userContent,
    input.attachments,
    input.documents,
    input.referencedChats,
  );

  const intermediateWithTurn = (input.intermediateContextMessages || []).map(
    (m) => ({ ...m, turnId }),
  );

  const nextContext: ConversationContextMessage[] = [
    ...input.pinnedContext,
    { role: "user", content: userContextContent, turnId },
    ...intermediateWithTurn,
    { role: "assistant", content: assistantContextContent, turnId },
  ];

  const hasRealUsage =
    (input.promptTokens ?? 0) > 0 || (input.completionTokens ?? 0) > 0;
  const lastPromptTokens = hasRealUsage
    ? Math.max(0, input.promptTokens ?? 0)
    : (existing.last_prompt_tokens ?? 0);
  const lastCompletionTokens = hasRealUsage
    ? Math.max(0, input.completionTokens ?? 0)
    : (existing.last_completion_tokens ?? 0);

  const deltaChars =
    input.userContent.length +
    input.assistantContent.length +
    (input.includeReasoningInContext && input.assistantThinking
      ? input.assistantThinking.length
      : 0);
  const estimatedTokens = hasRealUsage
    ? lastPromptTokens + lastCompletionTokens
    : Math.max(0, (existing.estimated_tokens ?? 0) + Math.round(deltaChars / 4));

  const shouldAutoTitle =
    !existing.custom_title &&
    existing.title === "New Chat" &&
    (existing.turn_count ?? 0) === 0;
  const derivedTitle = deriveConversationTitle(input.userContent);
  const nextTitle = shouldAutoTitle
    ? derivedTitle === "New Chat" && input.documents?.length
      ? deriveConversationTitle(input.documents[0].filename)
      : derivedTitle === "New Chat" && input.attachments?.length
        ? "Image Analysis"
        : derivedTitle
    : existing.title;

  const nextModel = input.model !== undefined ? input.model : existing.model;
  const nextProfileId =
    input.profileId !== undefined ? input.profileId : existing.profile_id;
  const nextCustomInstructions =
    input.customInstructions !== undefined
      ? input.customInstructions
      : existing.custom_instructions;
  const nextTurnCount = (existing.turn_count ?? 0) + 1;

  const tx = db.transaction(() => {
    const seqRow = db
      .prepare(
        `SELECT MAX(seq) AS max_seq FROM conversation_events WHERE conversation_id = ?`,
      )
      .get(conversationId) as { max_seq: number | null } | undefined;
    const baseSeq = seqRow?.max_seq ?? 0;

    const insertEv = db.prepare(
      `INSERT INTO conversation_events (id, conversation_id, seq, type, payload_json, created_at, turn_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );

    insertEv.run(
      `evt-${crypto.randomUUID()}`,
      conversationId,
      baseSeq + 1,
      "user",
      JSON.stringify(userMessage),
      input.userTimestamp || now,
      turnId,
    );

    insertEv.run(
      `evt-${crypto.randomUUID()}`,
      conversationId,
      baseSeq + 2,
      "assistant",
      JSON.stringify(assistantMessage),
      input.assistantTimestamp || now,
      turnId,
    );

    db.prepare(
      `UPDATE conversations
       SET title = ?, model = ?, profile_id = ?, custom_instructions = ?,
           archived = 0, archived_at = NULL,
           turn_count = ?, estimated_tokens = ?,
           last_prompt_tokens = ?, last_completion_tokens = ?,
           cache_purge_pending = CASE WHEN ? = 1 THEN 0 ELSE cache_purge_pending END,
           context_json = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(
      nextTitle,
      nextModel,
      nextProfileId,
      nextCustomInstructions,
      nextTurnCount,
      estimatedTokens,
      lastPromptTokens,
      lastCompletionTokens,
      input.clearCachePurgePending ? 1 : 0,
      JSON.stringify(nextContext),
      now,
      conversationId,
      userId,
    );
  });

  tx();
  reindexConversationFts(conversationId, userId);

  const updated = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(conversationId, userId);

  return {
    conversation: rowToSummary(updated),
    turnId,
    userMessage,
    assistantMessage,
  };
}

/**
 * Slice a conversation's events and context_json cleanly at an event sequence
 * boundary, preserving non-message events before the cut and keeping any pinned
 * leading system message in context_json.
 */
export function sliceEventsAndContext(
  events: ConversationEvent[],
  context: ConversationContextMessage[],
  cutSeq: number,
): {
  keptEvents: ConversationEvent[];
  keptContext: ConversationContextMessage[];
} {
  const keptEvents = events.filter((ev) => ev.seq <= cutSeq);

  // Separate leading pinned system message(s) from turn entries
  let prefixEnd = 0;
  while (prefixEnd < context.length && context[prefixEnd]?.role === "system") {
    prefixEnd++;
  }
  const systemPrefix = context.slice(0, prefixEnd);
  const turnEntries = context.slice(prefixEnd);

  const keptTurnIds = new Set<string>();
  let keptNonSystemMsgCount = 0;
  for (const ev of keptEvents) {
    if (ev.turnId) keptTurnIds.add(ev.turnId);
    if (ev.type === "user" || ev.type === "assistant") {
      keptNonSystemMsgCount++;
    }
  }

  let keptTurnEntries: ConversationContextMessage[];
  const hasTurnIds = turnEntries.some((entry) => Boolean(entry.turnId));
  if (hasTurnIds) {
    let legacyCounter = 0;
    keptTurnEntries = turnEntries.filter((entry) => {
      if (entry.turnId) {
        return keptTurnIds.has(entry.turnId);
      }
      legacyCounter++;
      return legacyCounter <= keptNonSystemMsgCount;
    });
  } else {
    keptTurnEntries = turnEntries.slice(0, keptNonSystemMsgCount);
  }

  return {
    keptEvents,
    keptContext: [...systemPrefix, ...keptTurnEntries],
  };
}
