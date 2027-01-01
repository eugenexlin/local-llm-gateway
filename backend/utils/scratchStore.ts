import fs from "fs";
import path from "path";
import * as database from "../database";

export const MAX_SCRATCH_FILE_BYTES =
  parsePositiveInt(process.env.SCRATCH_MAX_FILE_BYTES, 2 * 1024 * 1024);
export const MAX_CONVERSATION_SCRATCH_BYTES =
  parsePositiveInt(process.env.SCRATCH_MAX_CONV_BYTES, 25 * 1024 * 1024);
export const MAX_CONVERSATION_SCRATCH_FILES =
  parsePositiveInt(process.env.SCRATCH_MAX_CONV_FILES, 50);
export const MAX_GLOBAL_SCRATCH_BYTES =
  parsePositiveInt(process.env.SCRATCH_MAX_GLOBAL_BYTES, 1024 * 1024 * 1024);
export const SCRATCH_ARCHIVE_TTL_MS =
  parsePositiveInt(process.env.SCRATCH_ARCHIVE_TTL_DAYS, 7) * 86_400_000;
export const SCRATCH_IDLE_TTL_MS =
  parsePositiveInt(process.env.SCRATCH_IDLE_TTL_DAYS, 30) * 86_400_000;

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = raw ? parseInt(raw, 10) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export interface ScratchFileEntry {
  path: string;
  sizeBytes: number;
  updatedAtMs: number;
}

export interface ScratchReadResult {
  path: string;
  totalLines: number;
  totalChars: number;
  startLine: number;
  endLine: number;
  hasMore: boolean;
  content: string;
}

export {
  purgeExpiredScratchWorkspaces,
  type ScratchPurgeSummary,
} from "./scratchRetention";

export function getScratchRootDir(): string {
  if (process.env.SCRATCH_DIR) {
    return path.resolve(process.env.SCRATCH_DIR);
  }
  return path.join(database.getDataDir(), "scratch");
}

export function sanitizeIdSegment(raw: string, label: string): string {
  const trimmed = (raw || "").trim();
  if (!trimmed) throw new Error(`Invalid ${label}`);
  const cleaned = trimmed.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 96);
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw new Error(`Invalid ${label}`);
  }
  return cleaned;
}

export function getConversationScratchDir(
  userId: string,
  conversationId: string,
): string {
  const root = path.resolve(getScratchRootDir());
  const safeUser = sanitizeIdSegment(userId, "userId");
  const safeConv = sanitizeIdSegment(conversationId, "conversationId");
  const resolved = path.resolve(root, safeUser, safeConv);
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error("Invalid scratch workspace path");
  }
  return resolved;
}

/**
 * Validates and normalizes a workspace-relative POSIX path (e.g. `analysis/run.py`).
 * Rejects absolute paths, drive prefixes, `..`, null/control chars, `.git`, and
 * writes into the reserved `uploads/` read-only mount.
 */
