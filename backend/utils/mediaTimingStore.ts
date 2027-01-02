import { getDb } from "../database";
import { selectModel } from "../config";

export type MediaTimingKind = "image" | "video";

export interface RecordMediaTimingInput {
  kind: MediaTimingKind;
  serverKey: string;
  model: string;
  width: number;
  height: number;
  numFrames?: number;
  steps?: number;
  twoStage?: boolean;
  hasAudio?: boolean;
  totalMs: number;
  ditMs?: number;
  vaeMs?: number;
}

export interface EstimateMediaRuntimeInput {
  kind: MediaTimingKind;
  model: string;
  serverKey?: string;
  width: number;
  height: number;
  numFrames?: number;
  steps?: number;
  twoStage?: boolean;
  hasAudio?: boolean;
  batchCount?: number;
}

export interface MediaRuntimeEstimate {
  known: boolean;
  exact: boolean;
  sampleCount: number;
  seconds: number | null;
  label: string;
  severity: "normal" | "warn";
  serverKey: string | null;
}

interface TimingRow {
  id: number;
  kind: MediaTimingKind;
  server_key: string;
  model: string;
  bucket_key: string;
  width: number;
  height: number;
  num_frames: number;
  steps: number;
  two_stage: number;
  has_audio: number;
  total_ms: number;
  dit_ms: number | null;
  vae_ms: number | null;
  created_at: number;
}

const ROLLING_WINDOW = 3;
let schemaReady = false;
let memIdCounter = 1;
const memoryFallbackRows: TimingRow[] = [];

export function normalizeServerKey(urlOrName: string): string {
  return urlOrName.trim().replace(/\/+$/, "").toLowerCase();
}

export function resolveServerKeyForModel(modelName: string, explicitServerKey?: string): string {
  if (explicitServerKey && explicitServerKey.trim()) {
    return normalizeServerKey(explicitServerKey);
  }
  const match = selectModel(modelName);
  if (match?.model?.url) {
    return normalizeServerKey(match.model.url);
  }
  return "default";
}

function defaultStepsForModel(kind: MediaTimingKind, model: string, steps?: number): number {
  if (typeof steps === "number" && Number.isFinite(steps) && steps > 0) {
    return Math.round(steps);
  }
  if (kind === "video") {
    return model.toLowerCase().includes("dev") ? 30 : 8;
  }
  return 0;
}

export function buildTimingBucketKey(input: {
  kind: MediaTimingKind;
  model: string;
  width: number;
  height: number;
  numFrames?: number;
  steps?: number;
  twoStage?: boolean;
  hasAudio?: boolean;
}): string {
  const w = Math.max(1, Math.round(input.width || 0));
  const h = Math.max(1, Math.round(input.height || 0));
  const s = defaultStepsForModel(input.kind, input.model, input.steps);
  if (input.kind === "video") {
    const f = Math.max(1, Math.round(input.numFrames || 49));
    const ts = input.twoStage ? 1 : 0;
    const au = input.hasAudio !== false ? 1 : 0;
    return `${w}x${h}|${f}f|s${s}|2s${ts}|a${au}`;
  }
  return `${w}x${h}|s${s}`;
}

