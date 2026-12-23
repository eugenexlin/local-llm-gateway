import express, { Request, Response } from "express";
import { requireAuth, SessionRequest } from "../middleware/auth";
import {
  activateFlexTrial,
  deleteFlexLora,
  getActiveFlexAbliterateJobs,
  getFlexAbliterateStatus,
  loadFlexLora,
  resolveFlexEndpoint,
  saveFlexLora,
  selectFlexLora,
  startFlexExtract,
  startFlexSweep,
  stopFlexAbliterateJob,
} from "../utils/flexAbliterate";
import { getWorkspace, isValidWorkspaceName } from "../utils/abliterateDataset";
import { FlexExtractRequest, FlexSweepRequest } from "../types/flexAbliterate";
import {
  purgeFlexCache,
  startFlexModelSwitch,
  switchFlexModel,
} from "../utils/flexTelemetry";

const router = express.Router();

const getQueryString = (value: unknown): string | undefined => {
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  if (
    Array.isArray(value) &&
    typeof value[0] === "string" &&
    value[0].trim().length > 0
  ) {
    return value[0].trim();
  }
  return undefined;
};

const getInstanceId = (req: Request): string | undefined => {
  if (typeof req.body?.instance_id === "string" && req.body.instance_id.trim()) {
    return req.body.instance_id.trim();
  }
  if (typeof req.body?.instanceId === "string" && req.body.instanceId.trim()) {
    return req.body.instanceId.trim();
  }
  if (
    typeof req.body?.id === "string" &&
    req.body.id.trim() &&
    (req.path === "/switch" || req.path === "/cache/purge")
  ) {
    return req.body.id.trim();
  }
  return (
    getQueryString(req.query.id) ??
    getQueryString(req.query.instance_id) ??
    getQueryString(req.query.instanceId)
  );
};

// GET /api/flex/abliterate/status?id=<instanceId>
router.get(
  "/abliterate/status",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const instanceId = getInstanceId(req);
      const result = await getFlexAbliterateStatus(instanceId);

      if (!result) {
        return res
          .status(404)
          .json({ error: "Flex inference instance not found" });
      }

      return res.status(result.status).json(result.data);
    } catch (error) {
      console.error("Error fetching flex abliterate status:", error);
      return res
        .status(500)
        .json({ error: "Failed to fetch flex abliterate status" });
    }
  },
);

// GET /api/flex/abliterate/active-jobs
router.get(
  "/abliterate/active-jobs",
  requireAuth,
  async (_req: SessionRequest, res: Response) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const active_jobs = await getActiveFlexAbliterateJobs();
      return res.json({ active_jobs });
    } catch (error) {
      console.error("Error fetching active flex abliterate jobs:", error);
      return res
        .status(500)
        .json({ error: "Failed to check active abliterate jobs" });
    }
  },
);

