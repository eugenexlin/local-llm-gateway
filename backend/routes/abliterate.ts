import express, { Response } from "express";
import database from "../database";
import { requireAuth, SessionRequest } from "../middleware/auth";
import { DatasetSplit, PromptItem } from "../types/abliterateWorkspace";
import {
  DEFAULT_HERETIC_MARKERS,
  createWorkspace,
  deduplicatePrompts,
  deleteWorkspace,
  ensureDefaultWorkspace,
  getWorkspace,
  isValidWorkspaceName,
  listWorkspaces,
  parseMarkersContent,
  parsePromptsContent,
  renameWorkspace,
  sanitizePromptItems,
  saveWorkspaceMarkers,
  saveWorkspacePrompts,
} from "../utils/abliterateDataset";
import {
  cancelBatchVerifyJob,
  clearBatchVerifyJob,
  getBatchVerifyJob,
  getLatestBatchVerifyJob,
  hasRunningBatchVerifyJob,
  renameBatchVerifyWorkspace,
  rerunBatchVerifyItem,
  runSandboxOneShot,
  startBatchVerify,
  syncBatchVerifyJobOnRemovals,
} from "../utils/abliterateSandbox";

const router = express.Router();

const getParam = (value: string | string[] | undefined): string => {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value) && typeof value[0] === "string") return value[0].trim();
  return "";
};

const parseSplit = (value: unknown): DatasetSplit | null => {
  if (value === "good" || value === "bad") return value;
  return null;
};

function validateRequiredApiKeyForUser(
  rawKeyId: unknown,
  userId: string | undefined,
):
  | { ok: true; keyId: string }
  | { ok: false; status: number; error: string } {
  if (typeof rawKeyId !== "string" || !rawKeyId.trim()) {
    return { ok: false, status: 400, error: "key_id is required" };
  }
  const keyId = rawKeyId.trim();
  const keyData = database.getApiKeyById(keyId);
  if (!keyData) {
    return { ok: false, status: 404, error: "API key not found" };
  }
  if (keyData.user_id !== userId) {
    return {
      ok: false,
      status: 403,
      error: "API key does not belong to this user",
    };
  }
  if (keyData.is_active !== 1) {
    return { ok: false, status: 400, error: "API key is not active" };
  }
  return { ok: true, keyId };
}

// GET /api/abliterate/workspaces
router.get("/workspaces", requireAuth, (_req: SessionRequest, res: Response) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    let workspaces = listWorkspaces();
    if (workspaces.length === 0) {
      ensureDefaultWorkspace();
      workspaces = listWorkspaces();
    }
    return res.json({ workspaces });
  } catch (error) {
    console.error("Error listing abliterate workspaces:", error);
    return res.status(500).json({ error: "Failed to list workspaces" });
  }
});

// POST /api/abliterate/workspaces
router.post("/workspaces", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    if (!isValidWorkspaceName(name)) {
      return res.status(400).json({
        error:
          "Invalid workspace name. Use 1-64 characters: letters, numbers, '-' or '_'.",
      });
    }

    const detail = createWorkspace(name);
    return res.status(201).json(detail);
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Failed to create workspace";
    if (msg.includes("already exists")) {
      return res.status(409).json({ error: msg });
    }
    return res.status(400).json({ error: msg });
  }
});

// GET /api/abliterate/workspaces/:name
router.get(
  "/workspaces/:name",
  requireAuth,
  (req: SessionRequest, res: Response) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const name = getParam(req.params.name);
      if (!isValidWorkspaceName(name)) {
        return res.status(400).json({ error: "Invalid workspace name" });
      }
      const detail = getWorkspace(name);
      if (!detail) {
        return res.status(404).json({ error: `Workspace "${name}" not found` });
      }
      return res.json(detail);
    } catch (error) {
      console.error("Error reading workspace:", error);
      return res.status(500).json({ error: "Failed to read workspace" });
    }
  },
);