function ensureTable(): ReturnType<typeof getDb> {
  const db = getDb();
  if (!db || typeof (db as any).exec !== "function") return null;
  if (!schemaReady) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS media_generation_timings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        server_key TEXT NOT NULL,
        model TEXT NOT NULL,
        bucket_key TEXT NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        num_frames INTEGER NOT NULL DEFAULT 1,
        steps INTEGER NOT NULL DEFAULT 0,
        two_stage INTEGER NOT NULL DEFAULT 0,
        has_audio INTEGER NOT NULL DEFAULT 0,
        total_ms REAL NOT NULL,
        dit_ms REAL,
        vae_ms REAL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_media_timings_bucket
        ON media_generation_timings (kind, server_key, model, bucket_key, id DESC);
      CREATE INDEX IF NOT EXISTS idx_media_timings_model
        ON media_generation_timings (kind, server_key, model, two_stage, id DESC);
    `);
    schemaReady = true;
  }
  return db;
}

export function clearMediaTimingsForTests(): void {
  memoryFallbackRows.length = 0;
  memIdCounter = 1;
  schemaReady = false;
  const db = getDb();
  if (db && typeof (db as any).exec === "function") {
    try {
      db.exec("DELETE FROM media_generation_timings");
    } catch {
      // table may not exist yet
    }
  }
}

export function recordMediaTiming(input: RecordMediaTimingInput): void {
  if (!Number.isFinite(input.totalMs) || input.totalMs < 100) return;
  if (!input.model || !input.width || !input.height) return;

  const serverKey = normalizeServerKey(input.serverKey || "default");
  const modelKey = input.model.trim();
  const numFrames = input.kind === "video" ? Math.max(1, Math.round(input.numFrames || 49)) : 1;
  const steps = defaultStepsForModel(input.kind, modelKey, input.steps);
  const twoStage = input.twoStage ? 1 : 0;
  const hasAudio = input.kind === "video" ? (input.hasAudio !== false ? 1 : 0) : 0;
  const bucketKey = buildTimingBucketKey({
    kind: input.kind,
    model: modelKey,
    width: input.width,
    height: input.height,
    numFrames,
    steps,
    twoStage: twoStage === 1,
    hasAudio: hasAudio === 1,
  });
  const now = Date.now();

  const db = ensureTable();
  if (db) {
    try {
      db.prepare(
        `INSERT INTO media_generation_timings
          (kind, server_key, model, bucket_key, width, height, num_frames, steps, two_stage, has_audio, total_ms, dit_ms, vae_ms, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.kind,
        serverKey,
        modelKey,
        bucketKey,
        Math.round(input.width),
        Math.round(input.height),
        numFrames,
        steps,
        twoStage,
        hasAudio,
        input.totalMs,
        typeof input.ditMs === "number" && Number.isFinite(input.ditMs) ? input.ditMs : null,
        typeof input.vaeMs === "number" && Number.isFinite(input.vaeMs) ? input.vaeMs : null,
        now,
      );

      // Keep only the rolling last 3 runs per exact (kind, server_key, model, bucket_key)
      db.prepare(
        `DELETE FROM media_generation_timings
         WHERE kind = ? AND server_key = ? AND model = ? AND bucket_key = ?
           AND id NOT IN (
             SELECT id FROM media_generation_timings
             WHERE kind = ? AND server_key = ? AND model = ? AND bucket_key = ?
             ORDER BY id DESC LIMIT ?
           )`,
      ).run(
        input.kind,
        serverKey,
        modelKey,
        bucketKey,
        input.kind,
        serverKey,
        modelKey,
        bucketKey,
        ROLLING_WINDOW,
      );
      return;
    } catch {
      // fall through to memory fallback if DB is mocked in unit tests
    }
  }

  memoryFallbackRows.push({
    id: memIdCounter++,
    kind: input.kind,
    server_key: serverKey,
    model: modelKey,
    bucket_key: bucketKey,
    width: Math.round(input.width),
    height: Math.round(input.height),
    num_frames: numFrames,
    steps,
    two_stage: twoStage,
    has_audio: hasAudio,
    total_ms: input.totalMs,
    dit_ms: typeof input.ditMs === "number" ? input.ditMs : null,
    vae_ms: typeof input.vaeMs === "number" ? input.vaeMs : null,
    created_at: now,
  });

  // Prune to last 3 for this exact bucket in memory fallback
  const matching = memoryFallbackRows.filter(
    (r) =>
      r.kind === input.kind &&
      r.server_key === serverKey &&
      r.model === modelKey &&
      r.bucket_key === bucketKey,
  );
  if (matching.length > ROLLING_WINDOW) {
    const dropIds = new Set(
      matching
        .sort((a, b) => a.id - b.id)
        .slice(0, matching.length - ROLLING_WINDOW)
        .map((r) => r.id),
    );
    for (let i = memoryFallbackRows.length - 1; i >= 0; i--) {
      if (dropIds.has(memoryFallbackRows[i].id)) memoryFallbackRows.splice(i, 1);
    }
  }
}

