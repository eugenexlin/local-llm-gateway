import * as crypto from "crypto";
import * as database from "../database";
import { deleteMediaAssetsForConversation } from "./mediaStore";
import { deleteDocumentsForConversation } from "./documentStore";
import {
  copyScratchWorkspace,
  deleteScratchWorkspace,
  touchScratchWorkspace,
} from "./scratchStore";
import { sliceEventsAndContext } from "./conversationTurns";
import {
  reindexConversationFts,
  removeConversationFromFts,
} from "./conversationSearch";

export type ConversationListFilter = "active" | "archived" | "all";

export type FeedEventType =
  | "user"
  | "thinking"
  | "assistant"
  | "tool_call"
  | "tool_result"
  | "image_artifact"
  | "artifact"
  | "metrics"
  | "system";

export type ConversationMessageBlock =
  | {
      type: "thinking";
      id: string;
      content: string;
    }
  | {
      type: "text";
      id: string;
      content: string;
    }
  | {
      type: "tool_group";
      id: string;
      toolCalls: Array<Record<string, unknown>>;
    };

export interface ConversationMessagePayload {
  role: "user" | "assistant" | "system";
  content: string;
  thinking?: string;
  blocks?: ConversationMessageBlock[];
  timestamp: number;
  turnId?: string;
  streamStartMs?: number;
  promptTokens?: number;
  promptSeconds?: number;
  completionTokens?: number;
  completionSeconds?: number;
  attachments?: Array<{
    assetId: string;
    url: string;
    mimeType: string;
    width?: number | null;
    height?: number | null;
    name?: string;
  }>;
  documents?: Array<{
    id: string;
    filename: string;
    mimeType: string;
    format: string;
    sizeBytes: number;
    estimatedTokens: number;
    downloadUrl: string;
    metadata?: Record<string, unknown>;
    previewText?: string;
  }>;
  artifacts?: Array<{
    id: string;
    filename: string;
    mimeType: string;
    format: string;
    sizeBytes: number;
    estimatedTokens: number;
    downloadUrl: string;
    metadata?: Record<string, unknown>;
    previewText?: string;
  }>;
  referencedChats?: Array<{
    id: string;
    title: string;
    archived?: boolean;
    updatedAt?: number;
    summaryText?: string | null;
  }>;
  toolCalls?: Array<Record<string, unknown>>;
}

export type ContextContentPart =
  | { type: "text"; text: string }
  | {
      type: "image_ref";
      assetId: string;
      filename?: string;
      mimeType?: string;
      width?: number | null;
      height?: number | null;
    }
  | {
      type: "document_ref";
      documentId: string;
      filename: string;
      format: string;
      estimatedTokens?: number;
    }
  | {
      type: "conversation_ref";
      conversationId: string;
      title: string;
    };

export interface ConversationEvent {
  id: string;
  conversationId: string;
  seq: number;
  type: FeedEventType;
  turnId?: string | null;
  payload: Record<string, unknown>;
  createdAt: number;
}

export interface ConversationContextMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ContextContentPart[] | null;
  turnId?: string;
  tool_calls?: unknown[];
  tool_call_id?: string;
  name?: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  customTitle: string | null;
  displayTitle: string;
  model: string;
  profileId: string;
  customInstructions: string | null;
  summaryText: string | null;
  archived: boolean;
  archivedAt: number | null;
  pinned: boolean;
  turnCount: number;
  estimatedTokens: number;
  lastPromptTokens: number;
  lastCompletionTokens: number;
  compactionCount: number;
  cachePurgePending: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ConversationDetail {
  conversation: ConversationSummary;
  messages: ConversationMessagePayload[];
  events: ConversationEvent[];
  context: ConversationContextMessage[];
  totalEvents: number;
  hasMoreBefore: boolean;
}

function generateConversationId(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const datePart = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const timePart = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const rand = crypto.randomBytes(3).toString("hex");
  return `${datePart}-${timePart}-${rand}`;
}

