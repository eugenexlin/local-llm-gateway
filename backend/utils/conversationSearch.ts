import * as database from "../database";
import {
  ConversationListFilter,
  ConversationSummary,
  rowToSummary,
} from "./conversationStore";

export interface ConversationSearchHit {
  conversation: ConversationSummary;
  matchCount: number;
  bestSeq: number;
  snippet: string;
  matchedInTitle: boolean;
}

export interface ConversationDigestItem {
  id: string;
  title: string;
  archived: boolean;
  turnCount: number;
  updatedAt: number;
  updatedDateUtc: string;
  summaryText: string;
}

export interface ConversationExcerptResult {
  conversation: ConversationSummary;
  totalMessages: number;
  returnedStartSeq: number;
  returnedEndSeq: number;
  excerptText: string;
  truncated: boolean;
}

/**
 * Convert an arbitrary user search string into a safe FTS5 MATCH query.
 * Strips FTS5 operators so punctuation/quotes never throw syntax errors.
 */
export function buildSafeFtsQuery(
  raw: string,
  operator: "AND" | "OR" = "AND",
): string | null {
  const tokens = (raw || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 1)
    .slice(0, 12);

  if (tokens.length === 0) return null;
  const joiner = operator === "OR" ? " OR " : " ";
  return tokens.map((t) => `"${t}"*`).join(joiner);
}

function collapseWhitespace(text: string): string {
  return (text || "").replace(/\s+/g, " ").trim();
}

/**
 * Compute a deterministic, compact rolling digest for a conversation from its
 * messages (no LLM call or model hot-swap).
 */
export function computeExtractiveDigest(
  messages: Array<{ role: string; content: string }>,
  maxChars = 340,
): string | null {
  const userMsgs = messages.filter(
    (m) => m.role === "user" && collapseWhitespace(m.content).length > 0,
  );
  const assistantMsgs = messages.filter(
    (m) => m.role === "assistant" && collapseWhitespace(m.content).length > 0,
  );

  if (userMsgs.length === 0 && assistantMsgs.length === 0) {
    return null;
  }

  const parts: string[] = [];
  const firstUser = userMsgs[0] ? collapseWhitespace(userMsgs[0].content) : "";
  if (firstUser) {
    parts.push(`Topic: ${firstUser.slice(0, 140)}`);
  }

  if (userMsgs.length > 1) {
    const latestUser = collapseWhitespace(userMsgs[userMsgs.length - 1].content);
    if (latestUser && latestUser !== firstUser) {
      parts.push(`Latest ask: ${latestUser.slice(0, 100)}`);
    }
  }

  const lastAssistant = assistantMsgs[assistantMsgs.length - 1]
    ? collapseWhitespace(assistantMsgs[assistantMsgs.length - 1].content)
    : "";
  if (lastAssistant) {
    parts.push(`Outcome: ${lastAssistant.slice(0, 120)}`);
  }

  const joined = parts.join(" | ");
  if (joined.length <= maxChars) return joined;
  return joined.slice(0, maxChars - 3).trimEnd() + "...";
}

export function removeConversationFromFts(conversationId: string): void {
  const db = database.getDb();
  if (!db) return;
  try {
    db.prepare(`DELETE FROM conversation_fts WHERE conversation_id = ?`).run(
      conversationId,
    );
  } catch {
    // Non-fatal if FTS table isn't initialized yet
  }
}

/**
 * Rebuild all FTS5 rows and refresh the extractive `summary_text` digest for
 * a single conversation. Safe to call inside or outside a transaction.
 */
