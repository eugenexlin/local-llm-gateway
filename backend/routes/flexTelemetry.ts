import express, { Request, Response } from "express";
import { requireAuth } from "../middleware/auth";
import {
  fetchLiveFlexTelemetry,
  getFlexInstances,
  getFlexTelemetryHistory,
  getLatestFlexTelemetry,
  getScannedEndpointCount,
  purgeFlexCache,
  refreshFlexDiscovery,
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

router.get("/latest", async (req: Request, res: Response) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const id = getQueryString(req.query.id);
    const live = getQueryString(req.query.live) === "true";

    if (!id) {
      return res.status(400).json({ error: "Missing 'id' query parameter" });
    }

    const result = live
      ? await fetchLiveFlexTelemetry(id)
      : getLatestFlexTelemetry(id);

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