export function formatRoughDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "~1s";
  const s = Math.max(1, Math.round(sec));
  if (s < 60) return `~${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (rem < 5) return `~${m}m`;
  return `~${m}m ${rem}s`;
}

function workScore(row: {
  kind: MediaTimingKind;
  width: number;
  height: number;
  numFrames: number;
  steps: number;
  twoStage: boolean;
  isDev: boolean;
}): number {
  const mp = Math.max(0.15, (row.width * row.height) / 1_000_000);
  const steps = Math.max(1, row.steps || (row.kind === "video" ? (row.isDev ? 30 : 8) : 20));
  if (row.kind === "image") {
    return mp * steps;
  }
  const fLat = Math.max(1, Math.floor((Math.max(9, row.numFrames) - 1) / 8) + 1);
  const fullSv = fLat * Math.max(1, Math.round(row.width / 32)) * Math.max(1, Math.round(row.height / 32));
  // With RDNA4 WMMA FlashAttention, linear GEMMs dominate; keep a mild attention term
  const perStep = fullSv + (fullSv * fullSv) / 18000;
  if (row.twoStage && row.width >= 256 && row.height >= 256) {
    const halfSv = Math.max(1, fullSv / 4);
    const halfStep = halfSv + (halfSv * halfSv) / 18000;
    const s2Steps = row.isDev ? 8 : 3;
    return steps * halfStep + s2Steps * perStep;
  }
  return steps * perStep;
}

function queryExactRows(
  kind: MediaTimingKind,
  serverKey: string,
  model: string,
  bucketKey: string,
): TimingRow[] {
  const db = ensureTable();
  if (db) {
    try {
      return db
        .prepare(
          `SELECT * FROM media_generation_timings
           WHERE kind = ? AND server_key = ? AND model = ? AND bucket_key = ?
           ORDER BY id DESC LIMIT ?`,
        )
        .all(kind, serverKey, model, bucketKey, ROLLING_WINDOW) as TimingRow[];
    } catch {
      // fall through
    }
  }
  return memoryFallbackRows
    .filter(
      (r) =>
        r.kind === kind &&
        r.server_key === serverKey &&
        r.model === model &&
        r.bucket_key === bucketKey,
    )
    .sort((a, b) => b.id - a.id)
    .slice(0, ROLLING_WINDOW);
}

function queryModelRows(
  kind: MediaTimingKind,
  serverKey: string,
  model: string,
  twoStage: number,
): TimingRow[] {
  const db = ensureTable();
  if (db) {
    try {
      const sameMode = db
        .prepare(
          `SELECT * FROM media_generation_timings
           WHERE kind = ? AND server_key = ? AND model = ? AND two_stage = ?
           ORDER BY id DESC LIMIT ?`,
        )
        .all(kind, serverKey, model, twoStage, ROLLING_WINDOW) as TimingRow[];
      if (sameMode.length > 0) return sameMode;
      return db
        .prepare(
          `SELECT * FROM media_generation_timings
           WHERE kind = ? AND server_key = ? AND model = ?
           ORDER BY id DESC LIMIT ?`,
        )
        .all(kind, serverKey, model, ROLLING_WINDOW) as TimingRow[];
    } catch {
      // fall through
    }
  }
  const all = memoryFallbackRows
    .filter((r) => r.kind === kind && r.server_key === serverKey && r.model === model)
    .sort((a, b) => b.id - a.id);
  const sameMode = all.filter((r) => r.two_stage === twoStage);
  return (sameMode.length > 0 ? sameMode : all).slice(0, ROLLING_WINDOW);
}

export function estimateMediaRuntime(input: EstimateMediaRuntimeInput): MediaRuntimeEstimate {
  const model = (input.model || "").trim();
  if (!model || !input.width || !input.height) {
    return {
      known: false,
      exact: false,
      sampleCount: 0,
      seconds: null,
      label: "Est. unknown",
      severity: "normal",
      serverKey: null,
    };
  }

  const serverKey = resolveServerKeyForModel(model, input.serverKey);
  const batchCount = Math.max(1, Math.round(input.batchCount || 1));
  const numFrames = input.kind === "video" ? Math.max(1, Math.round(input.numFrames || 49)) : 1;
  const steps = defaultStepsForModel(input.kind, model, input.steps);
  const twoStage = Boolean(input.twoStage);
  const hasAudio = input.kind === "video" ? input.hasAudio !== false : false;
  const bucketKey = buildTimingBucketKey({
    kind: input.kind,
    model,
    width: input.width,
    height: input.height,
    numFrames,
    steps,
    twoStage,
    hasAudio,
  });

  // 1. Exact rolling-3 bucket match on this exact (server, model, dims, frames/steps, flags)
  const exactRows = queryExactRows(input.kind, serverKey, model, bucketKey);
  if (exactRows.length > 0) {
    const avgMs = exactRows.reduce((acc, r) => acc + r.total_ms, 0) / exactRows.length;
    const totalSec = (avgMs / 1000) * batchCount;
    const suffix =
      input.kind === "image" && batchCount > 1 ? ` (${batchCount} images)` : "";
    return {
      known: true,
      exact: true,
      sampleCount: exactRows.length,
      seconds: totalSec,
      label: `Est. ${formatRoughDuration(totalSec)}${suffix}`,
      severity: totalSec >= (input.kind === "video" ? 240 : 180) ? "warn" : "normal",
      serverKey,
    };
  }

  // 2. Scaled match from last 3 runs on the SAME (server, model)
  const modelRows = queryModelRows(input.kind, serverKey, model, twoStage ? 1 : 0);
  if (modelRows.length > 0) {
    const isDev = model.toLowerCase().includes("dev");
    const targetWork = workScore({
      kind: input.kind,
      width: input.width,
      height: input.height,
      numFrames,
      steps,
      twoStage,
      isDev,
    });
    const overheadSec = input.kind === "video" ? (isDev ? 4.0 : 2.5) : 1.5;
    const rates: number[] = [];
    for (const r of modelRows) {
      const rw = workScore({
        kind: input.kind,
        width: r.width,
        height: r.height,
        numFrames: r.num_frames,
        steps: r.steps,
        twoStage: r.two_stage === 1,
        isDev,
      });
      if (rw > 0) {
        const netSec = Math.max(0.25, r.total_ms / 1000 - overheadSec);
        rates.push(netSec / rw);
      }
    }
    if (rates.length > 0) {
      const avgRate = rates.reduce((a, b) => a + b, 0) / rates.length;
      const singleSec = overheadSec + avgRate * targetWork;
      const totalSec = singleSec * batchCount;
      const suffix =
        input.kind === "image" && batchCount > 1
          ? ` (${batchCount} images, scaled)`
          : " (scaled)";
      return {
        known: true,
        exact: false,
        sampleCount: rates.length,
        seconds: totalSec,
        label: `Est. ${formatRoughDuration(totalSec)}${suffix}`,
        severity: totalSec >= (input.kind === "video" ? 240 : 180) ? "warn" : "normal",
        serverKey,
      };
    }
  }

  // 3. No runs recorded yet on this (server, model) — never invent fake guesses
  return {
    known: false,
    exact: false,
    sampleCount: 0,
    seconds: null,
    label: "Est. unknown (first run)",
    severity: "normal",
    serverKey,
  };
}