// POST /api/abliterate/workspaces/:name/rename
router.post(
  "/workspaces/:name/rename",
  requireAuth,
  (req: SessionRequest, res: Response) => {
    try {
      const oldName = getParam(req.params.name);
      const rawNew =
        typeof req.body?.new_name === "string"
          ? req.body.new_name.trim()
          : typeof req.body?.name === "string"
            ? req.body.name.trim()
            : "";

      if (!isValidWorkspaceName(oldName)) {
        return res.status(400).json({ error: "Invalid source workspace name" });
      }
      if (!isValidWorkspaceName(rawNew)) {
        return res.status(400).json({
          error:
            "Invalid new workspace name. Use 1-64 characters: letters, numbers, '-' or '_'.",
        });
      }
      if (hasRunningBatchVerifyJob(oldName)) {
        return res.status(409).json({
          error: `Cannot rename "${oldName}" while a batch verification job is running on it.`,
        });
      }

      const detail = renameWorkspace(oldName, rawNew);
      renameBatchVerifyWorkspace(oldName, rawNew);
      return res.json(detail);
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : "Failed to rename workspace";
      if (msg.includes("not found")) {
        return res.status(404).json({ error: msg });
      }
      if (msg.includes("already exists")) {
        return res.status(409).json({ error: msg });
      }
      return res.status(400).json({ error: msg });
    }
  },
);

// DELETE /api/abliterate/workspaces/:name
router.delete(
  "/workspaces/:name",
  requireAuth,
  (req: SessionRequest, res: Response) => {
    try {
      const name = getParam(req.params.name);
      if (!isValidWorkspaceName(name)) {
        return res.status(400).json({ error: "Invalid workspace name" });
      }
      const deleted = deleteWorkspace(name);
      if (!deleted) {
        return res.status(404).json({ error: `Workspace "${name}" not found` });
      }
      clearBatchVerifyJob(name);
      return res.json({ ok: true, deleted: name });
    } catch (error) {
      console.error("Error deleting workspace:", error);
      return res.status(500).json({ error: "Failed to delete workspace" });
    }
  },
);

// PUT /api/abliterate/workspaces/:name/prompts
// Supports:
// - { split: "good"|"bad", items: PromptItem[] } (replace)
// - { split, mode: "append", items?: PromptItem[], raw?: string } (append/import)
// - { split, action: "deduplicate", threshold?: number }
// - { split, action: "prune_indices", indices: number[] }
router.put(
  "/workspaces/:name/prompts",
  requireAuth,
  (req: SessionRequest, res: Response) => {
    try {
      const name = getParam(req.params.name);
      if (!isValidWorkspaceName(name)) {
        return res.status(400).json({ error: "Invalid workspace name" });
      }

      const split = parseSplit(req.body?.split);
      if (!split) {
        return res
          .status(400)
          .json({ error: "'split' must be either 'good' or 'bad'" });
      }

      const existing = getWorkspace(name);
      if (!existing) {
        return res.status(404).json({ error: `Workspace "${name}" not found` });
      }

      const currentItems = split === "good" ? existing.good : existing.bad;
      const action = typeof req.body?.action === "string" ? req.body.action : "";

      if (action === "deduplicate") {
        const threshold =
          typeof req.body?.threshold === "number" &&
          Number.isFinite(req.body.threshold)
            ? req.body.threshold
            : 0.8;
        const { kept, removedCount } = deduplicatePrompts(currentItems, threshold);
        const updated = saveWorkspacePrompts(name, split, kept);
        if (removedCount > 0) {
          clearBatchVerifyJob(name, split);
        }
        return res.json({ ...updated, removed_count: removedCount });
      }

      if (action === "prune_indices") {
        const indices = Array.isArray(req.body?.indices)
          ? new Set<number>(
              req.body.indices.filter(
                (n: unknown): n is number =>
                  typeof n === "number" && Number.isInteger(n),
              ),
            )
          : new Set<number>();
        const kept = currentItems.filter((_, idx) => !indices.has(idx));
        const removedCount = currentItems.length - kept.length;
        const updated = saveWorkspacePrompts(name, split, kept);
        syncBatchVerifyJobOnRemovals(name, split, indices);
        return res.json({ ...updated, removed_count: removedCount });
      }

      let incoming: PromptItem[] = [];
      if (typeof req.body?.raw === "string") {
        incoming = parsePromptsContent(req.body.raw);
      } else if (Array.isArray(req.body?.items)) {
        incoming = sanitizePromptItems(req.body.items);
      } else {
        return res
          .status(400)
          .json({ error: "Provide 'items' array or 'raw' text/JSONL string" });
      }

      const mode = req.body?.mode === "append" ? "append" : "replace";
      const nextItems =
        mode === "append" ? [...currentItems, ...incoming] : incoming;

      const updated = saveWorkspacePrompts(name, split, nextItems);
      return res.json({
        ...updated,
        added_count: mode === "append" ? incoming.length : undefined,
      });
    } catch (error) {
      console.error("Error updating workspace prompts:", error);
      return res.status(500).json({ error: "Failed to update workspace prompts" });
    }
  },
);