export function rowToSummary(row: any): ConversationSummary {
  const customTitle = row.custom_title ?? null;
  const title = row.title || "New Chat";
  return {
    id: row.id,
    title,
    customTitle,
    displayTitle: (customTitle && customTitle.trim()) || title,
    model: row.model || "",
    profileId: row.profile_id || "default",
    customInstructions: row.custom_instructions ?? null,
    summaryText: row.summary_text ?? null,
    archived: row.archived === 1,
    archivedAt: row.archived_at ?? null,
    pinned: row.pinned === 1,
    turnCount: row.turn_count ?? 0,
    estimatedTokens: row.estimated_tokens ?? 0,
    lastPromptTokens: row.last_prompt_tokens ?? 0,
    lastCompletionTokens: row.last_completion_tokens ?? 0,
    compactionCount: row.compaction_count ?? 0,
    cachePurgePending: row.cache_purge_pending === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function rowToEvent(row: any): ConversationEvent {
  let payload: Record<string, unknown> = {};
  try {
    payload = row.payload_json ? JSON.parse(row.payload_json) : {};
  } catch {
    payload = {};
  }
  return {
    id: row.id,
    conversationId: row.conversation_id,
    seq: row.seq,
    type: row.type as FeedEventType,
    turnId: row.turn_id ?? (typeof payload.turnId === "string" ? payload.turnId : null),
    payload,
    createdAt: row.created_at,
  };
}

function eventsToMessages(
  events: ConversationEvent[],
): ConversationMessagePayload[] {
  const msgs: ConversationMessagePayload[] = [];
  for (const ev of events) {
    if (ev.type === "user" || ev.type === "assistant" || ev.type === "system") {
      const p = ev.payload as Partial<ConversationMessagePayload>;
      const turnId =
        typeof p.turnId === "string"
          ? p.turnId
          : typeof ev.turnId === "string"
            ? ev.turnId
            : undefined;
      msgs.push({
        role: p.role || (ev.type as "user" | "assistant" | "system"),
        content: typeof p.content === "string" ? p.content : "",
        ...(typeof p.thinking === "string" ? { thinking: p.thinking } : {}),
        ...(Array.isArray(p.blocks) ? { blocks: p.blocks } : {}),
        timestamp: typeof p.timestamp === "number" ? p.timestamp : ev.createdAt,
        ...(turnId ? { turnId } : {}),
        ...(typeof p.streamStartMs === "number"
          ? { streamStartMs: p.streamStartMs }
          : {}),
        ...(typeof p.promptTokens === "number"
          ? { promptTokens: p.promptTokens }
          : {}),
        ...(typeof p.promptSeconds === "number"
          ? { promptSeconds: p.promptSeconds }
          : {}),
        ...(typeof p.completionTokens === "number"
          ? { completionTokens: p.completionTokens }
          : {}),
        ...(typeof p.completionSeconds === "number"
          ? { completionSeconds: p.completionSeconds }
          : {}),
        ...(Array.isArray(p.attachments) ? { attachments: p.attachments } : {}),
        ...(Array.isArray(p.documents) ? { documents: p.documents } : {}),
        ...(Array.isArray(p.artifacts) ? { artifacts: p.artifacts } : {}),
        ...(Array.isArray(p.referencedChats)
          ? { referencedChats: p.referencedChats }
          : {}),
        ...(Array.isArray(p.toolCalls) ? { toolCalls: p.toolCalls } : {}),
      });
    }
  }
  return msgs;
}

function deriveContextFromMessages(
  messages: ConversationMessagePayload[],
): ConversationContextMessage[] {
  return messages.map((m) => ({
    role: m.role,
    content: m.content,
  }));
}

function estimateTokensFromMessages(
  messages: ConversationMessagePayload[],
): number {
  let chars = 0;
  for (const m of messages) {
    chars += (m.content || "").length;
    if (m.thinking) chars += m.thinking.length;
  }
  return Math.max(0, Math.round(chars / 4));
}

export function listConversations(
  userId: string,
  options: {
    filter?: ConversationListFilter;
    q?: string;
    limit?: number;
  } = {},
): {
  conversations: ConversationSummary[];
  activeCount: number;
  archivedCount: number;
} {
  const db = database.getDb();
  if (!db) {
    return { conversations: [], activeCount: 0, archivedCount: 0 };
  }

  const countRow = db
    .prepare(
      `SELECT
        SUM(CASE WHEN archived = 0 THEN 1 ELSE 0 END) AS active_count,
        SUM(CASE WHEN archived = 1 THEN 1 ELSE 0 END) AS archived_count
       FROM conversations
       WHERE user_id = ?`,
    )
    .get(userId) as { active_count: number | null; archived_count: number | null };

  const activeCount = countRow?.active_count ?? 0;
  const archivedCount = countRow?.archived_count ?? 0;

  const filter = options.filter || "active";
  const clauses = ["c.user_id = ?"];
  const params: unknown[] = [userId];

  if (filter === "active") {
    clauses.push("c.archived = 0");
  } else if (filter === "archived") {
    clauses.push("c.archived = 1");
  }

  const search = options.q?.trim();
  if (search) {
    const likePattern = `%${search.toLowerCase()}%`;
    clauses.push(
      `(LOWER(c.title) LIKE ? OR LOWER(COALESCE(c.custom_title, '')) LIKE ? OR EXISTS (
        SELECT 1 FROM conversation_events ce
        WHERE ce.conversation_id = c.id AND LOWER(ce.payload_json) LIKE ?
      ))`,
    );
    params.push(likePattern, likePattern, likePattern);
  }

  const limit = Math.min(500, Math.max(1, options.limit ?? 200));
  params.push(limit);

  const rows = db
    .prepare(
      `SELECT c.* FROM conversations c
       WHERE ${clauses.join(" AND ")}
       ORDER BY c.pinned DESC, c.updated_at DESC
       LIMIT ?`,
    )
    .all(...params);

  return {
    conversations: rows.map(rowToSummary),
    activeCount,
    archivedCount,
  };
}

export function createConversation(
  userId: string,
  input: {
    id?: string;
    title?: string;
    customTitle?: string | null;
    model?: string;
    profileId?: string;
    customInstructions?: string | null;
    createdAt?: number;
    updatedAt?: number;
  } = {},
): ConversationSummary {
  const db = database.getDb();
  if (!db) throw new Error("Database not initialized");

  const now = Date.now();
  const id = input.id?.trim() || generateConversationId();
  const title = input.title?.trim() || "New Chat";
  const customTitle = input.customTitle ?? null;
  const model = input.model || "";
  const profileId = input.profileId || "default";
  const customInstructions = input.customInstructions?.trim() || null;
  const createdAt = input.createdAt ?? now;
  const updatedAt = input.updatedAt ?? createdAt;

  db.prepare(
    `INSERT INTO conversations (
      id, user_id, title, custom_title, model, profile_id, custom_instructions,
      archived, archived_at, pinned, turn_count, estimated_tokens,
      last_prompt_tokens, last_completion_tokens,
      context_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, 0, 0, 0, 0, 0, '[]', ?, ?)`,
  ).run(
    id,
    userId,
    title,
    customTitle,
    model,
    profileId,
    customInstructions,
    createdAt,
    updatedAt,
  );

  const row = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(id, userId);
  reindexConversationFts(id, userId);
  return rowToSummary(row);
}

export function getConversation(
  userId: string,
  id: string,
  options: { beforeSeq?: number; limit?: number } = {},
): ConversationDetail | null {
  const db = database.getDb();
  if (!db) return null;

  const convRow = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(id, userId) as any;
  if (!convRow) return null;

  const totalRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM conversation_events WHERE conversation_id = ?`,
    )
    .get(id) as { cnt: number };
  const totalEvents = totalRow?.cnt ?? 0;

  const limit = Math.min(500, Math.max(1, options.limit ?? 200));
  let eventRows: any[];
  if (options.beforeSeq !== undefined && !isNaN(options.beforeSeq)) {
    eventRows = db
      .prepare(
        `SELECT * FROM conversation_events
         WHERE conversation_id = ? AND seq < ?
         ORDER BY seq DESC
         LIMIT ?`,
      )
      .all(id, options.beforeSeq, limit);
  } else {
    eventRows = db
      .prepare(
        `SELECT * FROM conversation_events
         WHERE conversation_id = ?
         ORDER BY seq DESC
         LIMIT ?`,
      )
      .all(id, limit);
  }

  eventRows.reverse();
  const events = eventRows.map(rowToEvent);
  const earliestSeq = events.length > 0 ? events[0].seq : 0;
  let hasMoreBefore = false;
  if (earliestSeq > 0) {
    const olderRow = db
      .prepare(
        `SELECT 1 FROM conversation_events WHERE conversation_id = ? AND seq < ? LIMIT 1`,
      )
      .get(id, earliestSeq);
    hasMoreBefore = Boolean(olderRow);
  }

  let context: ConversationContextMessage[] = [];
  try {
    context = convRow.context_json ? JSON.parse(convRow.context_json) : [];
  } catch {
    context = [];
  }

  return {
    conversation: rowToSummary(convRow),
    messages: eventsToMessages(events),
    events,
    context,
    totalEvents,
    hasMoreBefore,
  };
}

export function updateConversation(
  userId: string,
  id: string,
  patch: {
    title?: string;
    customTitle?: string | null;
    model?: string;
    profileId?: string;
    customInstructions?: string | null;
    archived?: boolean;
    pinned?: boolean;
  },
): ConversationSummary | null {
  const db = database.getDb();
  if (!db) return null;

  const existing = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(id, userId) as any;
  if (!existing) return null;

  const now = Date.now();
  const title =
    patch.title !== undefined ? patch.title.trim() || "New Chat" : existing.title;
  const customTitle =
    patch.customTitle !== undefined
      ? patch.customTitle === null
        ? null
        : patch.customTitle.trim() || null
      : existing.custom_title;
  const model = patch.model !== undefined ? patch.model : existing.model;
  const profileId =
    patch.profileId !== undefined ? patch.profileId : existing.profile_id;
  const customInstructions =
    patch.customInstructions !== undefined
      ? patch.customInstructions === null
        ? null
        : patch.customInstructions.trim() || null
      : existing.custom_instructions;
  const archived =
    patch.archived !== undefined ? (patch.archived ? 1 : 0) : existing.archived;
  const archivedAt =
    patch.archived !== undefined
      ? patch.archived
        ? now
        : null
      : existing.archived_at;
  const pinned =
    patch.pinned !== undefined
      ? patch.pinned
        ? 1
        : 0
      : archived === 1
        ? 0
        : existing.pinned;

  db.prepare(
    `UPDATE conversations
     SET title = ?, custom_title = ?, model = ?, profile_id = ?, custom_instructions = ?,
         archived = ?, archived_at = ?, pinned = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`,
  ).run(
    title,
    customTitle,
    model,
    profileId,
    customInstructions,
    archived,
    archivedAt,
    pinned,
    now,
    id,
    userId,
  );

  if (
    patch.title !== undefined ||
    patch.customTitle !== undefined ||
    patch.archived !== undefined
  ) {
    reindexConversationFts(id, userId);
  }
  if (patch.archived === false) {
    touchScratchWorkspace(userId, id);
  }
  const updated = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(id, userId);
  return rowToSummary(updated);
}

export function syncConversationMessages(
  userId: string,
  id: string,
  input: {
    messages: ConversationMessagePayload[];
    context?: ConversationContextMessage[];
    title?: string;
    model?: string;
    estimatedTokens?: number;
  },
): ConversationSummary | null {
  const db = database.getDb();
  if (!db) return null;

  const existing = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(id, userId) as any;
  if (!existing) return null;

  const now = Date.now();
  const context = input.context ?? deriveContextFromMessages(input.messages);
  const estimatedTokens =
    input.estimatedTokens ?? estimateTokensFromMessages(input.messages);
  const turnCount = input.messages.filter((m) => m.role === "user").length;
  const title =
    input.title !== undefined ? input.title.trim() || existing.title : existing.title;
  const model = input.model !== undefined ? input.model : existing.model;

  const tx = db.transaction(() => {
    db.prepare(`DELETE FROM conversation_events WHERE conversation_id = ?`).run(
      id,
    );

    const insertEv = db.prepare(
      `INSERT INTO conversation_events (id, conversation_id, seq, type, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );

    input.messages.forEach((msg, idx) => {
      const evType: FeedEventType =
        msg.role === "user"
          ? "user"
          : msg.role === "system"
            ? "system"
            : "assistant";
      insertEv.run(
        `evt-${crypto.randomUUID()}`,
        id,
        idx + 1,
        evType,
        JSON.stringify(msg),
        msg.timestamp || now,
      );
    });

    db.prepare(
      `UPDATE conversations
       SET title = ?, model = ?, turn_count = ?, estimated_tokens = ?,
           context_json = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(
      title,
      model,
      turnCount,
      estimatedTokens,
      JSON.stringify(context),
      now,
      id,
      userId,
    );
  });

  tx();
  reindexConversationFts(id, userId);

  const updated = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(id, userId);
  return rowToSummary(updated);
}

export function forkConversation(
  userId: string,
  sourceId: string,
  upToIndex: number,
): ConversationDetail | null {
  const db = database.getDb();
  if (!db) return null;

  const source = getConversation(userId, sourceId, { limit: 500 });
  if (!source) return null;

  const msgEvents = source.events.filter(
    (ev) => ev.type === "user" || ev.type === "assistant" || ev.type === "system",
  );
  if (msgEvents.length === 0) {
    const emptyFork = createConversation(userId, {
      title: `Fork of ${source.conversation.displayTitle}`,
      model: source.conversation.model,
      profileId: source.conversation.profileId,
      customInstructions: source.conversation.customInstructions,
    });
    copyScratchWorkspace(userId, sourceId, emptyFork.id);
    return getConversation(userId, emptyFork.id);
  }

  let endIndex = -1;
  const clampedIdx = Math.min(msgEvents.length - 1, Math.max(0, upToIndex));
  for (let i = clampedIdx; i >= 0; i--) {
    if (msgEvents[i]?.type === "assistant") {
      endIndex = i;
      break;
    }
  }
  if (endIndex === -1) {
    endIndex = clampedIdx;
  }

  const cutSeq = msgEvents[endIndex].seq;
  const { keptEvents, keptContext } = sliceEventsAndContext(
    source.events,
    source.context,
    cutSeq,
  );

  const created = createConversation(userId, {
    title: `Fork of ${source.conversation.displayTitle}`,
    model: source.conversation.model,
    profileId: source.conversation.profileId,
    customInstructions: source.conversation.customInstructions,
  });

  const keptMessages = eventsToMessages(keptEvents);
  const turnCount = keptMessages.filter((m) => m.role === "user").length;
  const estimatedTokens = estimateTokensFromMessages(keptMessages);
  const now = Date.now();

  const tx = db.transaction(() => {
    const insertEv = db.prepare(
      `INSERT INTO conversation_events (id, conversation_id, seq, type, payload_json, created_at, turn_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    keptEvents.forEach((ev, idx) => {
      insertEv.run(
        `evt-${crypto.randomUUID()}`,
        created.id,
        idx + 1,
        ev.type,
        JSON.stringify(ev.payload),
        ev.createdAt,
        ev.turnId ?? null,
      );
    });
    db.prepare(
      `UPDATE conversations
       SET turn_count = ?, estimated_tokens = ?, context_json = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(
      turnCount,
      estimatedTokens,
      JSON.stringify(keptContext),
      now,
      created.id,
      userId,
    );
  });
  tx();
  reindexConversationFts(created.id, userId);
  copyScratchWorkspace(userId, sourceId, created.id);

  return getConversation(userId, created.id);
}

export function revertConversation(
  userId: string,
  id: string,
  targetIndex: number,
): ConversationDetail | null {
  const db = database.getDb();
  if (!db) return null;

  const detail = getConversation(userId, id, { limit: 500 });
  if (!detail) return null;

  const msgEvents = detail.events.filter(
    (ev) => ev.type === "user" || ev.type === "assistant" || ev.type === "system",
  );
  if (msgEvents.length === 0) {
    return detail;
  }

  const clampedIdx = Math.min(msgEvents.length - 1, Math.max(0, targetIndex));
  let endIndex = -1;
  for (let i = clampedIdx; i >= 0; i--) {
    if (msgEvents[i]?.type === "user") {
      endIndex = i;
      break;
    }
  }
  if (endIndex === -1) {
    endIndex = clampedIdx;
  }

  const cutSeq = endIndex > 0 ? msgEvents[endIndex - 1].seq : 0;
  const { keptEvents, keptContext } = sliceEventsAndContext(
    detail.events,
    detail.context,
    cutSeq,
  );
  const keptMessages = eventsToMessages(keptEvents);
  const turnCount = keptMessages.filter((m) => m.role === "user").length;
  const estimatedTokens = estimateTokensFromMessages(keptMessages);
  const now = Date.now();

  const tx = db.transaction(() => {
    db.prepare(
      `DELETE FROM conversation_events WHERE conversation_id = ? AND seq > ?`,
    ).run(id, cutSeq);
    db.prepare(
      `UPDATE conversations
       SET turn_count = ?, estimated_tokens = ?,
           last_prompt_tokens = 0, last_completion_tokens = 0,
           context_json = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(
      turnCount,
      estimatedTokens,
      JSON.stringify(keptContext),
      now,
      id,
      userId,
    );
  });
  tx();
  reindexConversationFts(id, userId);

  return getConversation(userId, id);
}

export function deleteConversationPermanently(
  userId: string,
  id: string,
): { deleted: boolean; deletedMediaCount: number } {
  const db = database.getDb();
  if (!db) return { deleted: false, deletedMediaCount: 0 };

  const existing = db
    .prepare(`SELECT id FROM conversations WHERE id = ? AND user_id = ?`)
    .get(id, userId);
  if (!existing) {
    return { deleted: false, deletedMediaCount: 0 };
  }

  const deletedMediaCount = deleteMediaAssetsForConversation(id, userId);
  deleteDocumentsForConversation(id, userId);
  deleteScratchWorkspace(userId, id);
  removeConversationFromFts(id);
  const res = db
    .prepare(`DELETE FROM conversations WHERE id = ? AND user_id = ?`)
    .run(id, userId);

  return { deleted: res.changes > 0, deletedMediaCount };
}

export function importLegacyConversations(
  userId: string,
  items: Array<{
    id?: string;
    title?: string;
    messages?: ConversationMessagePayload[];
    createdAt?: number;
    updatedAt?: number;
    model?: string;
  }>,
): { imported: number; skipped: number } {
  const db = database.getDb();
  if (!db) throw new Error("Database not initialized");

  let imported = 0;
  let skipped = 0;

  for (const item of items) {
    if (!item || !Array.isArray(item.messages)) {
      skipped++;
      continue;
    }
    const rawId =
      typeof item.id === "string" && item.id.trim().length > 0
        ? `legacy-${item.id.trim().slice(0, 64)}`
        : generateConversationId();

    const exists = db
      .prepare(`SELECT id FROM conversations WHERE id = ?`)
      .get(rawId);
    if (exists) {
      skipped++;
      continue;
    }

    const createdAt =
      typeof item.createdAt === "number" && item.createdAt > 0
        ? item.createdAt
        : Date.now();
    const updatedAt =
      typeof item.updatedAt === "number" && item.updatedAt > 0
        ? item.updatedAt
        : createdAt;

    createConversation(userId, {
      id: rawId,
      title: item.title || "Imported Chat",
      model: item.model || "",
      createdAt,
      updatedAt,
    });

    syncConversationMessages(userId, rawId, {
      messages: item.messages,
      title: item.title || "Imported Chat",
      model: item.model || "",
    });

    // Preserve original updatedAt timestamp for clean chronological ordering
    db.prepare(
      `UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
    ).run(createdAt, updatedAt, rawId, userId);

    imported++;
  }

  return { imported, skipped };
}