export function reindexConversationFts(
  conversationId: string,
  userId: string,
): void {
  const db = database.getDb();
  if (!db) return;

  const convRow = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(conversationId, userId) as any;
  if (!convRow) return;

  const displayTitle =
    (convRow.custom_title && String(convRow.custom_title).trim()) ||
    convRow.title ||
    "New Chat";

  const eventRows = db
    .prepare(
      `SELECT seq, type, payload_json
       FROM conversation_events
       WHERE conversation_id = ? AND type IN ('user', 'assistant', 'system')
       ORDER BY seq ASC`,
    )
    .all(conversationId) as Array<{
    seq: number;
    type: string;
    payload_json: string;
  }>;

  const parsedMsgs: Array<{ seq: number; role: string; content: string }> = [];
  for (const ev of eventRows) {
    try {
      const payload = ev.payload_json ? JSON.parse(ev.payload_json) : {};
      const text = typeof payload.content === "string" ? payload.content : "";
      if (text.trim()) {
        parsedMsgs.push({
          seq: ev.seq,
          role: payload.role || ev.type,
          content: text,
        });
      }
    } catch {
      // ignore malformed row
    }
  }

  const digest = computeExtractiveDigest(parsedMsgs);
  db.prepare(
    `UPDATE conversations SET summary_text = ? WHERE id = ? AND user_id = ?`,
  ).run(digest, conversationId, userId);

  db.prepare(`DELETE FROM conversation_fts WHERE conversation_id = ?`).run(
    conversationId,
  );

  const insertFts = db.prepare(
    `INSERT INTO conversation_fts (conversation_id, user_id, seq, kind, title, content)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );

  // Meta row indexes the conversation title + extractive digest
  insertFts.run(
    conversationId,
    userId,
    0,
    "meta",
    displayTitle,
    digest || "",
  );

  for (const msg of parsedMsgs) {
    insertFts.run(
      conversationId,
      userId,
      msg.seq,
      msg.role,
      displayTitle,
      msg.content,
    );
  }
}

/**
 * Backfill FTS5 index & extractive digests for any pre-existing conversations
 * that are not yet indexed.
 */
export function backfillMissingConversationFts(): number {
  const db = database.getDb();
  if (!db) return 0;

  const missing = db
    .prepare(
      `SELECT c.id, c.user_id
       FROM conversations c
       WHERE NOT EXISTS (
         SELECT 1 FROM conversation_fts f WHERE f.conversation_id = c.id
       )`,
    )
    .all() as Array<{ id: string; user_id: string }>;

  for (const row of missing) {
    reindexConversationFts(row.id, row.user_id);
  }
  return missing.length;
}

export function searchConversationsFts(
  userId: string,
  options: {
    q: string;
    filter?: ConversationListFilter;
    excludeConversationId?: string;
    limit?: number;
  },
): ConversationSearchHit[] {
  const db = database.getDb();
  if (!db) return [];

  const trimmed = (options.q || "").trim();
  if (!trimmed) return [];

  const filter = options.filter || "all";
  const limit = Math.min(50, Math.max(1, options.limit ?? 20));
  const ftsAndQuery = buildSafeFtsQuery(trimmed, "AND");
  const ftsOrQuery = buildSafeFtsQuery(trimmed, "OR");

  const runFtsMatch = (matchExpr: string): ConversationSearchHit[] => {
    const clauses = [
      "conversation_fts MATCH ?",
      "conversation_fts.user_id = ?",
      "c.user_id = ?",
    ];
    const params: unknown[] = [matchExpr, userId, userId];

    if (filter === "active") {
      clauses.push("c.archived = 0");
    } else if (filter === "archived") {
      clauses.push("c.archived = 1");
    }
    if (options.excludeConversationId) {
      clauses.push("c.id != ?");
      params.push(options.excludeConversationId);
    }

    const rawRows = db
      .prepare(
        `SELECT
           c.*,
           conversation_fts.seq AS matched_seq,
           conversation_fts.kind AS matched_kind,
           snippet(conversation_fts, 5, '[[', ']]', '...', 18) AS content_snippet,
           snippet(conversation_fts, 4, '[[', ']]', '...', 12) AS title_snippet,
           bm25(conversation_fts, 0.0, 0.0, 0.0, 0.0, 2.5, 1.0) AS rank_score
         FROM conversation_fts
         JOIN conversations c ON c.id = conversation_fts.conversation_id
         WHERE ${clauses.join(" AND ")}
         ORDER BY rank_score ASC, c.updated_at DESC
         LIMIT ?`,
      )
      .all(...params, limit * 5) as any[];

    const grouped = new Map<
      string,
      {
        summary: ConversationSummary;
        matchCount: number;
        bestSeq: number;
        snippet: string;
        matchedInTitle: boolean;
      }
    >();

    for (const row of rawRows) {
      const existing = grouped.get(row.id);
      const isTitleHit =
        row.matched_kind === "meta" &&
        typeof row.title_snippet === "string" &&
        row.title_snippet.includes("[[");
      const candidateSnippet =
        (typeof row.content_snippet === "string" &&
        row.content_snippet.includes("[[")
          ? row.content_snippet
          : "") ||
        (typeof row.title_snippet === "string" ? row.title_snippet : "") ||
        row.summary_text ||
        "";

      if (!existing) {
        grouped.set(row.id, {
          summary: rowToSummary(row),
          matchCount: 1,
          bestSeq: typeof row.matched_seq === "number" ? row.matched_seq : 0,
          snippet: candidateSnippet.slice(0, 260),
          matchedInTitle: isTitleHit,
        });
      } else {
        existing.matchCount++;
        if (isTitleHit) existing.matchedInTitle = true;
        if (
          existing.bestSeq === 0 &&
          typeof row.matched_seq === "number" &&
          row.matched_seq > 0
        ) {
          existing.bestSeq = row.matched_seq;
          if (candidateSnippet) {
            existing.snippet = candidateSnippet.slice(0, 260);
          }
        }
      }
    }

    return Array.from(grouped.values())
      .slice(0, limit)
      .map((g) => ({
        conversation: g.summary,
        matchCount: g.matchCount,
        bestSeq: g.bestSeq,
        snippet: g.snippet,
        matchedInTitle: g.matchedInTitle,
      }));
  };

  let hits: ConversationSearchHit[] = [];

  if (ftsAndQuery) {
    try {
      hits = runFtsMatch(ftsAndQuery);
      // If a multi-term query spans different messages in the same chat, fall back to OR ranked by bm25
      if (hits.length === 0 && ftsOrQuery && ftsOrQuery !== ftsAndQuery) {
        hits = runFtsMatch(ftsOrQuery);
      }
    } catch {
      hits = [];
    }
  }

  // Substring fallback if FTS5 yields nothing (e.g., mid-token / symbol search)
  if (hits.length === 0) {
    const likePattern = `%${trimmed.toLowerCase()}%`;
    const fbClauses = ["c.user_id = ?"];
    const fbParams: unknown[] = [userId];
    if (filter === "active") fbClauses.push("c.archived = 0");
    else if (filter === "archived") fbClauses.push("c.archived = 1");
    if (options.excludeConversationId) {
      fbClauses.push("c.id != ?");
      fbParams.push(options.excludeConversationId);
    }
    fbClauses.push(
      `(LOWER(c.title) LIKE ? OR LOWER(COALESCE(c.custom_title, '')) LIKE ? OR LOWER(COALESCE(c.summary_text, '')) LIKE ?)`,
    );
    fbParams.push(likePattern, likePattern, likePattern, limit);

    const rows = db
      .prepare(
        `SELECT c.* FROM conversations c
         WHERE ${fbClauses.join(" AND ")}
         ORDER BY c.updated_at DESC
         LIMIT ?`,
      )
      .all(...fbParams) as any[];

    hits = rows.map((row) => ({
      conversation: rowToSummary(row),
      matchCount: 1,
      bestSeq: 0,
      snippet: row.summary_text || row.custom_title || row.title || "",
      matchedInTitle: true,
    }));
  }

  return hits;
}

export function getConversationExcerpt(
  userId: string,
  conversationId: string,
  options: { aroundSeq?: number; maxChars?: number } = {},
): ConversationExcerptResult | null {
  const db = database.getDb();
  if (!db) return null;

  const convRow = db
    .prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`)
    .get(conversationId, userId) as any;
  if (!convRow) return null;

  const maxChars = Math.min(
    14_000,
    Math.max(800, options.maxChars ?? 6_000),
  );

  const eventRows = db
    .prepare(
      `SELECT seq, type, payload_json
       FROM conversation_events
       WHERE conversation_id = ? AND type IN ('user', 'assistant')
       ORDER BY seq ASC`,
    )
    .all(conversationId) as Array<{
    seq: number;
    type: string;
    payload_json: string;
  }>;

  const msgs = eventRows.map((ev) => {
    let content = "";
    try {
      const parsed = JSON.parse(ev.payload_json || "{}");
      content = typeof parsed.content === "string" ? parsed.content : "";
    } catch {
      content = "";
    }
    return { seq: ev.seq, role: ev.type, content };
  });

  if (msgs.length === 0) {
    return {
      conversation: rowToSummary(convRow),
      totalMessages: 0,
      returnedStartSeq: 0,
      returnedEndSeq: 0,
      excerptText: "(Conversation has no messages.)",
      truncated: false,
    };
  }

  // Pick starting window centered around `aroundSeq` when specified, else most recent messages
  let startIdx = 0;
  if (typeof options.aroundSeq === "number" && options.aroundSeq > 0) {
    const matchIdx = msgs.findIndex((m) => m.seq >= options.aroundSeq!);
    const anchor = matchIdx === -1 ? msgs.length - 1 : matchIdx;
    startIdx = Math.max(0, anchor - 3);
  } else {
    startIdx = Math.max(0, msgs.length - 12);
  }

  const lines: string[] = [];
  let charCount = 0;
  let returnedStartSeq = msgs[startIdx].seq;
  let returnedEndSeq = msgs[startIdx].seq;
  let truncated = startIdx > 0;

  for (let i = startIdx; i < msgs.length; i++) {
    const m = msgs[i];
    const header = `[seq ${m.seq} | ${m.role.toUpperCase()}]: `;
    const body = m.content.trim();
    const block = `${header}${body}`;

    if (charCount + block.length > maxChars) {
      const remaining = maxChars - charCount;
      if (remaining > 120) {
        lines.push(block.slice(0, remaining - 20) + "... [truncated]");
        returnedEndSeq = m.seq;
      }
      truncated = true;
      break;
    }

    lines.push(block);
    charCount += block.length + 2;
    returnedEndSeq = m.seq;
  }

  return {
    conversation: rowToSummary(convRow),
    totalMessages: msgs.length,
    returnedStartSeq,
    returnedEndSeq,
    excerptText: lines.join("\n\n"),
    truncated,
  };
}