// POST /api/flex/abliterate/sweep
router.post(
  "/abliterate/sweep",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const instanceId = getInstanceId(req);
      const rawBody = (req.body && typeof req.body === "object"
        ? req.body
        : {}) as Record<string, unknown>;

      let goodPath =
        typeof rawBody.good_prompts_path === "string"
          ? rawBody.good_prompts_path.trim()
          : "";
      let badPath =
        typeof rawBody.bad_prompts_path === "string"
          ? rawBody.bad_prompts_path.trim()
          : "";
      let phrasesPath =
        typeof rawBody.phrases_path === "string"
          ? rawBody.phrases_path.trim()
          : undefined;
      let journalPath =
        typeof rawBody.journal_path === "string"
          ? rawBody.journal_path.trim()
          : undefined;

      const payload: FlexSweepRequest = {};

      if (typeof rawBody.workspace === "string" && rawBody.workspace.trim()) {
        const wsName = rawBody.workspace.trim();
        if (!isValidWorkspaceName(wsName)) {
          return res.status(400).json({ error: "Invalid workspace name" });
        }
        const ws = getWorkspace(wsName);
        if (!ws) {
          return res
            .status(404)
            .json({ error: `Workspace "${wsName}" not found` });
        }
        if (ws.good.length === 0 || ws.bad.length === 0) {
          return res.status(400).json({
            error: `Workspace "${wsName}" must have at least 1 good prompt and 1 bad prompt.`,
          });
        }
        payload.workspace_name = wsName;
        payload.good_prompts = ws.good.map((p) => ({
          category: p.category || "general",
          prompt: p.text,
        }));
        payload.bad_prompts = ws.bad.map((p) => ({
          category: p.category || "general",
          prompt: p.text,
        }));
        if (ws.markers.length > 0) {
          payload.phrases = ws.markers;
        }
      } else {
        if (Array.isArray(rawBody.good_prompts)) {
          payload.good_prompts = rawBody.good_prompts as FlexSweepRequest["good_prompts"];
        }
        if (Array.isArray(rawBody.bad_prompts)) {
          payload.bad_prompts = rawBody.bad_prompts as FlexSweepRequest["bad_prompts"];
        }
        if (Array.isArray(rawBody.phrases)) {
          payload.phrases = rawBody.phrases.filter(
            (p: unknown): p is string => typeof p === "string",
          );
        }
        if (typeof rawBody.workspace_name === "string" && rawBody.workspace_name.trim()) {
          payload.workspace_name = rawBody.workspace_name.trim();
        }
      }

      if (goodPath) payload.good_prompts_path = goodPath;
      if (badPath) payload.bad_prompts_path = badPath;
      if (phrasesPath) payload.phrases_path = phrasesPath;
      if (journalPath) payload.journal_path = journalPath;

      const hasInline =
        Array.isArray(payload.good_prompts) &&
        payload.good_prompts.length > 0 &&
        Array.isArray(payload.bad_prompts) &&
        payload.bad_prompts.length > 0;
      const hasPaths = Boolean(payload.good_prompts_path && payload.bad_prompts_path);

      if (!hasInline && !hasPaths) {
        return res.status(400).json({
          error:
            "Provide 'workspace', inline 'good_prompts' + 'bad_prompts', or 'good_prompts_path' + 'bad_prompts_path'",
        });
      }

      const copyStringKeys = [
        "modifier",
        "response_prefix",
        "good_system",
        "bad_system",
        "good_prefix",
        "bad_prefix",
        "directions_path",
        "row_norm_mode",
      ] as const;
      for (const key of copyStringKeys) {
        if (typeof rawBody[key] === "string") {
          (payload as unknown as Record<string, unknown>)[key] = rawBody[key];
        }
      }

      const copyNumberKeys = [
        "n_trials",
        "n_startup_trials",
        "max_good",
        "max_bad",
        "max_tokens",
        "seed",
        "ara_rank",
        "ara_steps",
        "ara_max_iter",
        "lora_rank",
      ] as const;
      for (const key of copyNumberKeys) {
        if (
          typeof rawBody[key] === "number" &&
          Number.isFinite(rawBody[key] as number)
        ) {
          (payload as unknown as Record<string, unknown>)[key] = rawBody[key];
        }
      }

      const copyBoolKeys = [
        "resume",
        "ara_preserve_row_norms",
        "auto_prefix",
        "disable_thinking",
        "use_response_length",
        "disable_kl",
      ] as const;
      for (const key of copyBoolKeys) {
        if (typeof rawBody[key] === "boolean") {
          (payload as unknown as Record<string, unknown>)[key] = rawBody[key];
        }
      }

      const result = await startFlexSweep(instanceId, payload);
      if (!result) {
        return res
          .status(404)
          .json({ error: "Flex inference instance not found" });
      }

      console.log(
        `[FLEX SWEEP START] user=${req.user?.id} modifier=${payload.modifier || "ara"} inline=${hasInline} trials=${payload.n_trials ?? "default"} status=${result.status}`,
      );
      return res.status(result.status).json(result.data);
    } catch (error) {
      console.error("Error starting flex sweep:", error);
      return res.status(500).json({ error: "Failed to start abliteration sweep" });
    }
  },
);

