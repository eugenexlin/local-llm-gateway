import fs from "fs";
import path from "path";
import * as database from "../database";
import {
  MAX_GLOBAL_SCRATCH_BYTES,
  SCRATCH_ARCHIVE_TTL_MS,
  SCRATCH_IDLE_TTL_MS,
  ScratchFileEntry,
  getScratchRootDir,
  sanitizeIdSegment,
  walkWorkspaceFiles,
} from "./scratchStore";

export interface ScratchPurgeSummary {
  removedOrphans: number;
  removedArchived: number;
  removedIdle: number;
  removedLru: number;
  freedBytes: number;
}

function measureDirRecursive(
  dirPath: string,
): { totalBytes: number; latestMtimeMs: number } {
  let totalBytes = 0;
  let latestMtimeMs = 0;
  try {
    latestMtimeMs = fs.statSync(dirPath).mtimeMs;
  } catch {
    return { totalBytes: 0, latestMtimeMs: 0 };
  }
  const entries: ScratchFileEntry[] = [];
  walkWorkspaceFiles(dirPath, dirPath, "", entries);
  for (const e of entries) {
    totalBytes += e.sizeBytes;
    if (e.updatedAtMs > latestMtimeMs) latestMtimeMs = e.updatedAtMs;
  }
  return { totalBytes, latestMtimeMs };
}

/**
 * Retention sweeper for ephemeral conversation scratch workspaces:
 * - Removes orphan workspaces whose conversation was permanently deleted
 * - Removes archived conversation workspaces after `archiveTtlMs` (default 7 days)
 * - Removes untouched active workspaces after `idleTtlMs` (default 30 days)
 * - Enforces global LRU disk cap (`maxGlobalBytes`, default 1 GB)
 */
export function purgeExpiredScratchWorkspaces(
  options: {
    archiveTtlMs?: number;
    idleTtlMs?: number;
    maxGlobalBytes?: number;
    nowMs?: number;
  } = {},
): ScratchPurgeSummary {
  const summary: ScratchPurgeSummary = {
    removedOrphans: 0,
    removedArchived: 0,
    removedIdle: 0,
    removedLru: 0,
    freedBytes: 0,
  };

  const rootDir = path.resolve(getScratchRootDir());
  if (!fs.existsSync(rootDir)) return summary;

  const db = database.getDb();
  const nowMs = options.nowMs ?? Date.now();
  const archiveTtlMs = options.archiveTtlMs ?? SCRATCH_ARCHIVE_TTL_MS;
  const idleTtlMs = options.idleTtlMs ?? SCRATCH_IDLE_TTL_MS;
  const maxGlobalBytes = options.maxGlobalBytes ?? MAX_GLOBAL_SCRATCH_BYTES;

  const convMap = new Map<
    string,
    {
      userId: string;
      archived: boolean;
      archivedAt: number | null;
      updatedAt: number;
    }
  >();
  if (db) {
    const rows = db
      .prepare(
        `SELECT id, user_id, archived, archived_at, updated_at FROM conversations`,
      )
      .all() as Array<{
      id: string;
      user_id: string;
      archived: number;
      archived_at: number | null;
      updated_at: number;
    }>;
    for (const r of rows) {
      const key = `${sanitizeIdSegment(r.user_id, "userId")}/${sanitizeIdSegment(r.id, "conversationId")}`;
      convMap.set(key, {
        userId: r.user_id,
        archived: r.archived === 1,
        archivedAt: r.archived_at ?? null,
        updatedAt: r.updated_at ?? 0,
      });
    }
  }

  const survivors: Array<{
    absPath: string;
    totalBytes: number;
    latestMtimeMs: number;
  }> = [];

  for (const userDir of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!userDir.isDirectory()) continue;
    const userAbs = path.join(rootDir, userDir.name);
    for (const convDir of fs.readdirSync(userAbs, { withFileTypes: true })) {
      if (!convDir.isDirectory()) continue;
      const convAbs = path.join(userAbs, convDir.name);
      const { totalBytes, latestMtimeMs } = measureDirRecursive(convAbs);
      const meta = convMap.get(`${userDir.name}/${convDir.name}`);

      if (db && !meta) {
        fs.rmSync(convAbs, { recursive: true, force: true });
        summary.removedOrphans++;
        summary.freedBytes += totalBytes;
        continue;
      }

      if (meta && meta.archived) {
        const archivedAnchor = meta.archivedAt ?? meta.updatedAt ?? latestMtimeMs;
        if (nowMs - archivedAnchor >= archiveTtlMs) {
          fs.rmSync(convAbs, { recursive: true, force: true });
          summary.removedArchived++;
          summary.freedBytes += totalBytes;
          continue;
        }
      } else if (latestMtimeMs > 0 && nowMs - latestMtimeMs >= idleTtlMs) {
        fs.rmSync(convAbs, { recursive: true, force: true });
        summary.removedIdle++;
        summary.freedBytes += totalBytes;
        continue;
      }

      survivors.push({ absPath: convAbs, totalBytes, latestMtimeMs });
    }
  }

  let globalBytes = survivors.reduce((sum, s) => sum + s.totalBytes, 0);
  if (globalBytes > maxGlobalBytes) {
    survivors.sort((a, b) => a.latestMtimeMs - b.latestMtimeMs);
    for (const item of survivors) {
      if (globalBytes <= maxGlobalBytes) break;
      fs.rmSync(item.absPath, { recursive: true, force: true });
      globalBytes -= item.totalBytes;
      summary.removedLru++;
      summary.freedBytes += item.totalBytes;
    }
  }

  // Prune empty user directories
  for (const userDir of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!userDir.isDirectory()) continue;
    const userAbs = path.join(rootDir, userDir.name);
    try {
      if (fs.readdirSync(userAbs).length === 0) {
        fs.rmdirSync(userAbs);
      }
    } catch {
      // ignore
    }
  }

  return summary;
}
