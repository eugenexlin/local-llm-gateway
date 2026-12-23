import express, { Request, Response } from "express";
import { requireAuth, SessionRequest } from "../middleware/auth";
import {
  cancelFlexJobForUser,
  fetchLiveFlexTelemetry,
  getFlexInstances,
  getFlexJobStatusForUser,
  getFlexTelemetryHistory,
  getLatestFlexTelemetry,
  getScannedEndpointCount,
  purgeFlexCache,
  refreshFlexDiscovery,
  startFlexModelSwitch,
} from "../utils/flexTelemetry";

const router = express.Router();

const getQueryString = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
};

router.get("/instances", async (req: Request, res: Response) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const refresh = getQueryString(req.query.refresh) === "true";
    if (refresh || getFlexInstances().length === 0) {
      const result = await refreshFlexDiscovery(refresh);
      return res.json(result);
    }
    return res.json({
      instances: getFlexInstances(),
      scannedEndpoints: getScannedEndpointCount(),
    });
  } catch (error) {
    console.error("Error listing flex telemetry instances:", error);
    return res
      .status(500)
      .json({ error: "Failed to discover flex-rocm-inference instances" });
  }
});

router.get("/latest", async (req: SessionRequest, res: Response) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const id = getQueryString(req.query.id);
    const live = getQueryString(req.query.live) === "true";
    const userId = req.user?.id ?? null;

    if (!id) {
      return res.status(400).json({ error: "Missing 'id' query parameter" });
    }

    const result = live
      ? await fetchLiveFlexTelemetry(id, userId)
      : getLatestFlexTelemetry(id, userId);

    if (!result) {
      return res
        .status(404)
        .json({ error: "Flex telemetry instance not found" });
    }

    return res.json(result);
  } catch (error) {
    console.error("Error fetching flex telemetry:", error);
    return res.status(500).json({ error: "Failed to fetch flex telemetry" });
  }
});

router.get("/history", (req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const id = getQueryString(req.query.id);
  const sinceRaw = getQueryString(req.query.since);

  if (!id) {
    return res.status(400).json({ error: "Missing 'id' query parameter" });
  }

  const sinceMs = sinceRaw ? parseInt(sinceRaw, 10) : undefined;
  const history = getFlexTelemetryHistory(
    id,
    sinceMs !== undefined && !isNaN(sinceMs) ? sinceMs : undefined,
  );

  if (history === null) {
    return res.status(404).json({ error: "Flex telemetry instance not found" });
  }

  return res.json(history);
});

router.get("/job-status", requireAuth, async (req: SessionRequest, res: Response) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const userId = req.user?.id;
    const instanceId = getQueryString(req.query.id);
    const model = getQueryString(req.query.model);
    const requestId = getQueryString(req.query.requestId);

    if (!instanceId && !model && !requestId) {
      return res
        .status(400)
        .json({ error: "Provide at least one of 'id', 'model', or 'requestId'" });
    }

    const status = await getFlexJobStatusForUser({
      userId,
      instanceId,
      model,
      requestId,
    });

    return res.json(status);
  } catch (error) {
    console.error("Error fetching flex job status:", error);
    return res.status(500).json({ error: "Failed to fetch job status" });
  }
});

router.post(
  "/jobs/:requestId/cancel",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const userId = req.user?.id;
      const rawParam = req.params.requestId;
      const requestId = Array.isArray(rawParam) ? rawParam[0] : rawParam;
      const instanceId =
        typeof req.body?.id === "string" ? req.body.id : undefined;

      if (!requestId) {
        return res.status(400).json({ error: "Missing requestId parameter" });
      }

      const result = await cancelFlexJobForUser({
        userId,
        requestId,
        instanceId,
      });

      if (result.ok) {
        console.log(
          `[FLEX JOB CANCEL] user=${userId} requestId=${requestId} status=${result.status}`,
        );
      }

      return res.status(result.status).json(result.data);
    } catch (error) {
      console.error("Error cancelling flex job:", error);
      return res.status(500).json({ error: "Failed to cancel job" });
    }
  },
);

router.post(
  "/switch-model",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const id = typeof req.body?.id === "string" ? req.body.id : undefined;
      const model =
        typeof req.body?.model === "string" ? req.body.model.trim() : "";
      const rawLora =
        typeof req.body?.lora === "string"
          ? req.body.lora.trim()
          : typeof req.body?.adapter === "string"
            ? req.body.adapter.trim()
            : undefined;
      const mergeOnLoad =
        typeof req.body?.merge_on_load === "boolean"
          ? req.body.merge_on_load
          : undefined;

      if (!id || !model) {
        return res
          .status(400)
          .json({ error: "Both 'id' and 'model' are required" });
      }

      const result = startFlexModelSwitch(id, model, {
        lora: rawLora,
        mergeOnLoad,
      });
      if (!result) {
        return res
          .status(404)
          .json({ error: "Flex telemetry instance not found" });
      }

      console.log(
        `[FLEX MODEL SWITCH] user=${req.user?.id} instance=${id} target=${model} lora=${rawLora ?? "-"} merge_on_load=${mergeOnLoad ?? false} status=${result.status}`,
      );

      return res.status(result.status).json(result.data);
    } catch (error) {
      console.error("Error switching flex model:", error);
      return res.status(500).json({ error: "Failed to switch model" });
    }
  },
);

router.post("/purge-cache", requireAuth, async (req: Request, res: Response) => {
  try {
    const id = typeof req.body?.id === "string" ? req.body.id : undefined;
    const all = req.body?.all !== false;
    const sessionId =
      typeof req.body?.session_id === "string"
        ? req.body.session_id
        : undefined;

    if (!id) {
      return res.status(400).json({ error: "Missing 'id' in request body" });
    }

    const result = await purgeFlexCache(id, { all, sessionId });
    if (!result) {
      return res
        .status(404)
        .json({ error: "Flex telemetry instance not found" });
    }

    console.log(
      `[FLEX CACHE PURGE] instance=${id} all=${all} status=${result.status}`,
    );

    return res.status(result.status).json(result.data);
  } catch (error) {
    console.error("Error purging flex cache:", error);
    return res.status(500).json({ error: "Failed to purge flex KV cache" });
  }
});

export default router;