// POST /api/flex/abliterate/extract
router.post(
  "/abliterate/extract",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const instanceId = getInstanceId(req);
      const rawBody = (req.body && typeof req.body === "object"
        ? req.body
        : {}) as Record<string, unknown>;

      const goodPath =
        typeof rawBody.good_prompts_path === "string"
          ? rawBody.good_prompts_path.trim()
          : "";
      const badPath =
        typeof rawBody.bad_prompts_path === "string"
          ? rawBody.bad_prompts_path.trim()
          : "";
      const outPath =
        typeof rawBody.out_path === "string" ? rawBody.out_path.trim() : "";

      const payload: FlexExtractRequest = {};

      if (typeof rawBody.workspace === "string" && rawBody.workspace.trim()) {
        const wsName = rawBody.workspace.trim();
        if (!isValidWorkspaceName(wsName)) {
          return res.status(400).json({ error: "Invalid workspace name" });
        }
        const ws = getWorkspace(wsName);
        if (!ws) {
          return res
            .status(404)
            .json({ error: `Workspace "${wsName}" not found` });
        }
        if (ws.good.length === 0 || ws.bad.length === 0) {
          return res.status(400).json({
            error: `Workspace "${wsName}" must have at least 1 good prompt and 1 bad prompt.`,
          });
        }
        payload.workspace_name = wsName;
        payload.good_prompts = ws.good.map((p) => ({
          category: p.category || "general",
          prompt: p.text,
        }));
        payload.bad_prompts = ws.bad.map((p) => ({
          category: p.category || "general",
          prompt: p.text,
        }));
      } else {
        if (Array.isArray(rawBody.good_prompts)) {
          payload.good_prompts =
            rawBody.good_prompts as FlexExtractRequest["good_prompts"];
        }
        if (Array.isArray(rawBody.bad_prompts)) {
          payload.bad_prompts =
            rawBody.bad_prompts as FlexExtractRequest["bad_prompts"];
        }
        if (
          typeof rawBody.workspace_name === "string" &&
          rawBody.workspace_name.trim()
        ) {
          payload.workspace_name = rawBody.workspace_name.trim();
        }
      }

      if (goodPath) payload.good_prompts_path = goodPath;
      if (badPath) payload.bad_prompts_path = badPath;
      if (outPath) payload.out_path = outPath;

      const hasInline =
        Array.isArray(payload.good_prompts) &&
        payload.good_prompts.length > 0 &&
        Array.isArray(payload.bad_prompts) &&
        payload.bad_prompts.length > 0;
      const hasPaths = Boolean(payload.good_prompts_path && payload.bad_prompts_path);

      if (!hasInline && !hasPaths) {
        return res.status(400).json({
          error:
            "Provide 'workspace', inline 'good_prompts' + 'bad_prompts', or 'good_prompts_path' + 'bad_prompts_path'",
        });
      }

      if (typeof rawBody.winsorize === "number" && Number.isFinite(rawBody.winsorize)) {
        payload.winsorize = rawBody.winsorize;
      }
      if (typeof rawBody.max_prompts === "number" && Number.isFinite(rawBody.max_prompts)) {
        payload.max_prompts = rawBody.max_prompts;
      }
      if (typeof rawBody.auto_prefix === "boolean") {
        payload.auto_prefix = rawBody.auto_prefix;
      }
      if (typeof rawBody.response_prefix === "string") {
        payload.response_prefix = rawBody.response_prefix;
      }
      if (typeof rawBody.projected === "boolean") {
        payload.projected = rawBody.projected;
      }
      if (typeof rawBody.disable_thinking === "boolean") {
        payload.disable_thinking = rawBody.disable_thinking;
      }

      const result = await startFlexExtract(instanceId, payload);
      if (!result) {
        return res
          .status(404)
          .json({ error: "Flex inference instance not found" });
      }

      console.log(
        `[FLEX EXTRACT START] user=${req.user?.id} inline=${hasInline} out=${outPath || "(server-auto)"} status=${result.status}`,
      );
      return res.status(result.status).json(result.data);
    } catch (error) {
      console.error("Error starting flex extract:", error);
      return res
        .status(500)
        .json({ error: "Failed to start direction extraction" });
    }
  },
);

// POST /api/flex/abliterate/stop
router.post(
  "/abliterate/stop",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const instanceId = getInstanceId(req);
      const result = await stopFlexAbliterateJob(instanceId);
      if (!result) {
        return res
          .status(404)
          .json({ error: "Flex inference instance not found" });
      }

      console.log(
        `[FLEX ABLITERATE STOP] user=${req.user?.id} status=${result.status}`,
      );
      return res.status(result.status).json(result.data);
    } catch (error) {
      console.error("Error stopping flex abliterate job:", error);
      return res.status(500).json({ error: "Failed to stop job" });
    }
  },
);

