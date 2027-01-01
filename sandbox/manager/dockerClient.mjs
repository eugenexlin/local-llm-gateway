import crypto from "node:crypto";
import http from "node:http";
import net from "node:net";

const DOCKER_API_VERSION = "v1.41";
export const SANDBOX_LABEL_KEY = "llm-gateway.sandbox";
export const SANDBOX_EXPIRES_KEY = "llm-gateway.expires-at";

const MAX_ATTACH_STDOUT_BYTES = 24 * 1024 * 1024;
const MAX_ATTACH_STDERR_BYTES = 256 * 1024;

export function getDockerSocketPath() {
  return process.env.DOCKER_SOCKET_PATH || "/var/run/docker.sock";
}

function dockerJsonRequest(method, apiPath, bodyObj) {
  return new Promise((resolve, reject) => {
    const payload = bodyObj !== undefined ? JSON.stringify(bodyObj) : null;
    const req = http.request(
      {
        socketPath: getDockerSocketPath(),
        path: `/${DOCKER_API_VERSION}${apiPath}`,
        method,
        headers: payload
          ? {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(payload),
            }
          : {},
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let parsed = null;
          if (raw) {
            try {
              parsed = JSON.parse(raw);
            } catch {
              parsed = raw;
            }
          }
          resolve({ statusCode: res.statusCode || 0, body: parsed, raw });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * Opens a hijacked Docker `/attach` TCP stream before starting the container,
 * allowing bidirectional stdin (write + half-close EOF) and multiplexed
 * 8-byte-framed stdout/stderr reading with zero volumes or bind mounts.
 */
function openContainerAttachStream(containerId) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(getDockerSocketPath());
    let upgraded = false;
    let headerBuf = Buffer.alloc(0);
    let frameBuf = Buffer.alloc(0);

    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let doneResolve;
    let doneReject;
    const donePromise = new Promise((res, rej) => {
      doneResolve = res;
      doneReject = rej;
    });

    const consumeFrames = (chunk) => {
      if (!chunk || chunk.length === 0) return;
      frameBuf = frameBuf.length ? Buffer.concat([frameBuf, chunk]) : chunk;

      while (frameBuf.length >= 8) {
        const streamType = frameBuf[0];
        const frameLen = frameBuf.readUInt32BE(4);
        if (frameBuf.length < 8 + frameLen) break;

        const payload = frameBuf.subarray(8, 8 + frameLen);
        frameBuf = frameBuf.subarray(8 + frameLen);

        if (streamType === 1) {
          if (stdoutBytes < MAX_ATTACH_STDOUT_BYTES) {
            const take = payload.subarray(0, MAX_ATTACH_STDOUT_BYTES - stdoutBytes);
            stdoutChunks.push(take);
            stdoutBytes += take.length;
          }
        } else if (streamType === 2) {
          if (stderrBytes < MAX_ATTACH_STDERR_BYTES) {
            const take = payload.subarray(0, MAX_ATTACH_STDERR_BYTES - stderrBytes);
            stderrChunks.push(take);
            stderrBytes += take.length;
          }
        }
      }
    };

    socket.on("connect", () => {
      const reqLines = [
        `POST /${DOCKER_API_VERSION}/containers/${encodeURIComponent(containerId)}/attach?stream=1&stdin=1&stdout=1&stderr=1 HTTP/1.1`,
        "Host: localhost",
        "Connection: Upgrade",
        "Upgrade: tcp",
        "",
        "",
      ].join("\r\n");
      socket.write(reqLines);
    });

    socket.on("data", (chunk) => {
      if (!upgraded) {
        headerBuf = Buffer.concat([headerBuf, chunk]);
        const sepIdx = headerBuf.indexOf("\r\n\r\n");
        if (sepIdx === -1) return;

        const headerText = headerBuf.subarray(0, sepIdx).toString("utf8");
        const firstLine = headerText.split("\r\n")[0] || "";
        if (!firstLine.includes(" 101 ") && !firstLine.includes(" 200 ")) {
          socket.destroy();
          reject(new Error(`Docker attach failed: ${firstLine}`));
          return;
        }

        upgraded = true;
        const remainder = headerBuf.subarray(sepIdx + 4);
        headerBuf = Buffer.alloc(0);
        consumeFrames(remainder);

        resolve({
          sendStdinAndClose(buf) {
            socket.write(buf);
            socket.end();
          },
          destroy() {
            socket.destroy();
          },
          waitForEnd() {
            return donePromise;
          },
        });
        return;
      }

      consumeFrames(chunk);
    });

    socket.on("end", () => {
      doneResolve({
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });

    socket.on("close", () => {
      doneResolve({
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });

    socket.on("error", (err) => {
      if (!upgraded) {
        reject(err);
      } else {
        doneReject(err);
      }
    });
  });
}

async function forceRemoveContainer(containerId) {
  try {
    await dockerJsonRequest(
      "POST",
      `/containers/${encodeURIComponent(containerId)}/kill?signal=SIGKILL`,
    );
  } catch {
    // already stopped or gone
  }
  try {
    await dockerJsonRequest(
      "DELETE",
      `/containers/${encodeURIComponent(containerId)}?force=true&v=true`,
    );
  } catch {
    // ignore
  }
}

export async function checkWorkerImageExists(imageName) {
  try {
    const res = await dockerJsonRequest(
      "GET",
      `/images/${encodeURIComponent(imageName)}/json`,
    );
    return res.statusCode === 200;
  } catch {
    return false;
  }
}

/**
 * Sweeps labeled sandbox worker containers.
 * - `all: true`: startup sweep removing every leftover sandbox container.
 * - `all: false`: periodic reaper removing only expired containers.
 */
export async function sweepSandboxContainers({ all = false } = {}) {
  const filters = encodeURIComponent(
    JSON.stringify({ label: [`${SANDBOX_LABEL_KEY}=true`] }),
  );
  let removed = 0;
  try {
    const res = await dockerJsonRequest(
      "GET",
      `/containers/json?all=true&filters=${filters}`,
    );
    if (res.statusCode !== 200 || !Array.isArray(res.body)) return 0;

    const now = Date.now();
    for (const c of res.body) {
      const id = c?.Id;
      if (!id) continue;
      const expiresAt = Number(c?.Labels?.[SANDBOX_EXPIRES_KEY] || 0);
      if (all || (expiresAt > 0 && now > expiresAt)) {
        await forceRemoveContainer(id);
        removed++;
      }
    }
  } catch {
    // Docker daemon may still be starting or unavailable
  }
  return removed;
}

function parseFramedResult(stdout, nonce) {
  const startMarker = `__SANDBOX_RESULT_${nonce}__`;
  const endMarker = `__SANDBOX_END_${nonce}__`;
  const startIdx = stdout.lastIndexOf(startMarker);
  if (startIdx === -1) return null;
  const jsonStart = startIdx + startMarker.length;
  const endIdx = stdout.indexOf(endMarker, jsonStart);
  if (endIdx === -1) return null;
  const slice = stdout.slice(jsonStart, endIdx).trim();
  try {
    return JSON.parse(slice);
  } catch {
    return null;
  }
}

/**
 * Runs one isolated ephemeral worker container from the hardcoded image,
 * guaranteeing teardown on completion, timeout, or caller abort.
 */
export async function runInEphemeralContainer({
  imageName,
  files,
  readOnlyFiles,
  scriptPath,
  args,
  timeoutMs,
  signal,
  memoryBytes = 512 * 1024 * 1024,
  nanoCpus = 1_000_000_000,
  pidsLimit = 64,
}) {
  const nonce = crypto.randomBytes(16).toString("hex");
  const hardDeadlineMs = timeoutMs + 6000;
  const expiresAt = Date.now() + hardDeadlineMs + 10_000;

  const createSpec = {
    Image: imageName,
    User: "65534:65534",
    OpenStdin: true,
    StdinOnce: true,
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: false,
    NetworkDisabled: true,
    Labels: {
      [SANDBOX_LABEL_KEY]: "true",
      [SANDBOX_EXPIRES_KEY]: String(expiresAt),
    },
    HostConfig: {
      NetworkMode: "none",
      ReadonlyRootfs: true,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges:true"],
      Memory: memoryBytes,
      MemorySwap: memoryBytes,
      NanoCpus: nanoCpus,
      PidsLimit: pidsLimit,
      Tmpfs: {
        "/tmp": "rw,noexec,nosuid,nodev,size=128m,uid=65534,gid=65534",
      },
      AutoRemove: false,
    },
  };

  const created = await dockerJsonRequest("POST", "/containers/create", createSpec);
  if (created.statusCode !== 201 || !created.body?.Id) {
    const detail =
      created.body?.message || created.raw || `HTTP ${created.statusCode}`;
    throw new Error(`Failed to create sandbox container: ${detail}`);
  }

  const containerId = created.body.Id;
  let attach = null;
  let hardTimer = null;
  let killedByHardTimeout = false;
  let abortedByCaller = false;

  const onAbort = () => {
    abortedByCaller = true;
    void forceRemoveContainer(containerId);
    attach?.destroy();
  };
  if (signal) {
    if (signal.aborted) {
      await forceRemoveContainer(containerId);
      throw new Error("Sandbox execution aborted");
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    attach = await openContainerAttachStream(containerId);

    const started = await dockerJsonRequest(
      "POST",
      `/containers/${encodeURIComponent(containerId)}/start`,
    );
    if (started.statusCode !== 204 && started.statusCode !== 304) {
      throw new Error(
        `Failed to start sandbox container: ${started.body?.message || started.statusCode}`,
      );
    }

    const stdinPayload = Buffer.from(
      JSON.stringify({
        nonce,
        files: files || {},
        readOnlyFiles: readOnlyFiles || {},
        scriptPath,
        args: Array.isArray(args) ? args : [],
        timeoutMs,
      }),
      "utf8",
    );
    attach.sendStdinAndClose(stdinPayload);

    hardTimer = setTimeout(() => {
      killedByHardTimeout = true;
      void forceRemoveContainer(containerId);
      attach?.destroy();
    }, hardDeadlineMs);

    const { stdout, stderr } = await attach.waitForEnd().catch(() => ({
      stdout: "",
      stderr: "",
    }));

    if (abortedByCaller) {
      throw new Error("Sandbox execution aborted");
    }

    const parsed = parseFramedResult(stdout, nonce);
    if (parsed) {
      return parsed;
    }

    // Inspect container state for OOMKill diagnostics if runner exited abnormally
    let oomKilled = false;
    try {
      const inspect = await dockerJsonRequest(
        "GET",
        `/containers/${encodeURIComponent(containerId)}/json`,
      );
      oomKilled = Boolean(inspect.body?.State?.OOMKilled);
    } catch {
      // ignore
    }

    return {
      ok: false,
      exitCode: oomKilled ? 137 : -1,
      timedOut: killedByHardTimeout,
      stdout: "",
      stderr: oomKilled
        ? "Execution killed: memory limit exceeded (512 MB)."
        : killedByHardTimeout
          ? `Execution timed out after ${timeoutMs}ms.`
          : stderr.trim() || "Sandbox worker exited without returning a structured result.",
      stdoutTruncated: false,
      stderrTruncated: false,
      files: {},
      deletedPaths: [],
      warnings: [],
    };
  } finally {
    if (hardTimer) clearTimeout(hardTimer);
    if (signal) signal.removeEventListener("abort", onAbort);
    attach?.destroy();
    await forceRemoveContainer(containerId);
  }
}
