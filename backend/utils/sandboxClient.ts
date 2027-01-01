import fs from "fs";
import http from "http";
import https from "https";
import path from "path";
import {
  DocumentArtifactRecord,
  getDocumentForUser,
  listDocumentsForUser,
  sanitizeFilename,
} from "./documentStore";

const TEXT_UPLOAD_FORMATS = new Set([
  "txt",
  "md",
  "json",
  "csv",
  "tsv",
  "html",
  "code",
]);

const MAX_SINGLE_UPLOAD_STAGE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_UPLOAD_STAGE_BYTES = 8 * 1024 * 1024;

export interface StagedUploadInfo {
  virtualPath: string;
  documentId: string;
  originalFilename: string;
  format: string;
  sizeBytes: number;
  extracted: boolean;
}

export interface SandboxRunRequest {
  userId: string;
  scriptPath: string;
  args?: string[];
  files: Record<string, string>;
  readOnlyFiles: Record<string, string>;
  timeoutMs?: number;
}

export interface SandboxHealthStatus {
  configured: boolean;
  healthy: boolean;
  status: "ok" | "not_configured" | "unreachable" | "worker_image_missing" | "error";
  image?: string;
  active?: number;
  queued?: number;
  maxConcurrent?: number;
  maxQueue?: number;
  error?: string;
}

export interface SandboxRunResponse {
  ok: boolean;
  exitCode: number;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  files: Record<string, string>;
  binaryFiles: Record<string, string>;
  deletedPaths: string[];
  warnings: string[];
}

export function getSandboxUrl(): string | null {
  const raw = (process.env.SANDBOX_URL || "").trim().replace(/\/+$/, "");
  return raw || null;
}

export function isSandboxExecutionEnabled(): boolean {
  return getSandboxUrl() !== null;
}

export function checkSandboxHealth(timeoutMs = 1500): Promise<SandboxHealthStatus> {
  const baseUrl = getSandboxUrl();
  if (!baseUrl) {
    return Promise.resolve({
      configured: false,
      healthy: false,
      status: "not_configured",
    });
  }

  let parsed: URL;
  try {
    parsed = new URL(`${baseUrl}/health`);
  } catch (err: any) {
    return Promise.resolve({
      configured: true,
      healthy: false,
      status: "error",
      error: err?.message || "Invalid SANDBOX_URL",
    });
  }

  const transport = parsed.protocol === "https:" ? https : http;
  return new Promise((resolve) => {
    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: "GET",
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let data: any = {};
          try {
            data = raw ? JSON.parse(raw) : {};
          } catch {
            // ignore
          }
          const ok = (res.statusCode || 0) === 200 && data?.status === "ok";
          resolve({
            configured: true,
            healthy: ok,
            status: ok
              ? "ok"
              : data?.status === "worker_image_missing"
                ? "worker_image_missing"
                : "error",
            image: typeof data?.image === "string" ? data.image : undefined,
            active: typeof data?.active === "number" ? data.active : undefined,
            queued: typeof data?.queued === "number" ? data.queued : undefined,
            maxConcurrent:
              typeof data?.maxConcurrent === "number"
                ? data.maxConcurrent
                : undefined,
            maxQueue:
              typeof data?.maxQueue === "number" ? data.maxQueue : undefined,
            ...(!ok && data?.error ? { error: String(data.error) } : {}),
          });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({
        configured: true,
        healthy: false,
        status: "unreachable",
        error: "Sandbox health check timed out",
      });
    });
    req.on("error", (err) => {
      resolve({
        configured: true,
        healthy: false,
        status: "unreachable",
        error: err?.message || "Sandbox unreachable",
      });
    });
    req.end();
  });
}

function readUploadTextForStaging(
  doc: DocumentArtifactRecord,
  userId: string,
): { text: string; extracted: boolean } | null {
  if (TEXT_UPLOAD_FORMATS.has(doc.format)) {
    const found = getDocumentForUser(doc.id, userId);
    if (found && fs.existsSync(found.diskPath)) {
      try {
        const st = fs.statSync(found.diskPath);
        if (st.size <= MAX_SINGLE_UPLOAD_STAGE_BYTES) {
          return { text: fs.readFileSync(found.diskPath, "utf8"), extracted: false };
        }
      } catch {
        // fall back to extractedText
      }
    }
    if (doc.extractedText) {
      return {
        text: doc.extractedText.slice(0, MAX_SINGLE_UPLOAD_STAGE_BYTES),
        extracted: false,
      };
    }
    return null;
  }

  if (doc.extractedText && doc.extractedText.length > 0) {
    return {
      text: doc.extractedText.slice(0, MAX_SINGLE_UPLOAD_STAGE_BYTES),
      extracted: true,
    };
  }
  return null;
}

