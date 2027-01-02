import * as crypto from "crypto";
import fs from "fs";
import path from "path";
import * as database from "../database";
import { embedPngMetadata } from "./pngText";
import { ensureThumbnail, unlinkThumbnailQuietly } from "./thumbnailer";

export type MediaAssetKind = "upload" | "mask" | "generated" | "edited" | "video";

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
  deletedAt: number | null;
  url: string;
  thumbUrl: string;
}

const MIME_TO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "video/mp4": ".mp4",
  "video/x-msvideo": ".avi",
  "video/webm": ".webm",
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
    deletedAt: row.deleted_at ?? null,
    url: `/api/media/${encodeURIComponent(row.id)}`,
    thumbUrl: `/api/media/${encodeURIComponent(row.id)}/thumb`,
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

  // Embed generation metadata into the PNG tEXt chunk (self-documenting files)
  const dataToWrite =
    input.mimeType === "image/png" && input.metadata
      ? embedPngMetadata(input.data, input.metadata)
      : input.data;

  fs.writeFileSync(absPath, dataToWrite);

  const now = Date.now();
  const metadataJson = JSON.stringify(input.metadata || {});

  db.prepare(
    `INSERT INTO media_assets (
      id, user_id, conversation_id, kind, mime_type, width, height, size_bytes, file_path, metadata_json, created_at, deleted_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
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

  const thumbUrl = `/api/media/${encodeURIComponent(id)}/thumb`;
  const tool = typeof input.metadata?.tool === "string" ? input.metadata.tool : "";
  const isCutout = tool === "cutout" || tool === "smart_cutout";
  // Pre-generate disk-cached thumbnail asynchronously for images (never blocks save response)
  if (input.kind !== "mask" && input.kind !== "video" && !input.mimeType.startsWith("video/")) {
    void ensureThumbnail(absPath, id, input.mimeType, isCutout);
  }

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
    deletedAt: null,
    url: `/api/media/${encodeURIComponent(id)}`,
    thumbUrl,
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

export interface ListMediaAssetsOptions {
  kind?: MediaAssetKind | MediaAssetKind[];
  conversationId?: string;
  includeDeleted?: boolean;
  onlyDeleted?: boolean;
  includeStandaloneUploads?: boolean;
  limit?: number;
  offset?: number;
}

function buildMediaFilterClauses(
  userId: string,
  options: ListMediaAssetsOptions,
): { whereSql: string; params: unknown[] } {
  const clauses = ["user_id = ?"];
  const params: unknown[] = [userId];

  if (options.kind) {
    const kinds = Array.isArray(options.kind) ? options.kind : [options.kind];
    if (kinds.length > 0) {
      const inClause = `kind IN (${kinds.map(() => "?").join(", ")})`;
      if (options.includeStandaloneUploads && !kinds.includes("upload")) {
        clauses.push(`(${inClause} OR (kind = 'upload' AND conversation_id IS NULL))`);
      } else {
        clauses.push(inClause);
      }
      params.push(...kinds);
    }
  }
  if (options.conversationId) {
    clauses.push("conversation_id = ?");
    params.push(options.conversationId);
  }
  if (options.onlyDeleted) {
    clauses.push("deleted_at IS NOT NULL");
  } else if (!options.includeDeleted) {
    clauses.push("deleted_at IS NULL");
  }

  return { whereSql: clauses.join(" AND "), params };
}

export function countMediaAssetsForUser(
  userId: string,
  options: ListMediaAssetsOptions = {},
): number {
  const db = database.getDb();
  if (!db) return 0;

  const { whereSql, params } = buildMediaFilterClauses(userId, options);
  const row = db
    .prepare(`SELECT COUNT(*) as cnt FROM media_assets WHERE ${whereSql}`)
    .get(...params) as { cnt?: number } | undefined;
  return row?.cnt ?? 0;
}

export function listMediaAssetsForUser(
  userId: string,
  options: ListMediaAssetsOptions = {},
): MediaAssetRecord[] {
  const db = database.getDb();
  if (!db) return [];

  const { whereSql, params } = buildMediaFilterClauses(userId, options);
  const limit = Math.min(200, Math.max(1, options.limit ?? 50));
  const offset = Math.max(0, options.offset ?? 0);
  params.push(limit, offset);

  const orderBy = options.onlyDeleted
    ? "deleted_at DESC, created_at DESC"
    : "created_at DESC";

  const rows = db
    .prepare(
      `SELECT * FROM media_assets WHERE ${whereSql} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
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

/**
 * Soft-delete (default) or hard-delete (purge=true) a single asset.
 */
export function deleteMediaAssetForUser(
  assetId: string,
  userId: string,
  options?: { purge?: boolean },
): boolean {
  const db = database.getDb();
  if (!db) return false;

  const found = getMediaAssetForUser(assetId, userId);
  if (!found) return false;

  if (options?.purge) {
    const res = db
      .prepare(`DELETE FROM media_assets WHERE id = ? AND user_id = ?`)
      .run(assetId, userId);
    if (res.changes > 0) {
      unlinkQuietly(found.diskPath);
      unlinkThumbnailQuietly(found.diskPath, found.asset.id);
      return true;
    }
    return false;
  }

  // Soft-delete: stamp deleted_at, leave file on disk
  const res = db
    .prepare(`UPDATE media_assets SET deleted_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL`)
    .run(Date.now(), assetId, userId);
  return res.changes > 0;
}

/**
 * Restore a soft-deleted asset.  Returns true if a row transitioned from
 * deleted -> active (i.e. it was in the trash and is now back).
 */
export function restoreMediaAsset(assetId: string, userId: string): boolean {
  const db = database.getDb();
  if (!db) return false;
  const res = db
    .prepare(`UPDATE media_assets SET deleted_at = NULL WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL`)
    .run(assetId, userId);
  return res.changes > 0;
}

/**
 * Bulk soft-delete (default) or bulk hard-delete (`purge: true`).
 * Soft-delete stamps `deleted_at` idempotently; hard-delete removes rows and
 * unlinks files from disk immediately.
 */
export function bulkDeleteMediaAssetsForUser(
  assetIds: string[],
  userId: string,
  options?: { purge?: boolean },
): number {
  const db = database.getDb();
  if (!db) return 0;
  if (!assetIds.length) return 0;

  const placeholders = assetIds.map(() => "?").join(", ");

  if (options?.purge) {
    const rows = db
      .prepare(
        `SELECT * FROM media_assets WHERE user_id = ? AND id IN (${placeholders})`,
      )
      .all(userId, ...assetIds) as any[];

    for (const row of rows) {
      try {
        const asset = rowToAsset(row);
        const diskPath = resolveAssetDiskPath(asset);
        unlinkQuietly(diskPath);
        unlinkThumbnailQuietly(diskPath, asset.id);
      } catch {
        // ignore path resolution issues
      }
    }

    const res = db
      .prepare(
        `DELETE FROM media_assets WHERE user_id = ? AND id IN (${placeholders})`,
      )
      .run(userId, ...assetIds);
    return res.changes ?? 0;
  }

  const res = db
    .prepare(
      `UPDATE media_assets SET deleted_at = ? WHERE user_id = ? AND deleted_at IS NULL AND id IN (${placeholders})`,
    )
    .run(Date.now(), userId, ...assetIds);
  return res.changes ?? 0;
}

/**
 * Permanently remove all soft-deleted assets belonging to a user and unlink
 * their on-disk files immediately.
 */
export function emptyTrashForUser(
  userId: string,
  kind?: MediaAssetKind,
): number {
  const db = database.getDb();
  if (!db) return 0;

  const whereSql = kind
    ? `user_id = ? AND deleted_at IS NOT NULL AND kind = ?`
    : `user_id = ? AND deleted_at IS NOT NULL`;
  const params = kind ? [userId, kind] : [userId];

  const rows = db
    .prepare(`SELECT * FROM media_assets WHERE ${whereSql}`)
    .all(...params) as any[];

  for (const row of rows) {
    try {
      const asset = rowToAsset(row);
      const diskPath = resolveAssetDiskPath(asset);
      unlinkQuietly(diskPath);
      unlinkThumbnailQuietly(diskPath, asset.id);
    } catch {
      // ignore path resolution issues
    }
  }

  const res = db
    .prepare(`DELETE FROM media_assets WHERE ${whereSql}`)
    .run(...params);
  return res.changes ?? 0;
}

/**
 * Permanently remove assets whose `deleted_at` is older than maxAgeMs.
 * Also unlinks the on-disk file.  Returns count of purged rows.
 */
export function purgeExpiredMediaAssets(maxAgeMs: number): number {
  const db = database.getDb();
  if (!db) return 0;

  const cutoff = Date.now() - maxAgeMs;
  const rows = db
    .prepare(`SELECT * FROM media_assets WHERE deleted_at IS NOT NULL AND deleted_at < ?`)
    .all(cutoff) as any[];

  let purged = 0;
  for (const row of rows) {
    try {
      const asset = rowToAsset(row);
      const diskPath = resolveAssetDiskPath(asset);
      unlinkQuietly(diskPath);
      unlinkThumbnailQuietly(diskPath, asset.id);
    } catch {
      // ignore path resolution issues during sweep
    }
    db.prepare(`DELETE FROM media_assets WHERE id = ?`).run(row.id);
    purged++;
  }
  return purged;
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
      const diskPath = resolveAssetDiskPath(asset);
      unlinkQuietly(diskPath);
      unlinkThumbnailQuietly(diskPath, asset.id);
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
