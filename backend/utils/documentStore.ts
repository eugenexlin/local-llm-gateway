import * as crypto from "crypto";
import fs from "fs";
import path from "path";
import * as database from "../database";

export type DocumentDirection = "upload" | "generated";

export type DocumentFormat =
  | "txt"
  | "md"
  | "json"
  | "csv"
  | "tsv"
  | "pdf"
  | "docx"
  | "xlsx"
  | "html"
  | "svg"
  | "code";

export interface DocumentArtifactRecord {
  id: string;
  userId: string;
  conversationId: string | null;
  turnId: string | null;
  direction: DocumentDirection;
  filename: string;
  mimeType: string;
  format: DocumentFormat;
  sizeBytes: number;
  filePath: string;
  extractedText: string | null;
  estimatedTokens: number;
  metadata: Record<string, unknown>;
  createdAt: number;
  downloadUrl: string;
}

export interface DocumentArtifactSummary {
  id: string;
  conversationId: string | null;
  turnId: string | null;
  direction: DocumentDirection;
  filename: string;
  mimeType: string;
  format: DocumentFormat;
  sizeBytes: number;
  estimatedTokens: number;
  metadata: Record<string, unknown>;
  createdAt: number;
  downloadUrl: string;
  previewText?: string;
}

export function getDocumentsRootDir(): string {
  if (process.env.DOCUMENTS_DIR) {
    return path.resolve(process.env.DOCUMENTS_DIR);
  }
  return path.join(database.getDataDir(), "documents");
}

function sanitizePathSegment(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  return cleaned || "user";
}

export function sanitizeFilename(raw: string, fallback = "document.txt"): string {
  const base = path.basename((raw || "").trim()).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
  const trimmed = base.replace(/^\.+/, "").slice(0, 160).trim();
  return trimmed || fallback;
}

function resolveDiskPath(filePath: string): string {
  const rootDir = getDocumentsRootDir();
  const resolved = path.resolve(rootDir, filePath);
  if (!resolved.startsWith(path.resolve(rootDir) + path.sep)) {
    throw new Error("Invalid document path");
  }
  return resolved;
}

function rowToRecord(row: any): DocumentArtifactRecord {
  let metadata: Record<string, unknown> = {};
  try {
    metadata = row.metadata_json ? JSON.parse(row.metadata_json) : {};
  } catch {
    metadata = {};
  }
  return {
    id: row.id,
    userId: row.user_id,
    conversationId: row.conversation_id ?? null,
    turnId: row.turn_id ?? null,
    direction: row.direction as DocumentDirection,
    filename: row.filename,
    mimeType: row.mime_type,
    format: row.format as DocumentFormat,
    sizeBytes: row.size_bytes ?? 0,
    filePath: row.file_path,
    extractedText: row.extracted_text ?? null,
    estimatedTokens: row.estimated_tokens ?? 0,
    metadata,
    createdAt: row.created_at,
    downloadUrl: `/api/documents/${encodeURIComponent(row.id)}/download`,
  };
}

export function toDocumentSummary(
  rec: DocumentArtifactRecord,
  previewLimit = 1200,
): DocumentArtifactSummary {
  const preview =
    rec.extractedText && rec.extractedText.length > 0
      ? rec.extractedText.slice(0, previewLimit)
      : undefined;
  return {
    id: rec.id,
    conversationId: rec.conversationId,
    turnId: rec.turnId,
    direction: rec.direction,
    filename: rec.filename,
    mimeType: rec.mimeType,
    format: rec.format,
    sizeBytes: rec.sizeBytes,
    estimatedTokens: rec.estimatedTokens,
    metadata: rec.metadata,
    createdAt: rec.createdAt,
    downloadUrl: rec.downloadUrl,
    ...(preview !== undefined ? { previewText: preview } : {}),
  };
}