/**
 * Builds the read-only `uploads/` virtual file map for a conversation so scripts
 * and `workspace_read` can inspect uploaded files deterministically.
 */
export function buildReadOnlyUploadsSnapshot(
  userId: string,
  conversationId: string,
  maxTotalBytes = MAX_TOTAL_UPLOAD_STAGE_BYTES,
): {
  readOnlyFiles: Record<string, string>;
  manifest: StagedUploadInfo[];
} {
  const docs = listDocumentsForUser(userId, {
    conversationId,
    direction: "upload",
    limit: 30,
  });

  const readOnlyFiles: Record<string, string> = {};
  const manifest: StagedUploadInfo[] = [];
  const usedNames = new Set<string>();
  let totalBytes = 0;

  // Iterate oldest -> newest so numbering is stable across turns
  for (const doc of [...docs].reverse()) {
    const staged = readUploadTextForStaging(doc, userId);
    if (!staged) continue;
    const byteLen = Buffer.byteLength(staged.text, "utf8");
    if (totalBytes + byteLen > maxTotalBytes) continue;

    const safeBase = sanitizeFilename(doc.filename, `${doc.id}.txt`);
    const baseName = staged.extracted ? `${safeBase}.extracted.txt` : safeBase;
    let candidate = baseName;
    let suffix = 2;
    while (usedNames.has(candidate.toLowerCase())) {
      const ext = path.extname(baseName);
      const stem = ext ? baseName.slice(0, -ext.length) : baseName;
      candidate = `${stem}-${suffix}${ext}`;
      suffix++;
    }
    usedNames.add(candidate.toLowerCase());

    const virtualPath = `uploads/${candidate}`;
    readOnlyFiles[virtualPath] = staged.text;
    manifest.push({
      virtualPath,
      documentId: doc.id,
      originalFilename: doc.filename,
      format: doc.format,
      sizeBytes: byteLen,
      extracted: staged.extracted,
    });
    totalBytes += byteLen;
  }

  return { readOnlyFiles, manifest };
}

export function executeInSandbox(
  payload: SandboxRunRequest,
  signal?: AbortSignal,
): Promise<SandboxRunResponse> {
  const baseUrl = getSandboxUrl();
  if (!baseUrl) {
    return Promise.reject(
      new Error("Sandbox execution is disabled (SANDBOX_URL is not configured)."),
    );
  }

  const parsed = new URL(`${baseUrl}/run`);
  const transport = parsed.protocol === "https:" ? https : http;
  const authToken = (process.env.SANDBOX_AUTH_TOKEN || "").trim();
  const bodyBuf = Buffer.from(JSON.stringify(payload), "utf8");

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("Sandbox execution aborted."));
      return;
    }

    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": bodyBuf.length,
          ...(authToken ? { "X-Sandbox-Token": authToken } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          cleanupAbort();
          const raw = Buffer.concat(chunks).toString("utf8");
          let data: any;
          try {
            data = raw ? JSON.parse(raw) : {};
          } catch {
            reject(
              new Error(`Sandbox returned non-JSON response (HTTP ${res.statusCode}).`),
            );
            return;
          }

          if ((res.statusCode || 0) >= 400) {
            reject(
              new Error(
                data?.error || `Sandbox request failed (HTTP ${res.statusCode}).`,
              ),
            );
            return;
          }

          resolve({
            ok: Boolean(data.ok),
            exitCode: typeof data.exitCode === "number" ? data.exitCode : -1,
            timedOut: Boolean(data.timedOut),
            stdout: typeof data.stdout === "string" ? data.stdout : "",
            stderr: typeof data.stderr === "string" ? data.stderr : "",
            stdoutTruncated: Boolean(data.stdoutTruncated),
            stderrTruncated: Boolean(data.stderrTruncated),
            files:
              data.files && typeof data.files === "object" ? data.files : {},
            binaryFiles:
              data.binaryFiles && typeof data.binaryFiles === "object"
                ? data.binaryFiles
                : {},
            deletedPaths: Array.isArray(data.deletedPaths)
              ? data.deletedPaths.filter((p: unknown) => typeof p === "string")
              : [],
            warnings: Array.isArray(data.warnings)
              ? data.warnings.filter((w: unknown) => typeof w === "string")
              : [],
          });
        });
      },
    );

    const onAbort = () => {
      req.destroy(new Error("Sandbox execution aborted."));
    };
    const cleanupAbort = () => {
      signal?.removeEventListener("abort", onAbort);
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    req.on("error", (err) => {
      cleanupAbort();
      reject(err);
    });

    req.write(bodyBuf);
    req.end();
  });
}