export function normalizeScratchRelPath(
  rawPath: string,
  options: { allowUploadsPrefix?: boolean } = {},
): string {
  if (typeof rawPath !== "string") {
    throw new Error("Path must be a string.");
  }
  if (/[\x00-\x1f\x7f]/.test(rawPath)) {
    throw new Error("Path contains illegal control characters.");
  }
  const normalizedSlashes = rawPath.trim().replace(/\\/g, "/");
  if (!normalizedSlashes) {
    throw new Error("Path cannot be empty.");
  }
  if (
    normalizedSlashes.startsWith("/") ||
    /^[a-zA-Z]:/.test(normalizedSlashes)
  ) {
    throw new Error("Path must be relative to the workspace root.");
  }

  const rawSegments = normalizedSlashes.split("/").filter((s) => s.length > 0 && s !== ".");
  if (rawSegments.length === 0 || rawSegments.length > 8) {
    throw new Error("Invalid workspace relative path depth.");
  }

  for (const seg of rawSegments) {
    if (seg === ".." || seg === ".git" || /[<>:"|?*]/.test(seg)) {
      throw new Error(`Disallowed path segment "${seg}".`);
    }
    if (seg.length > 128) {
      throw new Error(`Path segment "${seg.slice(0, 24)}..." is too long.`);
    }
  }

  if (!options.allowUploadsPrefix && rawSegments[0].toLowerCase() === "uploads") {
    throw new Error('The "uploads/" directory is read-only and reserved for user-uploaded files.');
  }

  return rawSegments.join("/");
}

function assertNoSymlinkChain(baseDir: string, relPath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const parts = relPath.split("/");
  let current = resolvedBase;
  for (const part of parts) {
    current = path.resolve(current, part);
    if (!current.startsWith(resolvedBase + path.sep)) {
      throw new Error("Path escapes workspace boundary.");
    }
    if (fs.existsSync(current)) {
      const st = fs.lstatSync(current);
      if (st.isSymbolicLink()) {
        throw new Error("Symbolic links are not allowed in the workspace.");
      }
    }
  }
  return current;
}

export function walkWorkspaceFiles(
  baseDir: string,
  currentDir: string,
  prefix: string,
  out: ScratchFileEntry[],
): void {
  if (!fs.existsSync(currentDir)) return;
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const abs = path.join(currentDir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    let st: fs.Stats;
    try {
      st = fs.lstatSync(abs);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      walkWorkspaceFiles(baseDir, abs, rel, out);
    } else if (st.isFile()) {
      out.push({
        path: rel,
        sizeBytes: st.size,
        updatedAtMs: st.mtimeMs,
      });
    }
  }
}

export function listScratchFiles(
  userId: string,
  conversationId: string,
): ScratchFileEntry[] {
  const baseDir = getConversationScratchDir(userId, conversationId);
  if (!fs.existsSync(baseDir)) return [];
  const entries: ScratchFileEntry[] = [];
  walkWorkspaceFiles(baseDir, baseDir, "", entries);
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return entries;
}

export function getWorkspaceUsage(
  userId: string,
  conversationId: string,
): { fileCount: number; totalBytes: number } {
  const files = listScratchFiles(userId, conversationId);
  return {
    fileCount: files.length,
    totalBytes: files.reduce((sum, f) => sum + f.sizeBytes, 0),
  };
}

export function readScratchFile(
  userId: string,
  conversationId: string,
  rawPath: string,
  options: { startLine?: number; maxLines?: number; maxChars?: number } = {},
): ScratchReadResult {
  const relPath = normalizeScratchRelPath(rawPath);
  const baseDir = getConversationScratchDir(userId, conversationId);
  const absPath = assertNoSymlinkChain(baseDir, relPath);

  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
    throw new Error(`Workspace file "${relPath}" not found.`);
  }

  const rawText = fs.readFileSync(absPath, "utf8");
  const lines = rawText.split(/\r?\n/);
  const totalLines = lines.length;
  const startLine = Math.max(1, Math.min(totalLines, Math.floor(options.startLine ?? 1)));
  const maxLines = Math.max(1, Math.min(500, Math.floor(options.maxLines ?? 200)));
  const maxChars = Math.max(500, Math.min(20_000, Math.floor(options.maxChars ?? 16_000)));

  const slicedLines = lines.slice(startLine - 1, startLine - 1 + maxLines);
  let joined = slicedLines.join("\n");
  let truncatedByChars = false;
  if (joined.length > maxChars) {
    joined = joined.slice(0, maxChars);
    truncatedByChars = true;
  }
  const endLine = startLine + slicedLines.length - 1;

  return {
    path: relPath,
    totalLines,
    totalChars: rawText.length,
    startLine,
    endLine,
    hasMore: endLine < totalLines || truncatedByChars,
    content: joined,
  };
}

export function readScratchFileBuffer(
  userId: string,
  conversationId: string,
  rawPath: string,
): { path: string; data: Buffer; sizeBytes: number } {
  const relPath = normalizeScratchRelPath(rawPath);
  const baseDir = getConversationScratchDir(userId, conversationId);
  const absPath = assertNoSymlinkChain(baseDir, relPath);
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
    throw new Error(`Workspace file "${relPath}" not found.`);
  }
  const data = fs.readFileSync(absPath);
  return { path: relPath, data, sizeBytes: data.length };
}