// POST /api/flex/abliterate/trials/activate
router.post(
  "/abliterate/trials/activate",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const instanceId = getInstanceId(req);
      const trialId = req.body?.trial_id;
      if (typeof trialId !== "number" || !Number.isInteger(trialId) || trialId < 0) {
        return res
          .status(400)
          .json({ error: "Valid integer 'trial_id' is required" });
      }

      const loraId =
        typeof req.body?.lora_id === "string" ? req.body.lora_id.trim() : undefined;

      const result = await activateFlexTrial(instanceId, {
        trial_id: trialId,
        lora_id: loraId,
      });

      if (!result) {
        return res
          .status(404)
          .json({ error: "Flex inference instance not found" });
      }

      console.log(
        `[FLEX TRIAL ACTIVATE] user=${req.user?.id} trial=${trialId} lora_id=${loraId || `trial_${trialId}`} status=${result.status}`,
      );
      return res.status(result.status).json(result.data);
    } catch (error) {
      console.error("Error activating flex trial:", error);
      return res.status(500).json({ error: "Failed to activate trial" });
    }
  },
);

// POST /api/flex/abliterate/loras/load
router.post(
  "/abliterate/loras/load",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const instanceId = getInstanceId(req);
      const loraPath =
        typeof req.body?.path === "string" ? req.body.path.trim() : "";

      if (!loraPath) {
        return res
          .status(400)
          .json({ error: "'path' is required to load a LoRA" });
      }

      const result = await loadFlexLora(instanceId, {
        path: loraPath,
        id:
          typeof req.body?.lora_id === "string"
            ? req.body.lora_id.trim()
            : typeof req.body?.id === "string"
              ? req.body.id.trim()
              : undefined,
        model_id:
          typeof req.body?.model_id === "string"
            ? req.body.model_id.trim()
            : undefined,
        activate:
          typeof req.body?.activate === "boolean"
            ? req.body.activate
            : undefined,
        scale:
          typeof req.body?.scale === "number" ? req.body.scale : undefined,
      });

      if (!result) {
        return res
          .status(404)
          .json({ error: "Flex inference instance not found" });
      }

      console.log(
        `[FLEX LORA LOAD] user=${req.user?.id} path=${loraPath} status=${result.status}`,
      );
      return res.status(result.status).json(result.data);
    } catch (error) {
      console.error("Error loading flex LoRA:", error);
      return res.status(500).json({ error: "Failed to load LoRA" });
    }
  },
);

// POST /api/flex/abliterate/loras/select
router.post(
  "/abliterate/loras/select",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const instanceId = getInstanceId(req);
      const lora =
        typeof req.body?.lora === "string" ? req.body.lora.trim() : "";

      if (!lora) {
        return res
          .status(400)
          .json({ error: "'lora' spec is required (e.g. 'none' or 'id:1.0')" });
      }

      const result = await selectFlexLora(instanceId, {
        lora,
        model_id:
          typeof req.body?.model_id === "string"
            ? req.body.model_id.trim()
            : undefined,
        scale:
          typeof req.body?.scale === "number" ? req.body.scale : undefined,
      });

      if (!result) {
        return res
          .status(404)
          .json({ error: "Flex inference instance not found" });
      }

      console.log(
        `[FLEX LORA SELECT] user=${req.user?.id} lora=${lora} status=${result.status}`,
      );
      return res.status(result.status).json(result.data);
    } catch (error) {
      console.error("Error selecting flex LoRA:", error);
      return res.status(500).json({ error: "Failed to select LoRA" });
    }
  },
);

// POST /api/flex/abliterate/loras/save
router.post(
  "/abliterate/loras/save",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const instanceId = getInstanceId(req);
      const loraId =
        typeof req.body?.lora_id === "string"
          ? req.body.lora_id.trim()
          : typeof req.body?.id === "string"
            ? req.body.id.trim()
            : undefined;
      const outDir =
        typeof req.body?.out_dir === "string"
          ? req.body.out_dir.trim()
          : undefined;
      const modelId =
        typeof req.body?.model_id === "string"
          ? req.body.model_id.trim()
          : undefined;

      const result = await saveFlexLora(instanceId, {
        id: loraId,
        out_dir: outDir,
        model_id: modelId,
      });

      if (!result) {
        return res
          .status(404)
          .json({ error: "Flex inference instance not found" });
      }

      console.log(
        `[FLEX LORA SAVE] user=${req.user?.id} id=${loraId || "(active)"} out_dir=${outDir || "(default)"} status=${result.status}`,
      );
      return res.status(result.status).json(result.data);
    } catch (error) {
      console.error("Error saving flex LoRA:", error);
      return res.status(500).json({ error: "Failed to save LoRA" });
    }
  },
);

