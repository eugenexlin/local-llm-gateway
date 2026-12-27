import * as crypto from "crypto";
import * as database from "../database";

export type MemoryCategory = "preference" | "fact" | "project" | "decision";

const VALID_CATEGORIES = new Set<MemoryCategory>([
  "preference",
  "fact",
  "project",
  "decision",
]);

const MAX_MEMORY_CONTENT_CHARS = 2000;
const MAX_SNAPSHOT_TOTAL_CHARS = 3200;

export interface UserMemoryRecord {
  id: string;
  userId: string;
  category: MemoryCategory;
  content: string;
  pinned: boolean;
  sourceConversationId: string | null;
  sourceConversationTitle: string | null;
  createdAt: number;
  updatedAt: number;
}

export function normalizeMemoryCategory(raw?: string | null): MemoryCategory {
  const lower = (raw || "").trim().toLowerCase();
  if (VALID_CATEGORIES.has(lower as MemoryCategory)) {
    return lower as MemoryCategory;
  }
  return "fact";
}

function rowToMemory(row: any): UserMemoryRecord {
  const sourceTitle =
    row.source_custom_title && String(row.source_custom_title).trim()
      ? String(row.source_custom_title).trim()
      : row.source_title || null;
  return {
    id: row.id,
    userId: row.user_id,
    category: normalizeMemoryCategory(row.category),
    content: row.content,
    pinned: row.pinned === 1,
    sourceConversationId: row.source_conversation_id ?? null,
    sourceConversationTitle: sourceTitle,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listUserMemories(
  userId: string,
  options: {
    category?: MemoryCategory;
    pinnedOnly?: boolean;
    q?: string;
    limit?: number;
  } = {},
): UserMemoryRecord[] {
  const db = database.getDb();
  if (!db) return [];

  const clauses = ["m.user_id = ?"];
  const params: unknown[] = [userId];

  if (options.category && VALID_CATEGORIES.has(options.category)) {
    clauses.push("m.category = ?");
    params.push(options.category);
  }
  if (options.pinnedOnly) {
    clauses.push("m.pinned = 1");
  }
  const search = options.q?.trim();
  if (search) {
    clauses.push("LOWER(m.content) LIKE ?");
    params.push(`%${search.toLowerCase()}%`);
  }

  const limit = Math.min(200, Math.max(1, options.limit ?? 100));
  params.push(limit);

  const rows = db
    .prepare(
      `SELECT m.*, c.title AS source_title, c.custom_title AS source_custom_title
       FROM user_memories m
       LEFT JOIN conversations c
         ON c.id = m.source_conversation_id AND c.user_id = m.user_id
       WHERE ${clauses.join(" AND ")}
       ORDER BY m.pinned DESC, m.updated_at DESC
       LIMIT ?`,
    )
    .all(...params);

  return rows.map(rowToMemory);
}

export function getUserMemoryById(
  userId: string,
  id: string,
): UserMemoryRecord | null {
  const db = database.getDb();
  if (!db) return null;

  const row = db
    .prepare(
      `SELECT m.*, c.title AS source_title, c.custom_title AS source_custom_title
       FROM user_memories m
       LEFT JOIN conversations c
         ON c.id = m.source_conversation_id AND c.user_id = m.user_id
       WHERE m.id = ? AND m.user_id = ?`,
    )
    .get(id, userId);

  return row ? rowToMemory(row) : null;
}

export function createUserMemory(
  userId: string,
  input: {
    content: string;
    category?: string;
    pinned?: boolean;
    sourceConversationId?: string | null;
  },
): UserMemoryRecord {
  const db = database.getDb();
  if (!db) throw new Error("Database not initialized");

  const cleaned = (input.content || "").trim().slice(0, MAX_MEMORY_CONTENT_CHARS);
  if (!cleaned) {
    throw new Error("Memory content cannot be empty");
  }

  const category = normalizeMemoryCategory(input.category);
  const pinned = input.pinned ? 1 : 0;
  const now = Date.now();

  // Only keep sourceConversationId if it exists and belongs to this user
  let validatedSourceId: string | null = null;
  if (input.sourceConversationId && input.sourceConversationId.trim()) {
    const owned = db
      .prepare(`SELECT id FROM conversations WHERE id = ? AND user_id = ?`)
      .get(input.sourceConversationId.trim(), userId);
    if (owned) {
      validatedSourceId = input.sourceConversationId.trim();
    }
  }

  // Idempotent guard: avoid exact duplicate rows for the same user
  const existing = db
    .prepare(
      `SELECT id FROM user_memories
       WHERE user_id = ? AND LOWER(TRIM(content)) = LOWER(?)
       LIMIT 1`,
    )
    .get(userId, cleaned) as { id: string } | undefined;

  if (existing) {
    db.prepare(
      `UPDATE user_memories
       SET category = ?, pinned = MAX(pinned, ?), updated_at = ?
       WHERE id = ? AND user_id = ?`,
    ).run(category, pinned, now, existing.id, userId);
    return getUserMemoryById(userId, existing.id)!;
  }

  const id = `mem-${crypto.randomUUID()}`;
  db.prepare(
    `INSERT INTO user_memories (
      id, user_id, category, content, pinned, source_conversation_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, userId, category, cleaned, pinned, validatedSourceId, now, now);

  return getUserMemoryById(userId, id)!;
}

export function updateUserMemory(
  userId: string,
  id: string,
  patch: {
    content?: string;
    category?: string;
    pinned?: boolean;
  },
): UserMemoryRecord | null {
  const db = database.getDb();
  if (!db) return null;

  const existing = db
    .prepare(`SELECT * FROM user_memories WHERE id = ? AND user_id = ?`)
    .get(id, userId) as any;
  if (!existing) return null;

  const content =
    patch.content !== undefined
      ? patch.content.trim().slice(0, MAX_MEMORY_CONTENT_CHARS)
      : existing.content;
  if (!content) {
    throw new Error("Memory content cannot be empty");
  }

  const category =
    patch.category !== undefined
      ? normalizeMemoryCategory(patch.category)
      : existing.category;
  const pinned =
    patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : existing.pinned;
  const now = Date.now();

  db.prepare(
    `UPDATE user_memories
     SET content = ?, category = ?, pinned = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`,
  ).run(content, category, pinned, now, id, userId);

  return getUserMemoryById(userId, id);
}

export function deleteUserMemory(userId: string, id: string): boolean {
  const db = database.getDb();
  if (!db) return false;

  const res = db
    .prepare(`DELETE FROM user_memories WHERE id = ? AND user_id = ?`)
    .run(id, userId);
  return res.changes > 0;
}

/**
 * Return a bounded list of saved memories for conversation-start system prefix
 * snapshotting (pinned first, then most recently updated).
 */
export function getMemoriesForPromptSnapshot(
  userId: string,
  maxItems = 25,
  maxTotalChars = MAX_SNAPSHOT_TOTAL_CHARS,
): UserMemoryRecord[] {
  const candidates = listUserMemories(userId, { limit: maxItems });
  const selected: UserMemoryRecord[] = [];
  let charCount = 0;

  for (const mem of candidates) {
    const entryLen = mem.content.length + 24;
    if (selected.length > 0 && charCount + entryLen > maxTotalChars) {
      break;
    }
    selected.push(mem);
    charCount += entryLen;
  }

  return selected;
}