export function readScratchFileRaw(
  userId: string,
  conversationId: string,
  rawPath: string,
): { path: string; content: string; sizeBytes: number } {
  const { path: relPath, data, sizeBytes } = readScratchFileBuffer(
    userId,
    conversationId,
    rawPath,
  );
  return { path: relPath, content: data.toString("utf8"), sizeBytes };
}

export function writeScratchBinaryFile(
  userId: string,
  conversationId: string,
  rawPath: string,
  buf: Buffer,
  limits: {
    maxFileBytes?: number;
    maxConvBytes?: number;
    maxConvFiles?: number;
  } = {},
): ScratchFileEntry {
  const relPath = normalizeScratchRelPath(rawPath);
  const maxFileBytes = limits.maxFileBytes ?? MAX_SCRATCH_FILE_BYTES;
  const maxConvBytes = limits.maxConvBytes ?? MAX_CONVERSATION_SCRATCH_BYTES;
  const maxConvFiles = limits.maxConvFiles ?? MAX_CONVERSATION_SCRATCH_FILES;

  if (buf.length > maxFileBytes) {
    throw new Error(
      `File "${relPath}" (${buf.length} bytes) exceeds max file size (${maxFileBytes} bytes).`,
    );
  }

  const baseDir = getConversationScratchDir(userId, conversationId);
  fs.mkdirSync(baseDir, { recursive: true });
  const absPath = assertNoSymlinkChain(baseDir, relPath);

  const existingFiles = listScratchFiles(userId, conversationId);
  const existingEntry = existingFiles.find((f) => f.path === relPath);
  const nextCount = existingEntry ? existingFiles.length : existingFiles.length + 1;
  const nextBytes =
    existingFiles.reduce((sum, f) => sum + f.sizeBytes, 0) -
    (existingEntry?.sizeBytes ?? 0) +
    buf.length;

  if (nextCount > maxConvFiles) {
    throw new Error(
      `Workspace file count limit exceeded (max ${maxConvFiles} files per conversation).`,
    );
  }
  if (nextBytes > maxConvBytes) {
    throw new Error(
      `Workspace size limit exceeded (max ${maxConvBytes} bytes per conversation).`,
    );
  }

  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, buf);
  touchDirQuietly(baseDir);

  const st = fs.statSync(absPath);
  return { path: relPath, sizeBytes: st.size, updatedAtMs: st.mtimeMs };
}

export function writeScratchFile(
  userId: string,
  conversationId: string,
  rawPath: string,
  content: string,
  limits: {
    maxFileBytes?: number;
    maxConvBytes?: number;
    maxConvFiles?: number;
  } = {},
): ScratchFileEntry {
  return writeScratchBinaryFile(
    userId,
    conversationId,
    rawPath,
    Buffer.from(content, "utf8"),
    limits,
  );
}

export function editScratchFile(
  userId: string,
  conversationId: string,
  rawPath: string,
  input: { target: string; replacement: string; replaceAll?: boolean },
): { entry: ScratchFileEntry; replacements: number } {
  if (!input.target) {
    throw new Error("Edit target text cannot be empty.");
  }
  const existing = readScratchFileRaw(userId, conversationId, rawPath);
  if (!existing.content.includes(input.target)) {
    throw new Error(`Target text not found in "${existing.path}".`);
  }

  let nextContent: string;
  let replacements = 0;
  if (input.replaceAll) {
    const parts = existing.content.split(input.target);
    replacements = parts.length - 1;
    nextContent = parts.join(input.replacement);
  } else {
    const idx = existing.content.indexOf(input.target);
    replacements = 1;
    nextContent =
      existing.content.slice(0, idx) +
      input.replacement +
      existing.content.slice(idx + input.target.length);
  }

  const entry = writeScratchFile(userId, conversationId, existing.path, nextContent);
  return { entry, replacements };
}

