import crypto from "node:crypto";
import http from "node:http";
import {
  checkWorkerImageExists,
  runInEphemeralContainer,
  sweepSandboxContainers,
} from "./dockerClient.mjs";

const PORT = parsePositiveInt(process.env.PORT, 4100);
const SANDBOX_IMAGE =
  process.env.SANDBOX_IMAGE || "local-llm-gateway-sandbox:latest";
const SANDBOX_AUTH_TOKEN = (process.env.SANDBOX_AUTH_TOKEN || "").trim();
const MAX_CONCURRENT = parsePositiveInt(process.env.SANDBOX_MAX_CONCURRENT, 2);
const MAX_QUEUE = parsePositiveInt(process.env.SANDBOX_MAX_QUEUE, 16);
const QUEUE_TIMEOUT_MS = parsePositiveInt(
  process.env.SANDBOX_QUEUE_TIMEOUT_MS,
  30_000,
);
const DEFAULT_TIMEOUT_MS = parsePositiveInt(
  process.env.SANDBOX_DEFAULT_TIMEOUT_MS,
  10_000,
);
const MAX_TIMEOUT_MS = parsePositiveInt(
  process.env.SANDBOX_MAX_TIMEOUT_MS,
  30_000,
);
const MAX_REQUEST_BYTES = 20 * 1024 * 1024;
const REAPER_INTERVAL_MS = 30_000;