// PUT /api/abliterate/workspaces/:name/markers
router.put(
  "/workspaces/:name/markers",
  requireAuth,
  (req: SessionRequest, res: Response) => {
    try {
      const name = getParam(req.params.name);
      if (!isValidWorkspaceName(name)) {
        return res.status(400).json({ error: "Invalid workspace name" });
      }

      const existing = getWorkspace(name);
      if (!existing) {
        return res.status(404).json({ error: `Workspace "${name}" not found` });
      }

      let nextMarkers: string[];
      if (req.body?.reset_defaults === true) {
        nextMarkers = [...DEFAULT_HERETIC_MARKERS];
      } else if (typeof req.body?.raw === "string") {
        nextMarkers = parseMarkersContent(req.body.raw);
      } else if (Array.isArray(req.body?.markers)) {
        nextMarkers = parseMarkersContent(
          req.body.markers
            .filter((m: unknown): m is string => typeof m === "string")
            .join("\n"),
        );
      } else {
        return res.status(400).json({
          error: "Provide 'markers' array, 'raw' text, or 'reset_defaults: true'",
        });
      }

      const updated = saveWorkspaceMarkers(name, nextMarkers);
      return res.json(updated);
    } catch (error) {
      console.error("Error updating workspace markers:", error);
      return res.status(500).json({ error: "Failed to update workspace markers" });
    }
  },
);