export function listRecentConversationDigests(
  userId: string,
  options: {
    excludeConversationId?: string;
    limit?: number;
    includeArchived?: boolean;
  } = {},
): ConversationDigestItem[] {
  const db = database.getDb();
  if (!db) return [];

  const limit = Math.min(10, Math.max(1, options.limit ?? 5));
  const clauses = ["user_id = ?", "turn_count > 0"];
  const params: unknown[] = [userId];

  if (options.includeArchived === false) {
    clauses.push("archived = 0");
  }
  if (options.excludeConversationId) {
    clauses.push("id != ?");
    params.push(options.excludeConversationId);
  }
  params.push(limit);

  const rows = db
    .prepare(
      `SELECT id, title, custom_title, archived, turn_count, summary_text, updated_at
       FROM conversations
       WHERE ${clauses.join(" AND ")}
       ORDER BY updated_at DESC
       LIMIT ?`,
    )
    .all(...params) as any[];

  return rows.map((row) => {
    const displayTitle =
      (row.custom_title && String(row.custom_title).trim()) ||
      row.title ||
      "New Chat";
    const d = new Date(row.updated_at || Date.now());
    const dateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
    return {
      id: row.id,
      title: displayTitle,
      archived: row.archived === 1,
      turnCount: row.turn_count ?? 0,
      updatedAt: row.updated_at,
      updatedDateUtc: dateStr,
      summaryText: row.summary_text || displayTitle,
    };
  });
}