export function deleteScratchFile(
  userId: string,
  conversationId: string,
  rawPath: string,
): boolean {
  const relPath = normalizeScratchRelPath(rawPath);
  const baseDir = getConversationScratchDir(userId, conversationId);
  const absPath = assertNoSymlinkChain(baseDir, relPath);
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
    return false;
  }
  fs.unlinkSync(absPath);
  pruneEmptyParents(path.dirname(absPath), baseDir);
  touchDirQuietly(baseDir);
  return true;
}

export function loadScratchSnapshot(
  userId: string,
  conversationId: string,
  maxTotalBytes = 12 * 1024 * 1024,
): { files: Record<string, string>; skipped: string[] } {
  const entries = listScratchFiles(userId, conversationId);
  const files: Record<string, string> = {};
  const skipped: string[] = [];
  let runningBytes = 0;

  for (const entry of entries) {
    if (runningBytes + entry.sizeBytes > maxTotalBytes) {
      skipped.push(entry.path);
      continue;
    }
    try {
      const raw = readScratchFileRaw(userId, conversationId, entry.path);
      files[raw.path] = raw.content;
      runningBytes += raw.sizeBytes;
    } catch {
      skipped.push(entry.path);
    }
  }

  return { files, skipped };
}

export function applyScratchDelta(
  userId: string,
  conversationId: string,
  updatedFiles: Record<string, string>,
  deletedPaths: string[] = [],
): { written: string[]; deleted: string[]; rejected: string[] } {
  const written: string[] = [];
  const deleted: string[] = [];
  const rejected: string[] = [];

  for (const rawDel of deletedPaths) {
    try {
      if (deleteScratchFile(userId, conversationId, rawDel)) {
        deleted.push(rawDel);
      }
    } catch {
      rejected.push(rawDel);
    }
  }

  for (const [rawPath, content] of Object.entries(updatedFiles)) {
    if (typeof content !== "string") {
      rejected.push(rawPath);
      continue;
    }
    try {
      const entry = writeScratchFile(userId, conversationId, rawPath, content);
      written.push(entry.path);
    } catch {
      rejected.push(rawPath);
    }
  }

  return { written, deleted, rejected };
}

export function touchScratchWorkspace(
  userId: string,
  conversationId: string,
): void {
  try {
    const baseDir = getConversationScratchDir(userId, conversationId);
    if (fs.existsSync(baseDir)) {
      touchDirQuietly(baseDir);
    }
  } catch {
    // ignore
  }
}

export function copyScratchWorkspace(
  userId: string,
  sourceConversationId: string,
  targetConversationId: string,
): number {
  const entries = listScratchFiles(userId, sourceConversationId);
  if (entries.length === 0) return 0;
  let copied = 0;
  for (const entry of entries) {
    try {
      const raw = readScratchFileRaw(userId, sourceConversationId, entry.path);
      writeScratchFile(userId, targetConversationId, raw.path, raw.content);
      copied++;
    } catch {
      // skip files exceeding limits or unreadable
    }
  }
  return copied;
}

export function deleteScratchWorkspace(
  userId: string,
  conversationId: string,
): boolean {
  try {
    const baseDir = getConversationScratchDir(userId, conversationId);
    if (!fs.existsSync(baseDir)) return false;
    fs.rmSync(baseDir, { recursive: true, force: true });
    pruneEmptyParents(path.dirname(baseDir), path.resolve(getScratchRootDir()));
    return true;
  } catch {
    return false;
  }
}

function touchDirQuietly(dirPath: string): void {
  try {
    const now = new Date();
    fs.utimesSync(dirPath, now, now);
  } catch {
    // ignore
  }
}

function pruneEmptyParents(dirPath: string, stopAt: string): void {
  let current = path.resolve(dirPath);
  const boundary = path.resolve(stopAt);
  while (current.startsWith(boundary + path.sep)) {
    try {
      if (fs.readdirSync(current).length > 0) break;
      fs.rmdirSync(current);
      current = path.dirname(current);
    } catch {
      break;
    }
  }
}