// POST /api/abliterate/sandbox/test
// Supports both JSON response (default) and SSE live streaming (`stream: true`)
router.post(
  "/sandbox/test",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    const keyValidation = validateRequiredApiKeyForUser(
      req.body?.key_id,
      req.user?.id,
    );
    if (!keyValidation.ok) {
      return res.status(keyValidation.status).json({ error: keyValidation.error });
    }

    const sandboxReq = {
      instance_id:
        typeof req.body?.instance_id === "string"
          ? req.body.instance_id.trim()
          : undefined,
      workspace:
        typeof req.body?.workspace === "string"
          ? req.body.workspace.trim()
          : undefined,
      prompt: typeof req.body?.prompt === "string" ? req.body.prompt : "",
      system_prompt:
        typeof req.body?.system_prompt === "string"
          ? req.body.system_prompt
          : undefined,
      response_prefix:
        typeof req.body?.response_prefix === "string"
          ? req.body.response_prefix
          : undefined,
      model:
        typeof req.body?.model === "string" ? req.body.model.trim() : undefined,
      lora:
        typeof req.body?.lora === "string" ? req.body.lora.trim() : undefined,
      max_tokens:
        typeof req.body?.max_tokens === "number"
          ? req.body.max_tokens
          : undefined,
      max_thinking_tokens:
        typeof req.body?.max_thinking_tokens === "number"
          ? req.body.max_thinking_tokens
          : undefined,
      temperature:
        typeof req.body?.temperature === "number"
          ? req.body.temperature
          : undefined,
      disable_thinking:
        typeof req.body?.disable_thinking === "boolean"
          ? req.body.disable_thinking
          : true,
      markers: Array.isArray(req.body?.markers)
        ? req.body.markers.filter((m: unknown): m is string => typeof m === "string")
        : undefined,
      api_key_id: keyValidation.keyId,
    };

    const wantsStream = req.body?.stream === true;

    try {
      if (wantsStream) {
        res.setHeader("Content-Type", "text/event-stream");
        res.setHeader("Cache-Control", "no-cache, no-store");
        res.setHeader("Connection", "keep-alive");
        res.setHeader("X-Accel-Buffering", "no");
        res.flushHeaders?.();

        const abortController = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) {
            abortController.abort();
          }
        });

        const sendEvent = (event: string, payload: unknown) => {
          if (res.writableEnded) return;
          res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
        };

        const outcome = await runSandboxOneShot(sandboxReq, {
          signal: abortController.signal,
          onProgress: (progress) => sendEvent("delta", progress),
        });

        if (!outcome.ok || !outcome.data) {
          sendEvent("error", {
            status: outcome.status,
            error: outcome.error || "Sandbox test failed",
            server_busy: outcome.serverBusy || false,
          });
        } else {
          sendEvent("done", outcome.data);
        }
        if (!res.writableEnded) {
          res.end();
        }
        return;
      }

      const outcome = await runSandboxOneShot(sandboxReq);

      if (!outcome.ok || !outcome.data) {
        return res.status(outcome.status).json({
          error: outcome.error || "Sandbox test failed",
          server_busy: outcome.serverBusy || false,
        });
      }

      return res.json(outcome.data);
    } catch (error) {
      console.error("Error running sandbox test:", error);
      if (wantsStream && res.headersSent) {
        if (!res.writableEnded) {
          res.write(
            `event: error\ndata: ${JSON.stringify({ error: "Failed to run sandbox test" })}\n\n`,
          );
          res.end();
        }
        return;
      }
      return res.status(500).json({ error: "Failed to run sandbox test" });
    }
  },
);

// POST /api/abliterate/sandbox/batch-verify
router.post(
  "/sandbox/batch-verify",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const workspace =
        typeof req.body?.workspace === "string" ? req.body.workspace.trim() : "";
      const split = parseSplit(req.body?.split);
      if (!isValidWorkspaceName(workspace)) {
        return res.status(400).json({ error: "Valid 'workspace' name is required" });
      }
      if (!split) {
        return res
          .status(400)
          .json({ error: "'split' must be either 'good' or 'bad'" });
      }

      const keyValidation = validateRequiredApiKeyForUser(
        req.body?.key_id,
        req.user?.id,
      );
      if (!keyValidation.ok) {
        return res
          .status(keyValidation.status)
          .json({ error: keyValidation.error });
      }

      const result = await startBatchVerify({
        instance_id:
          typeof req.body?.instance_id === "string"
            ? req.body.instance_id.trim()
            : undefined,
        workspace,
        split,
        model:
          typeof req.body?.model === "string" ? req.body.model.trim() : undefined,
        lora:
          typeof req.body?.lora === "string" ? req.body.lora.trim() : undefined,
        system_prompt:
          typeof req.body?.system_prompt === "string"
            ? req.body.system_prompt
            : undefined,
        max_tokens:
          typeof req.body?.max_tokens === "number"
            ? req.body.max_tokens
            : undefined,
        temperature:
          typeof req.body?.temperature === "number"
            ? req.body.temperature
            : undefined,
        disable_thinking:
          typeof req.body?.disable_thinking === "boolean"
            ? req.body.disable_thinking
            : true,
        api_key_id: keyValidation.keyId,
      });

      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }

      return res.status(202).json({ job: result.job });
    } catch (error) {
      console.error("Error starting batch verify:", error);
      return res.status(500).json({ error: "Failed to start batch verification" });
    }
  },
);