export function saveDocumentArtifact(input: {
  userId: string;
  conversationId?: string | null;
  turnId?: string | null;
  direction: DocumentDirection;
  filename: string;
  mimeType: string;
  format: DocumentFormat;
  data: Buffer;
  extractedText: string | null;
  estimatedTokens: number;
  metadata?: Record<string, unknown>;
}): DocumentArtifactRecord {
  const db = database.getDb();
  if (!db) throw new Error("Database not initialized");

  const id = `doc-${crypto.randomUUID()}`;
  const safeUserDir = sanitizePathSegment(input.userId);
  const safeName = sanitizeFilename(input.filename);
  const ext = path.extname(safeName).toLowerCase().replace(/[^a-z0-9.]/g, "") || `.${input.format}`;
  const relativePath = path.join(safeUserDir, `${id}${ext}`);
  const absPath = resolveDiskPath(relativePath);

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, input.data);

  const now = Date.now();
  const metadataJson = JSON.stringify(input.metadata || {});

  db.prepare(
    `INSERT INTO document_artifacts (
      id, user_id, conversation_id, turn_id, direction, filename, mime_type,
      format, size_bytes, file_path, extracted_text, estimated_tokens, metadata_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.userId,
    input.conversationId ?? null,
    input.turnId ?? null,
    input.direction,
    safeName,
    input.mimeType,
    input.format,
    input.data.length,
    relativePath,
    input.extractedText,
    Math.max(0, Math.round(input.estimatedTokens)),
    metadataJson,
    now,
  );

  return {
    id,
    userId: input.userId,
    conversationId: input.conversationId ?? null,
    turnId: input.turnId ?? null,
    direction: input.direction,
    filename: safeName,
    mimeType: input.mimeType,
    format: input.format,
    sizeBytes: input.data.length,
    filePath: relativePath,
    extractedText: input.extractedText,
    estimatedTokens: Math.max(0, Math.round(input.estimatedTokens)),
    metadata: input.metadata || {},
    createdAt: now,
    downloadUrl: `/api/documents/${encodeURIComponent(id)}/download`,
  };
}

export function getDocumentForUser(
  docId: string,
  userId: string,
): { doc: DocumentArtifactRecord; diskPath: string } | null {
  const db = database.getDb();
  if (!db) return null;

  const row = db
    .prepare(`SELECT * FROM document_artifacts WHERE id = ? AND user_id = ?`)
    .get(docId, userId);
  if (!row) return null;

  const doc = rowToRecord(row);
  const diskPath = resolveDiskPath(doc.filePath);
  return { doc, diskPath };
}

export function listDocumentsForUser(
  userId: string,
  options: {
    conversationId?: string;
    direction?: DocumentDirection;
    limit?: number;
  } = {},
): DocumentArtifactRecord[] {
  const db = database.getDb();
  if (!db) return [];

  const clauses = ["user_id = ?"];
  const params: unknown[] = [userId];
  if (options.conversationId) {
    clauses.push("conversation_id = ?");
    params.push(options.conversationId);
  }
  if (options.direction) {
    clauses.push("direction = ?");
    params.push(options.direction);
  }
  const limit = Math.min(200, Math.max(1, options.limit ?? 50));
  params.push(limit);

  const rows = db
    .prepare(
      `SELECT * FROM document_artifacts WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT ?`,
    )
    .all(...params);
  return rows.map(rowToRecord);
}

function unlinkQuietly(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup failures
  }
}

export function deleteDocumentForUser(docId: string, userId: string): boolean {
  const db = database.getDb();
  if (!db) return false;

  const found = getDocumentForUser(docId, userId);
  if (!found) return false;

  const res = db
    .prepare(`DELETE FROM document_artifacts WHERE id = ? AND user_id = ?`)
    .run(docId, userId);
  if (res.changes > 0) {
    unlinkQuietly(found.diskPath);
    return true;
  }
  return false;
}

export function deleteDocumentsForConversation(
  conversationId: string,
  userId: string,
): number {
  const db = database.getDb();
  if (!db) return 0;

  const rows = db
    .prepare(
      `SELECT * FROM document_artifacts WHERE conversation_id = ? AND user_id = ?`,
    )
    .all(conversationId, userId);

  for (const row of rows) {
    try {
      const rec = rowToRecord(row);
      unlinkQuietly(resolveDiskPath(rec.filePath));
    } catch {
      // ignore invalid path
    }
  }

  if (rows.length > 0) {
    db.prepare(
      `DELETE FROM document_artifacts WHERE conversation_id = ? AND user_id = ?`,
    ).run(conversationId, userId);
  }
  return rows.length;
}

export function linkStandaloneDocumentsToConversation(
  docIds: string[],
  conversationId: string,
  userId: string,
): void {
  if (!docIds.length) return;
  const db = database.getDb();
  if (!db) return;

  const stmt = db.prepare(
    `UPDATE document_artifacts SET conversation_id = ?
     WHERE id = ? AND user_id = ? AND direction = 'upload' AND conversation_id IS NULL`,
  );
  for (const docId of docIds) {
    stmt.run(conversationId, docId, userId);
  }
}
