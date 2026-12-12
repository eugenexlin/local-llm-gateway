import * as crypto from "crypto";
import fs from "fs";
import path from "path";
import * as database from "../database";

export type MediaAssetKind = "upload" | "mask" | "generated" | "edited";

export interface MediaAssetRecord {
  id: string;
  userId: string;
  conversationId: string | null;
  kind: MediaAssetKind;
  mimeType: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  filePath: string;
  metadata: Record<string, unknown>;
  createdAt: number;
  url: string;
}

const MIME_TO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

export function getMediaRootDir(): string {
  if (process.env.MEDIA_DIR) {
    return path.resolve(process.env.MEDIA_DIR);
  }
  return path.join(database.getDataDir(), "media");
}

function sanitizePathSegment(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  return cleaned || "user";
}

function resolveExtension(mimeType: string): string {
  const normalized = (mimeType || "").split(";")[0].trim().toLowerCase();
  return MIME_TO_EXT[normalized] || ".bin";
}

function rowToAsset(row: any): MediaAssetRecord {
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
    kind: row.kind as MediaAssetKind,
    mimeType: row.mime_type,
    width: row.width ?? null,
    height: row.height ?? null,
    sizeBytes: row.size_bytes ?? 0,
    filePath: row.file_path,
    metadata,
    createdAt: row.created_at,
    url: `/api/media/${encodeURIComponent(row.id)}`,
  };
}

export function saveMediaAsset(input: {
  userId: string;
  conversationId?: string | null;
  kind: MediaAssetKind;
  mimeType: string;
  data: Buffer;
  width?: number | null;
  height?: number | null;
  metadata?: Record<string, unknown>;
}): MediaAssetRecord {
  const db = database.getDb();
  if (!db) {
    throw new Error("Database not initialized");
  }

  const id = `asset-${crypto.randomUUID()}`;
  const safeUserDir = sanitizePathSegment(input.userId);
  const ext = resolveExtension(input.mimeType);
  const relativePath = path.join(safeUserDir, `${id}${ext}`);
  const rootDir = getMediaRootDir();
  const absPath = path.join(rootDir, relativePath);

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, input.data);

  const now = Date.now();
  const metadataJson = JSON.stringify(input.metadata || {});

  db.prepare(
    `INSERT INTO media_assets (
      id, user_id, conversation_id, kind, mime_type, width, height, size_bytes, file_path, metadata_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.userId,
    input.conversationId ?? null,
    input.kind,
    input.mimeType,
    input.width ?? null,
    input.height ?? null,
    input.data.length,
    relativePath,
    metadataJson,
    now,
  );

  return {
    id,
    userId: input.userId,
    conversationId: input.conversationId ?? null,
    kind: input.kind,
    mimeType: input.mimeType,
    width: input.width ?? null,
    height: input.height ?? null,
    sizeBytes: input.data.length,
    filePath: relativePath,
    metadata: input.metadata || {},
    createdAt: now,
    url: `/api/media/${encodeURIComponent(id)}`,
  };
}

export function resolveAssetDiskPath(asset: MediaAssetRecord): string {
  const rootDir = getMediaRootDir();
  const resolved = path.resolve(rootDir, asset.filePath);
  // Prevent directory escape outside rootDir
  if (!resolved.startsWith(path.resolve(rootDir) + path.sep)) {
    throw new Error("Invalid media asset path");
  }
  return resolved;
}

export function getMediaAssetForUser(
  assetId: string,
  userId: string,
): { asset: MediaAssetRecord; diskPath: string } | null {
  const db = database.getDb();
  if (!db) return null;

  const row = db
    .prepare(`SELECT * FROM media_assets WHERE id = ? AND user_id = ?`)
    .get(assetId, userId);
  if (!row) return null;

  const asset = rowToAsset(row);
  const diskPath = resolveAssetDiskPath(asset);
  return { asset, diskPath };
}

export function listMediaAssetsForUser(
  userId: string,
  options: {
    kind?: MediaAssetKind | MediaAssetKind[];
    conversationId?: string;
    limit?: number;
    offset?: number;
  } = {},
): MediaAssetRecord[] {
  const db = database.getDb();
  if (!db) return [];

  const clauses = ["user_id = ?"];
  const params: unknown[] = [userId];

  if (options.kind) {
    const kinds = Array.isArray(options.kind) ? options.kind : [options.kind];
    if (kinds.length > 0) {
      clauses.push(`kind IN (${kinds.map(() => "?").join(", ")})`);
      params.push(...kinds);
    }
  }
  if (options.conversationId) {
    clauses.push("conversation_id = ?");
    params.push(options.conversationId);
  }

  const limit = Math.min(200, Math.max(1, options.limit ?? 50));
  const offset = Math.max(0, options.offset ?? 0);
  params.push(limit, offset);

  const rows = db
    .prepare(
      `SELECT * FROM media_assets WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...params);

  return rows.map(rowToAsset);
}

function unlinkQuietly(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore missing/locked file errors on cleanup
  }
}

export function deleteMediaAssetForUser(
  assetId: string,
  userId: string,
): boolean {
  const db = database.getDb();
  if (!db) return false;

  const found = getMediaAssetForUser(assetId, userId);
  if (!found) return false;

  const res = db
    .prepare(`DELETE FROM media_assets WHERE id = ? AND user_id = ?`)
    .run(assetId, userId);
  if (res.changes > 0) {
    unlinkQuietly(found.diskPath);
    return true;
  }
  return false;
}

export function deleteMediaAssetsForConversation(
  conversationId: string,
  userId: string,
): number {
  const db = database.getDb();
  if (!db) return 0;

  const rows = db
    .prepare(
      `SELECT * FROM media_assets WHERE conversation_id = ? AND user_id = ?`,
    )
    .all(conversationId, userId);

  let deleted = 0;
  for (const row of rows) {
    const asset = rowToAsset(row);
    try {
      unlinkQuietly(resolveAssetDiskPath(asset));
    } catch {
      // ignore invalid path
    }
    deleted++;
  }

  if (rows.length > 0) {
    db.prepare(
      `DELETE FROM media_assets WHERE conversation_id = ? AND user_id = ?`,
    ).run(conversationId, userId);
  }
  return deleted;
}