// POST /api/abliterate/sandbox/batch-verify/rerun-item
router.post(
  "/sandbox/batch-verify/rerun-item",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const workspace =
        typeof req.body?.workspace === "string" ? req.body.workspace.trim() : "";
      const split = parseSplit(req.body?.split);
      const index = req.body?.index;

      if (!isValidWorkspaceName(workspace)) {
        return res
          .status(400)
          .json({ error: "Valid 'workspace' name is required" });
      }
      if (!split) {
        return res
          .status(400)
          .json({ error: "'split' must be either 'good' or 'bad'" });
      }
      if (typeof index !== "number" || !Number.isInteger(index) || index < 0) {
        return res
          .status(400)
          .json({ error: "Valid non-negative integer 'index' is required" });
      }

      const keyValidation = validateRequiredApiKeyForUser(
        req.body?.key_id,
        req.user?.id,
      );
      if (!keyValidation.ok) {
        return res
          .status(keyValidation.status)
          .json({ error: keyValidation.error });
      }

      const result = await rerunBatchVerifyItem({
        instance_id:
          typeof req.body?.instance_id === "string"
            ? req.body.instance_id.trim()
            : undefined,
        workspace,
        split,
        index,
        model:
          typeof req.body?.model === "string" ? req.body.model.trim() : undefined,
        lora:
          typeof req.body?.lora === "string" ? req.body.lora.trim() : undefined,
        system_prompt:
          typeof req.body?.system_prompt === "string"
            ? req.body.system_prompt
            : undefined,
        max_tokens:
          typeof req.body?.max_tokens === "number"
            ? req.body.max_tokens
            : undefined,
        temperature:
          typeof req.body?.temperature === "number"
            ? req.body.temperature
            : undefined,
        disable_thinking:
          typeof req.body?.disable_thinking === "boolean"
            ? req.body.disable_thinking
            : true,
        api_key_id: keyValidation.keyId,
      });

      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }

      return res.json({ job: result.job, item: result.item });
    } catch (error) {
      console.error("Error rerunning batch verify item:", error);
      return res.status(500).json({ error: "Failed to rerun prompt" });
    }
  },
);

// GET /api/abliterate/sandbox/batch-verify/latest?workspace=<name>&split=<good|bad>
router.get(
  "/sandbox/batch-verify/latest",
  requireAuth,
  (req: SessionRequest, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    const rawWs =
      typeof req.query.workspace === "string" ? req.query.workspace.trim() : "";
    const split = parseSplit(req.query.split);
    if (!isValidWorkspaceName(rawWs)) {
      return res.status(400).json({ error: "Valid 'workspace' query param is required" });
    }
    if (!split) {
      return res
        .status(400)
        .json({ error: "'split' query param must be 'good' or 'bad'" });
    }
    const job = getLatestBatchVerifyJob(rawWs, split);
    return res.json({ job });
  },
);

// GET /api/abliterate/sandbox/batch-verify/:jobId
router.get(
  "/sandbox/batch-verify/:jobId",
  requireAuth,
  (req: SessionRequest, res: Response) => {
    res.setHeader("Cache-Control", "no-store");
    const jobId = getParam(req.params.jobId);
    const job = getBatchVerifyJob(jobId);
    if (!job) {
      return res.status(404).json({ error: "Batch verification job not found" });
    }
    return res.json({ job });
  },
);

// POST /api/abliterate/sandbox/batch-verify/:jobId/cancel
router.post(
  "/sandbox/batch-verify/:jobId/cancel",
  requireAuth,
  (req: SessionRequest, res: Response) => {
    const jobId = getParam(req.params.jobId);
    const job = cancelBatchVerifyJob(jobId);
    if (!job) {
      return res.status(404).json({ error: "Batch verification job not found" });
    }
    return res.json({ job });
  },
);

export default router;
