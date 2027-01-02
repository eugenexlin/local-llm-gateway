import express, { Request, Response, Router } from "express";
import {
  validateWebApiKey,
  type ExtendedRequest,
} from "../middleware/auth";
import {
  WebResearchError,
} from "../types/webResearch";
import {
  createWebResearchService,
  type WebResearchService,
} from "../utils/webResearch/service";

function requestSignal(res: Response): AbortSignal {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller.signal;
}

function sendWebError(res: Response, error: unknown): void {
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  if (error instanceof WebResearchError) {
    if (error.retryAfterSeconds !== undefined) {
      res.setHeader("Retry-After", String(error.retryAfterSeconds));
    }
    res.status(error.status).json({
      error: { code: error.code, message: error.message },
    });
    return;
  }
  console.error("Web research error:", error);
  res.status(500).json({
    error: { code: "internal_error", message: "Web research request failed." },
  });
}

function clientKey(req: ExtendedRequest): string {
  return req.apiKeyId || req.apiKeyHash || "unknown";
}

function logTrace(req: Request): void {
  const sessionId = req.header("X-Session-ID");
  if (sessionId && process.env.SUPPRESS_CONSOLE !== "true") {
    console.log(`[WEB] ${req.method} ${req.path} session=${sessionId}`);
  }
}

export const defaultWebResearchService: WebResearchService =
  createWebResearchService();

export function createWebRouter(
  service: WebResearchService = defaultWebResearchService,
  options: { includeStatus?: boolean } = {},
): Router {
  const router = express.Router();

  router.post("/web/search", validateWebApiKey, async (req: Request, res: Response) => {
    try {
      logTrace(req);
      const result = await service.search(
        req.body,
        clientKey(req as ExtendedRequest),
        requestSignal(res),
      );
      res.setHeader("X-Cache", result.cached ? "HIT" : "MISS");
      res.json(result);
    } catch (error) {
      sendWebError(res, error);
    }
  });

  router.post("/web/fetch", validateWebApiKey, async (req: Request, res: Response) => {
    try {
      logTrace(req);
      const result = await service.fetch(
        req.body,
        clientKey(req as ExtendedRequest),
        requestSignal(res),
      );
      res.setHeader("X-Cache", result.cached ? "HIT" : "MISS");
      res.json(result);
    } catch (error) {
      sendWebError(res, error);
    }
  });

  if (options.includeStatus !== false) {
    router.get("/status", validateWebApiKey, (_req: Request, res: Response) => {
      res.json({ capabilities: service.capabilities() });
    });
  }

  return router;
}

export default createWebRouter();