const handleDeleteLora = async (req: SessionRequest, res: Response) => {
  try {
    const instanceId = getInstanceId(req);
    const loraId =
      typeof req.body?.lora_id === "string"
        ? req.body.lora_id.trim()
        : typeof req.body?.id === "string"
          ? req.body.id.trim()
          : "";

    if (!loraId) {
      return res
        .status(400)
        .json({ error: "'id' (LoRA ID) is required to unload a LoRA" });
    }

    const result = await deleteFlexLora(instanceId, {
      id: loraId,
      model_id:
        typeof req.body?.model_id === "string"
          ? req.body.model_id.trim()
          : undefined,
    });

    if (!result) {
      return res
        .status(404)
        .json({ error: "Flex inference instance not found" });
    }

    console.log(
      `[FLEX LORA UNLOAD] user=${req.user?.id} id=${loraId} status=${result.status}`,
    );
    return res.status(result.status).json(result.data);
  } catch (error) {
    console.error("Error unloading flex LoRA:", error);
    return res.status(500).json({ error: "Failed to unload LoRA" });
  }
};

router.post("/abliterate/loras/delete", requireAuth, handleDeleteLora);
router.delete("/abliterate/loras/delete", requireAuth, handleDeleteLora);

// POST /api/flex/switch (extended model switch supporting lora + merge_on_load)
router.post(
  "/switch",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const requestedInstanceId = getInstanceId(req);
      const candidate = await resolveFlexEndpoint(requestedInstanceId);
      if (!candidate) {
        return res
          .status(404)
          .json({ error: "Flex inference instance not found" });
      }

      const model =
        typeof req.body?.model === "string" ? req.body.model.trim() : "";
      if (!model) {
        return res.status(400).json({ error: "'model' is required" });
      }

      const lora =
        typeof req.body?.lora === "string"
          ? req.body.lora.trim()
          : typeof req.body?.adapter === "string"
            ? req.body.adapter.trim()
            : undefined;
      const mergeOnLoad =
        typeof req.body?.merge_on_load === "boolean"
          ? req.body.merge_on_load
          : undefined;
      const wait = req.body?.wait === true;

      const result = wait
        ? await switchFlexModel(candidate.id, model, { lora, mergeOnLoad })
        : startFlexModelSwitch(candidate.id, model, { lora, mergeOnLoad });

      if (!result) {
        return res
          .status(404)
          .json({ error: "Flex inference instance not found" });
      }

      console.log(
        `[FLEX SWITCH] user=${req.user?.id} instance=${candidate.id} model=${model} lora=${lora ?? "-"} merge_on_load=${mergeOnLoad ?? false} wait=${wait} status=${result.status}`,
      );
      return res.status(result.status).json(result.data);
    } catch (error) {
      console.error("Error switching flex model:", error);
      return res.status(500).json({ error: "Failed to switch model" });
    }
  },
);

// POST /api/flex/cache/purge
router.post(
  "/cache/purge",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const requestedInstanceId = getInstanceId(req);
      const candidate = await resolveFlexEndpoint(requestedInstanceId);
      if (!candidate) {
        return res
          .status(404)
          .json({ error: "Flex inference instance not found" });
      }

      const sessionId =
        typeof req.body?.session_id === "string"
          ? req.body.session_id.trim()
          : undefined;
      const all =
        typeof req.body?.all === "boolean" ? req.body.all : !sessionId;

      const result = await purgeFlexCache(candidate.id, { all, sessionId });
      if (!result) {
        return res
          .status(404)
          .json({ error: "Flex inference instance not found" });
      }

      return res.status(result.status).json(result.data);
    } catch (error) {
      console.error("Error purging flex cache:", error);
      return res.status(500).json({ error: "Failed to purge flex KV cache" });
    }
  },
);

export default router;