function parsePositiveInt(raw, fallback) {
  const n = raw ? parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function timingSafeTokenMatch(expected, actual) {
  if (!expected) return true;
  if (!actual || typeof actual !== "string") return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// Bounded concurrency scheduler (max global slots + max 1 active container per user)
let activeCount = 0;
const activeUsers = new Set();
const waitQueue = [];

function tryDispatchQueue() {
  if (activeCount >= MAX_CONCURRENT) return;
  for (let i = 0; i < waitQueue.length; i++) {
    const entry = waitQueue[i];
    if (!activeUsers.has(entry.userKey)) {
      waitQueue.splice(i, 1);
      clearTimeout(entry.timer);
      entry.signal?.removeEventListener("abort", entry.onAbort);
      activeCount++;
      activeUsers.add(entry.userKey);
      entry.resolve();
      if (activeCount >= MAX_CONCURRENT) return;
      i--;
    }
  }
}

function acquireSlot(userKey, signal) {
  if (activeCount < MAX_CONCURRENT && !activeUsers.has(userKey)) {
    activeCount++;
    activeUsers.add(userKey);
    return Promise.resolve();
  }
  if (waitQueue.length >= MAX_QUEUE) {
    const err = new Error("Sandbox queue is full. Please retry shortly.");
    err.statusCode = 503;
    return Promise.reject(err);
  }

  return new Promise((resolve, reject) => {
    const entry = {
      userKey,
      resolve,
      reject,
      signal,
      timer: null,
      onAbort: null,
    };

    const removeEntry = () => {
      const idx = waitQueue.indexOf(entry);
      if (idx !== -1) waitQueue.splice(idx, 1);
      clearTimeout(entry.timer);
      signal?.removeEventListener("abort", entry.onAbort);
    };

    entry.onAbort = () => {
      removeEntry();
      const err = new Error("Request aborted while waiting for sandbox slot.");
      err.statusCode = 499;
      reject(err);
    };

    entry.timer = setTimeout(() => {
      removeEntry();
      const err = new Error("Timed out waiting for an available sandbox slot.");
      err.statusCode = 503;
      reject(err);
    }, QUEUE_TIMEOUT_MS);

    if (signal) {
      if (signal.aborted) {
        clearTimeout(entry.timer);
        const err = new Error("Request aborted.");
        err.statusCode = 499;
        reject(err);
        return;
      }
      signal.addEventListener("abort", entry.onAbort, { once: true });
    }

    waitQueue.push(entry);
  });
}

function releaseSlot(userKey) {
  activeCount = Math.max(0, activeCount - 1);
  activeUsers.delete(userKey);
  tryDispatchQueue();
}

function sendJson(res, statusCode, body) {
  if (res.writableEnded || res.destroyed) return;
  const data = Buffer.from(JSON.stringify(body), "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": data.length,
  });
  res.end(data);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_REQUEST_BYTES) {
        const err = new Error("Request payload too large.");
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        const err = new Error("Invalid JSON body.");
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  // Block browser-originated requests (CSRF / DNS rebinding protection)
  if (req.headers.origin) {
    sendJson(res, 403, { error: "Browser Origin requests are forbidden." });
    return;
  }

  if (req.method === "GET" && req.url === "/health") {
    const imageReady = await checkWorkerImageExists(SANDBOX_IMAGE);
    sendJson(res, imageReady ? 200 : 503, {
      status: imageReady ? "ok" : "worker_image_missing",
      image: SANDBOX_IMAGE,
      active: activeCount,
      queued: waitQueue.length,
      maxConcurrent: MAX_CONCURRENT,
      maxQueue: MAX_QUEUE,
    });
    return;
  }

  if (req.method !== "POST" || req.url !== "/run") {
    sendJson(res, 404, { error: "Not found." });
    return;
  }

  if (
    SANDBOX_AUTH_TOKEN &&
    !timingSafeTokenMatch(
      SANDBOX_AUTH_TOKEN,
      String(req.headers["x-sandbox-token"] || ""),
    )
  ) {
    sendJson(res, 401, { error: "Unauthorized sandbox request." });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, err.statusCode || 400, { error: err.message });
    return;
  }

  const scriptPath =
    typeof body.scriptPath === "string" ? body.scriptPath.trim() : "";
  if (!scriptPath) {
    sendJson(res, 400, { error: "scriptPath is required." });
    return;
  }

  const userKey =
    typeof body.userId === "string" && body.userId.trim()
      ? body.userId.trim().slice(0, 96)
      : "anonymous";
  const rawTimeout = Number(body.timeoutMs);
  const timeoutMs = Number.isFinite(rawTimeout)
    ? Math.max(500, Math.min(MAX_TIMEOUT_MS, Math.floor(rawTimeout)))
    : DEFAULT_TIMEOUT_MS;

  const abortController = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  let slotAcquired = false;
  try {
    await acquireSlot(userKey, abortController.signal);
    slotAcquired = true;

    const result = await runInEphemeralContainer({
      imageName: SANDBOX_IMAGE,
      files: body.files && typeof body.files === "object" ? body.files : {},
      readOnlyFiles:
        body.readOnlyFiles && typeof body.readOnlyFiles === "object"
          ? body.readOnlyFiles
          : {},
      scriptPath,
      args: Array.isArray(body.args) ? body.args : [],
      timeoutMs,
      signal: abortController.signal,
    });

    sendJson(res, 200, result);
  } catch (err) {
    const code = err?.statusCode || (abortController.signal.aborted ? 499 : 500);
    sendJson(res, code, {
      ok: false,
      error: err?.message || "Sandbox execution failed.",
    });
  } finally {
    if (slotAcquired) {
      releaseSlot(userKey);
    }
  }
});

async function boot() {
  const swept = await sweepSandboxContainers({ all: true });
  if (swept > 0) {
    console.log(`[sandbox-manager] Swept ${swept} leftover sandbox container(s) on boot`);
  }

  const reaperTimer = setInterval(async () => {
    const expired = await sweepSandboxContainers({ all: false });
    if (expired > 0) {
      console.log(`[sandbox-manager] Reaped ${expired} expired sandbox container(s)`);
    }
  }, REAPER_INTERVAL_MS);
  reaperTimer.unref?.();

  server.listen(PORT, "0.0.0.0", () => {
    console.log(
      `[sandbox-manager] Listening on :${PORT} | image=${SANDBOX_IMAGE} | maxConcurrent=${MAX_CONCURRENT} | maxQueue=${MAX_QUEUE}`,
    );
  });

  const shutdown = async () => {
    clearInterval(reaperTimer);
    server.close();
    await sweepSandboxContainers({ all: true });
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

boot().catch((err) => {
  console.error("[sandbox-manager] Fatal boot error:", err);
  process.exit(1);
});
