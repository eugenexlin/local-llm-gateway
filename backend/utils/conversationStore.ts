import * as crypto from "crypto";
import * as database from "../database";
import { deleteMediaAssetsForConversation } from "./mediaStore";

export type ConversationListFilter = "active" | "archived" | "all";

export type FeedEventType =
  | "user"
  | "thinking"
  | "assistant"
  | "tool_call"
  | "image_artifact"
  | "metrics"
  | "system";

export interface ConversationMessagePayload {
  role: "user" | "assistant" | "system";
  content: string;
  thinking?: string;
  timestamp: number;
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
  }>;
  toolCalls?: Array<Record<string, unknown>>;
}

export interface ConversationEvent {
  id: string;
  conversationId: string;
  seq: number;
  type: FeedEventType;
  payload: Record<string, unknown>;
  createdAt: number;
}

export interface ConversationContextMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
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
  archived: boolean;
  archivedAt: number | null;
  pinned: boolean;
  turnCount: number;
  estimatedTokens: number;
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

function rowToSummary(row: any): ConversationSummary {
  const customTitle = row.custom_title ?? null;
  const title = row.title || "New Chat";
  return {
    id: row.id,
    title,
    customTitle,
    displayTitle: (customTitle && customTitle.trim()) || title,
    model: row.model || "",
    profileId: row.profile_id || "default",
    archived: row.archived === 1,
    archivedAt: row.archived_at ?? null,
    pinned: row.pinned === 1,
    turnCount: row.turn_count ?? 0,
    estimatedTokens: row.estimated_tokens ?? 0,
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
      msgs.push({
        role: p.role || (ev.type as "user" | "assistant" | "system"),
        content: typeof p.content === "string" ? p.content : "",
        ...(typeof p.thinking === "string" ? { thinking: p.thinking } : {}),
        timestamp: typeof p.timestamp === "number" ? p.timestamp : ev.createdAt,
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
  const createdAt = input.createdAt ?? now;
  const updatedAt = input.updatedAt ?? createdAt;

  db.prepare(
    `INSERT INTO conversations (
      id, user_id, title, custom_title, model, profile_id,
      archived, archived_at, pinned, turn_count, estimated_tokens,
      context_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, 0, 0, 0, '[]', ?, ?)`,
  ).run(id, userId, title, customTitle, model, profileId, createdAt, updatedAt);

  const row = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(id, userId);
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
     SET title = ?, custom_title = ?, model = ?, profile_id = ?,
         archived = ?, archived_at = ?, pinned = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`,
  ).run(
    title,
    customTitle,
    model,
    profileId,
    archived,
    archivedAt,
    pinned,
    now,
    id,
    userId,
  );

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
  const source = getConversation(userId, sourceId, { limit: 500 });
  if (!source) return null;

  const msgs = source.messages;
  let endIndex = -1;
  const clampedIdx = Math.min(msgs.length - 1, Math.max(0, upToIndex));
  for (let i = clampedIdx; i >= 0; i--) {
    if (msgs[i]?.role === "assistant") {
      endIndex = i;
      break;
    }
  }
  if (endIndex === -1) {
    endIndex = clampedIdx;
  }

  const forkedMessages = msgs.slice(0, endIndex + 1);
  const created = createConversation(userId, {
    title: `Fork of ${source.conversation.displayTitle}`,
    model: source.conversation.model,
    profileId: source.conversation.profileId,
  });

  syncConversationMessages(userId, created.id, {
    messages: forkedMessages,
    model: source.conversation.model,
  });

  return getConversation(userId, created.id);
}

export function revertConversation(
  userId: string,
  id: string,
  targetIndex: number,
): ConversationDetail | null {
  const detail = getConversation(userId, id, { limit: 500 });
  if (!detail) return null;

  const msgs = detail.messages;
  const clampedIdx = Math.min(msgs.length - 1, Math.max(0, targetIndex));
  let endIndex = -1;
  for (let i = clampedIdx; i >= 0; i--) {
    if (msgs[i]?.role === "user") {
      endIndex = i;
      break;
    }
  }
  if (endIndex === -1) {
    endIndex = clampedIdx;
  }

  const trimmed = msgs.slice(0, endIndex);
  syncConversationMessages(userId, id, {
    messages: trimmed,
  });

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
