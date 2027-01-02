import express, { Response } from "express";
import http from "http";
import https from "https";
import fs from "fs";
import * as crypto from "crypto";
import database from "../database";
import { selectModel, getServers } from "../config";
import { getModelInfo } from "../utils/serverHealth";
import { requireAuth, SessionRequest } from "../middleware/auth";
import { mintGatewayRequestId } from "../utils/requestRegistry";
import {
  cancelImageJobForUser,
  extractUpstreamErrorMessage,
  listImageJobsForUser,
  startImageJob,
  type InpaintMode,
} from "../utils/imageJobManager";
import {
  findCutoutServerBaseUrl,
  findSegmentServerBaseUrl,
  getAggregatedVisionCapabilities,
} from "../utils/flexTelemetry";
import {
  saveMediaAsset,
  getMediaAssetForUser,
  listMediaAssetsForUser,
  countMediaAssetsForUser,
  deleteMediaAssetForUser,
  bulkDeleteMediaAssetsForUser,
  emptyTrashForUser,
  restoreMediaAsset,
} from "../utils/mediaStore";

/**
 * Append an image_artifact event to a conversation's events table.
 * Reuses the same INSERT pattern as syncConversationMessages().
 */
function appendImageArtifactEvent(
  conversationId: string,
  userId: string,
  payload: Record<string, unknown>,
): void {
  try {
    const db = database.getDb();
    if (!db) return;
    // Validate ownership before appending
    const owned = db
      .prepare(`SELECT id FROM conversations WHERE id = ? AND user_id = ?`)
      .get(conversationId, userId);
    if (!owned) return;
    const existing = db
      .prepare(`SELECT MAX(seq) as max_seq FROM conversation_events WHERE conversation_id = ?`)
      .get(conversationId) as { max_seq: number | null } | undefined;
    const seq = (existing?.max_seq ?? 0) + 1;
    db.prepare(
      `INSERT INTO conversation_events (id, conversation_id, seq, type, payload_json, created_at)
       VALUES (?, ?, ?, 'image_artifact', ?, ?)`,
    ).run(
      `evt-${crypto.randomUUID()}`,
      conversationId,
      seq,
      JSON.stringify(payload),
      Date.now(),
    );
  } catch {
    // Non-fatal: image artifact event append is best-effort
  }
}

const router = express.Router();

/* ------------------------------------------------------------------ */
/* Helpers                                                              */
/* ------------------------------------------------------------------ */

/** Resolve the upstream image model base URL (e.g. http://localhost:8080/v1). */
function selectImageModel(
  requestedModel?: string,
): { baseUrl: string; modelName: string } | null {
  if (requestedModel) {
    const match = selectModel(requestedModel);
    if (match) return { baseUrl: match.model.url, modelName: match.model.name };
  }
  // Fallback: pick any model with type "image"
  const info = getModelInfo();
  for (const server of getServers()) {
    for (const model of server.models) {
      if (info[model.name]?.type === "image") {
        return { baseUrl: model.url, modelName: model.name };
      }
    }
  }
  // Last resort: first model on first server (matches proxy.ts fallback)
  const fallback = selectModel("");
  if (fallback) return { baseUrl: fallback.model.url, modelName: fallback.model.name };
  return null;
}

interface UpstreamImageResponse {
  created?: number;
  model?: string;
  width?: number;
  height?: number;
  timings_ms?: Record<string, number>;
  data?: Array<{ b64_json?: string }>;
}

/**
 * Proxy a POST to the upstream image endpoint and return the parsed JSON body.
 * Does NOT pipe the response through — we capture the full body to persist it.
 * Defaults to no timeout (timeoutMs = 0) with TCP keep-alive so large/Tier-2 RAM
 * image generations can run as long as needed without arbitrary cutoffs.
 */
function proxyImageRequest(
  baseUrl: string,
  path: string,
  body: Record<string, unknown>,
  gatewayRequestId: string,
  timeoutMs: number = 0,
  signal?: AbortSignal,
): Promise<{ statusCode: number; json: UpstreamImageResponse }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(new Error("Request aborted"));
    }
    const url = `${baseUrl}${path}`;
    const urlObj = new URL(url);
    const payload = JSON.stringify(body);
    const transport = urlObj.protocol === "https:" ? https : http;

    const req = transport.request(
      {
        hostname: urlObj.hostname,
        port: urlObj.port || (urlObj.protocol === "https:" ? 443 : 80),
        path: urlObj.pathname + urlObj.search,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(payload)),
          "X-Request-ID": gatewayRequestId,
        },
        ...(timeoutMs > 0 ? { timeout: timeoutMs } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          signal?.removeEventListener("abort", onAbort);
          try {
            const raw = Buffer.concat(chunks).toString("utf8");
            const json = raw ? JSON.parse(raw) : {};
            resolve({ statusCode: res.statusCode ?? 502, json });
          } catch (parseErr) {
            reject(parseErr);
          }
        });
        res.on("error", (err) => {
          signal?.removeEventListener("abort", onAbort);
          reject(err);
        });
      },
    );

    req.on("socket", (sock) => {
      if (timeoutMs <= 0) sock.setTimeout(0);
      sock.setKeepAlive(true, 30_000);
    });

    const onAbort = () => {
      req.destroy();
      reject(new Error("Request aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    req.on("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    if (timeoutMs > 0) {
      req.on("timeout", () => {
        signal?.removeEventListener("abort", onAbort);
        req.destroy();
        reject(new Error(`Upstream image request timed out after ${timeoutMs}ms`));
      });
    }
    req.write(payload);
    req.end();
  });
}

/** Decode a base64 string to a Buffer. Returns null on failure. */
function decodeBase64(b64: string): Buffer | null {
  try {
    return Buffer.from(b64, "base64");
  } catch {
    return null;
  }
}

const VALID_INPAINT_MODES = new Set<InpaintMode>(["auto", "crop_stitch", "erase", "full"]);
const DEFAULT_MAGIC_ERASER_PROMPT =
  "Remove the masked region cleanly and continue only the immediate surrounding background seamlessly in the exact same style, color, and texture, without adding any new objects or scenery.";

function parseInpaintMode(raw: unknown): InpaintMode | undefined {
  if (typeof raw !== "string") return undefined;
  const v = raw.trim().toLowerCase() as InpaintMode;
  return VALID_INPAINT_MODES.has(v) ? v : undefined;
}

/* ------------------------------------------------------------------ */
/* GET /api/images/capabilities — Discovered photo/vision tools        */
/* ------------------------------------------------------------------ */

router.get("/capabilities", requireAuth, (req: SessionRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  return res.json(getAggregatedVisionCapabilities());
});

/* ------------------------------------------------------------------ */
/* POST /api/images/cutout — Subject extraction (BiRefNet RGBA PNG)    */
/* ------------------------------------------------------------------ */

router.post("/cutout", requireAuth, async (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const {
      assetId,
      image,
      mask,
      cropToSubject = false,
      refineForeground = true,
      returnMask = false,
      maskOnly = false,
      cropMarginPx = 8,
      edgeOffsetPx = 0,
      edgeFeatherPx = 0,
      roi,
    } = req.body as {
      assetId?: string;
      image?: string;
      mask?: string;
      cropToSubject?: boolean;
      refineForeground?: boolean;
      returnMask?: boolean;
      maskOnly?: boolean;
      cropMarginPx?: number;
      edgeOffsetPx?: number;
      edgeFeatherPx?: number;
      roi?: { x: number; y: number; w: number; h: number } | null;
    };

    let imageB64: string | null = null;
    if (assetId && typeof assetId === "string") {
      const found = getMediaAssetForUser(assetId, userId);
      if (!found || !fs.existsSync(found.diskPath)) {
        return res.status(404).json({ error: "Source image asset not found" });
      }
      imageB64 = fs.readFileSync(found.diskPath).toString("base64");
    } else if (image && typeof image === "string") {
      const match = image.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/);
      imageB64 = match ? match[1] : image;
    }

    if (!imageB64) {
      return res.status(400).json({ error: "`assetId` or `image` is required" });
    }

    let maskB64: string | undefined;
    if (mask && typeof mask === "string") {
      const m = mask.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/);
      maskB64 = m ? m[1] : mask;
    }

    const server = maskB64
      ? (findCutoutServerBaseUrl() ??
        findSegmentServerBaseUrl() ??
        (() => {
          const fallback = selectImageModel();
          return fallback ? { baseUrl: fallback.baseUrl, model: "custom-mask" } : null;
        })())
      : findCutoutServerBaseUrl();
    if (!server) {
      return res.status(503).json({
        error: "Subject Cutout is not available — no connected server provides a cutout model (BiRefNet).",
      });
    }

    const validRoi =
      roi &&
      typeof roi.x === "number" &&
      typeof roi.y === "number" &&
      typeof roi.w === "number" &&
      typeof roi.h === "number" &&
      roi.w > 0.01 &&
      roi.h > 0.01
        ? { x: roi.x, y: roi.y, w: roi.w, h: roi.h }
        : undefined;

    const gatewayRequestId = mintGatewayRequestId();
    const { statusCode, json } = await proxyImageRequest(
      server.baseUrl,
      "/images/cutout",
      {
        image: imageB64,
        ...(maskB64 ? { mask: maskB64 } : {}),
        crop_to_subject: Boolean(cropToSubject),
        refine_foreground: refineForeground !== false,
        return_mask: Boolean(returnMask || maskOnly),
        mask_only: Boolean(maskOnly),
        crop_margin_px: typeof cropMarginPx === "number" ? Math.max(0, Math.round(cropMarginPx)) : 8,
        edge_offset_px: typeof edgeOffsetPx === "number" ? Math.max(-24, Math.min(24, Math.round(edgeOffsetPx))) : 0,
        edge_feather_px: typeof edgeFeatherPx === "number" ? Math.max(0, Math.min(24, Math.round(edgeFeatherPx))) : 0,
        ...(validRoi ? { roi: validRoi } : {}),
      },
      gatewayRequestId,
    );

    if (statusCode < 200 || statusCode >= 400) {
      return res.status(statusCode).json({
        error: "Upstream cutout request failed",
        detail: json,
      });
    }

    const first = (json.data || [])[0] as { b64_json?: string; mask_b64_json?: string } | undefined;
    const raw = json as UpstreamImageResponse & {
      orig_width?: number;
      orig_height?: number;
      bbox?: { x: number; y: number; w: number; h: number };
    };

    if (maskOnly) {
      if (!first?.mask_b64_json) {
        return res.status(502).json({ error: "Upstream cutout returned empty mask data" });
      }
      return res.json({
        maskDataUrl: `data:image/png;base64,${first.mask_b64_json}`,
        bbox: raw.bbox ?? null,
        origWidth: raw.orig_width ?? raw.width ?? null,
        origHeight: raw.orig_height ?? raw.height ?? null,
        timings_ms: raw.timings_ms,
      });
    }

    const pngBuf = first?.b64_json ? decodeBase64(first.b64_json) : null;
    if (!pngBuf) {
      return res.status(502).json({ error: "Upstream cutout returned empty image data" });
    }
    const saved = saveMediaAsset({
      userId,
      conversationId: null,
      kind: "edited",
      mimeType: "image/png",
      data: pngBuf,
      width: raw.width ?? null,
      height: raw.height ?? null,
      metadata: {
        tool: "cutout",
        model: raw.model || server.model,
        ...(assetId ? { sourceAssetId: assetId } : {}),
        cropToSubject: Boolean(cropToSubject),
        refineForeground: refineForeground !== false,
        bbox: raw.bbox,
        timings_ms: raw.timings_ms,
        created: raw.created,
      },
    });

    return res.json({
      asset: {
        assetId: saved.id,
        url: saved.url,
        thumbUrl: saved.thumbUrl,
        kind: saved.kind,
        mimeType: saved.mimeType,
        width: saved.width,
        height: saved.height,
        sizeBytes: saved.sizeBytes,
        createdAt: saved.createdAt,
        deletedAt: saved.deletedAt,
        conversationId: saved.conversationId,
        metadata: saved.metadata,
      },
      ...(first?.mask_b64_json ? { maskDataUrl: `data:image/png;base64,${first.mask_b64_json}` } : {}),
      bbox: raw.bbox ?? null,
      origWidth: raw.orig_width ?? raw.width ?? null,
      origHeight: raw.orig_height ?? raw.height ?? null,
      timings_ms: raw.timings_ms,
    });
  } catch (error) {
    console.error("Error running subject cutout:", error);
    return res.status(500).json({ error: "Failed to run subject cutout" });
  }
});

/* ------------------------------------------------------------------ */
/* POST /api/images/segment — Interactive tap/box segmentation (SAM2.1) */
/* ------------------------------------------------------------------ */

router.post("/segment", requireAuth, async (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const {
      assetId,
      image,
      points,
      box,
      groups,
      scope,
      multimaskOutput = true,
      returnCutoutRgba = false,
      cropToSubject = false,
      refineForeground = true,
      cropMarginPx = 8,
    } = req.body as {
      assetId?: string;
      image?: string;
      points?: Array<{ x: number; y: number; label?: number }>;
      box?: { x: number; y: number; w: number; h: number } | null;
      scope?: string;
      groups?: Array<{
        points?: Array<{ x: number; y: number; label?: number }>;
        box?: { x: number; y: number; w: number; h: number } | null;
        scope?: string;
        exclude?: boolean;
      }>;
      multimaskOutput?: boolean;
      returnCutoutRgba?: boolean;
      cropToSubject?: boolean;
      refineForeground?: boolean;
      cropMarginPx?: number;
    };

    let imageB64: string | null = null;
    if (assetId && typeof assetId === "string") {
      const found = getMediaAssetForUser(assetId, userId);
      if (!found || !fs.existsSync(found.diskPath)) {
        return res.status(404).json({ error: "Source image asset not found" });
      }
      imageB64 = fs.readFileSync(found.diskPath).toString("base64");
    } else if (image && typeof image === "string") {
      const match = image.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/);
      imageB64 = match ? match[1] : image;
    }

    if (!imageB64) {
      return res.status(400).json({ error: "`assetId` or `image` is required" });
    }

    const sanitizePoints = (rawPts: unknown) =>
      Array.isArray(rawPts)
        ? rawPts
            .filter(
              (p): p is { x: number; y: number; label?: number } =>
                Boolean(p) &&
                typeof (p as { x?: unknown }).x === "number" &&
                typeof (p as { y?: unknown }).y === "number" &&
                Number.isFinite((p as { x: number }).x) &&
                Number.isFinite((p as { y: number }).y),
            )
            .slice(0, 64)
            .map((p) => ({
              x: Math.max(0, Math.min(1, p.x)),
              y: Math.max(0, Math.min(1, p.y)),
              label: p.label === 0 ? 0 : 1,
            }))
        : [];

    const sanitizeBox = (b: unknown) =>
      b &&
      typeof (b as { x?: unknown }).x === "number" &&
      typeof (b as { y?: unknown }).y === "number" &&
      typeof (b as { w?: unknown }).w === "number" &&
      typeof (b as { h?: unknown }).h === "number" &&
      (b as { w: number }).w > 0.005 &&
      (b as { h: number }).h > 0.005
        ? {
            x: (b as { x: number }).x,
            y: (b as { y: number }).y,
            w: (b as { w: number }).w,
            h: (b as { h: number }).h,
          }
        : undefined;

    const sanitizeScope = (s: unknown): "auto" | "whole" | "medium" | "part" | undefined => {
      if (typeof s !== "string") return undefined;
      const v = s.trim().toLowerCase();
      if (v === "auto" || v === "whole" || v === "medium" || v === "part") return v;
      return undefined;
    };

    const validGroups = Array.isArray(groups)
      ? groups
          .slice(0, 24)
          .map((g) => {
            const gPts = sanitizePoints(g?.points);
            const gBox = sanitizeBox(g?.box);
            const gScope = sanitizeScope(g?.scope);
            const gExclude = Boolean(g?.exclude);
            return gPts.length > 0 || gBox
              ? {
                  points: gPts,
                  ...(gBox ? { box: gBox } : {}),
                  ...(gScope ? { scope: gScope } : {}),
                  ...(gExclude ? { exclude: true } : {}),
                }
              : null;
          })
          .filter(
            (
              g,
            ): g is {
              points: Array<{ x: number; y: number; label: number }>;
              box?: { x: number; y: number; w: number; h: number };
              scope?: "auto" | "whole" | "medium" | "part";
              exclude?: boolean;
            } => Boolean(g),
          )
      : [];

    const validPoints = sanitizePoints(points);
    const validBox = sanitizeBox(box);
    const validScope = sanitizeScope(scope);

    if (validGroups.length === 0 && validPoints.length === 0 && !validBox) {
      return res.status(400).json({ error: "At least one point, group, or box prompt is required" });
    }

    const server = findSegmentServerBaseUrl();
    if (!server) {
      return res.status(503).json({
        error: "Smart Select is not available — no connected server provides a segmentation model (SAM 2.1).",
      });
    }

    const gatewayRequestId = mintGatewayRequestId();
    const { statusCode, json } = await proxyImageRequest(
      server.baseUrl,
      "/images/segment",
      {
        image: imageB64,
        ...(validGroups.length > 0
          ? { groups: validGroups }
          : {
              points: validPoints,
              ...(validBox ? { box: validBox } : {}),
              ...(validScope ? { scope: validScope } : {}),
            }),
        multimask_output: multimaskOutput !== false,
        return_cutout_rgba: Boolean(returnCutoutRgba),
        crop_to_subject: Boolean(cropToSubject),
        refine_foreground: refineForeground !== false,
        crop_margin_px: typeof cropMarginPx === "number" ? Math.max(0, Math.round(cropMarginPx)) : 8,
      },
      gatewayRequestId,
    );

    if (statusCode < 200 || statusCode >= 400) {
      return res.status(statusCode).json({
        error: "Upstream segmentation request failed",
        detail: json,
      });
    }

    const first = (json.data || [])[0] as {
      b64_json?: string;
      mask_b64_json?: string;
      exclude_mask_b64_json?: string;
    } | undefined;
    if (!first?.mask_b64_json && !first?.exclude_mask_b64_json) {
      return res.status(502).json({ error: "Upstream segment returned empty mask data" });
    }

    const raw = json as UpstreamImageResponse & {
      orig_width?: number;
      orig_height?: number;
      bbox?: { x: number; y: number; w: number; h: number };
      iou_score?: number;
      cache_hit?: boolean;
    };

    let savedAsset: Record<string, unknown> | undefined;
    if (returnCutoutRgba && first.b64_json) {
      const pngBuf = decodeBase64(first.b64_json);
      if (pngBuf) {
        const saved = saveMediaAsset({
          userId,
          conversationId: null,
          kind: "edited",
          mimeType: "image/png",
          data: pngBuf,
          width: raw.width ?? null,
          height: raw.height ?? null,
          metadata: {
            tool: "smart_cutout",
            model: raw.model || server.model,
            ...(assetId ? { sourceAssetId: assetId } : {}),
            cropToSubject: Boolean(cropToSubject),
            refineForeground: refineForeground !== false,
            pointsCount: validPoints.length,
            iouScore: raw.iou_score,
            bbox: raw.bbox,
            timings_ms: raw.timings_ms,
            created: raw.created,
          },
        });
        savedAsset = {
          assetId: saved.id,
          url: saved.url,
          thumbUrl: saved.thumbUrl,
          kind: saved.kind,
          mimeType: saved.mimeType,
          width: saved.width,
          height: saved.height,
          sizeBytes: saved.sizeBytes,
          createdAt: saved.createdAt,
          deletedAt: saved.deletedAt,
          conversationId: saved.conversationId,
          metadata: saved.metadata,
        };
      }
    }

    return res.json({
      maskDataUrl: first.mask_b64_json ? `data:image/png;base64,${first.mask_b64_json}` : "",
      ...(first.exclude_mask_b64_json
        ? { excludeMaskDataUrl: `data:image/png;base64,${first.exclude_mask_b64_json}` }
        : {}),
      ...(savedAsset ? { asset: savedAsset } : {}),
      bbox: raw.bbox ?? null,
      iouScore: typeof raw.iou_score === "number" ? raw.iou_score : null,
      cacheHit: Boolean(raw.cache_hit),
      origWidth: raw.orig_width ?? raw.width ?? null,
      origHeight: raw.orig_height ?? raw.height ?? null,
      timings_ms: raw.timings_ms,
    });
  } catch (error) {
    console.error("Error running interactive segmentation:", error);
    return res.status(500).json({ error: "Failed to run interactive segmentation" });
  }
});

/* ------------------------------------------------------------------ */
/* POST /api/images/generations                                        */
/* ------------------------------------------------------------------ */

router.post(
  "/generations",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const userId = req.user?.id;
      if (!userId) return res.status(401).json({ error: "Unauthorized" });

      const {
        model,
        prompt,
        size,
        width,
        height,
        steps,
        guidance_scale,
        seed,
        lora,
        lora_scale,
        negative_prompt,
        conversationId,
        key_id,
      } = req.body as Record<string, unknown> & {
        model?: string;
        prompt?: string;
        conversationId?: string | null;
        key_id?: string;
      };

      if (!prompt || typeof prompt !== "string") {
        return res.status(400).json({ error: "`prompt` is required" });
      }

      const resolved = selectImageModel(model as string | undefined);
      if (!resolved) {
        return res.status(503).json({
          error: "No image-capable model is configured on this gateway",
        });
      }

      // Build upstream body
      const upstreamBody: Record<string, unknown> = { model: resolved.modelName, prompt: prompt };
      if (size) upstreamBody.size = size;
      if (width !== undefined) upstreamBody.width = width;
      if (height !== undefined) upstreamBody.height = height;
      if (steps !== undefined) upstreamBody.steps = steps;
      if (guidance_scale !== undefined) upstreamBody.guidance_scale = guidance_scale;
      if (seed !== undefined) upstreamBody.seed = seed;
      if (lora !== undefined) upstreamBody.lora = lora;
      if (lora_scale !== undefined) upstreamBody.lora_scale = lora_scale;
      if (negative_prompt !== undefined && negative_prompt !== "") {
        upstreamBody.negative_prompt = negative_prompt;
      }
      if (negative_prompt !== undefined) upstreamBody.negative_prompt = negative_prompt;

      const gatewayRequestId = mintGatewayRequestId();
      const { statusCode, json } = await proxyImageRequest(
        resolved.baseUrl,
        "/images/generations",
        upstreamBody,
        gatewayRequestId,
      );

      if (statusCode < 200 || statusCode >= 400) {
        const upstreamMsg = extractUpstreamErrorMessage(json);
        console.error(
          `[Images] /generations model="${resolved.modelName}" failed (HTTP ${statusCode}):`,
          upstreamMsg || JSON.stringify(json),
        );
        return res.status(statusCode).json({
          error: upstreamMsg || "Upstream image generation failed",
          detail: json,
        });
      }

      // Persist returned images
      const savedAssets: Array<{
        assetId: string;
        url: string;
        width: number | null;
        height: number | null;
      }> = [];

      for (const entry of json.data || []) {
        const buf = decodeBase64(entry.b64_json || "");
        if (!buf) continue;
        const asset = saveMediaAsset({
          userId,
          conversationId: conversationId ?? null,
          kind: "generated",
          mimeType: "image/png",
          data: buf,
          width: json.width ?? null,
          height: json.height ?? null,
          metadata: {
            prompt,
            ...(negative_prompt ? { negative_prompt } : {}),
            model: resolved.modelName,
            steps,
            guidance_scale,
            seed,
            lora,
            lora_scale,
            size: size || (width && height ? `${width}x${height}` : undefined),
            timings_ms: json.timings_ms,
            created: json.created,
          },
        });
        savedAssets.push({
          assetId: asset.id,
          url: asset.url,
          width: asset.width,
          height: asset.height,
        });

        // Append image_artifact event to conversation if context exists
        if (conversationId) {
          appendImageArtifactEvent(conversationId, userId, {
            assetId: asset.id,
            url: asset.url,
            kind: "generated",
            prompt,
            model: resolved.modelName,
            width: asset.width,
            height: asset.height,
            timings_ms: json.timings_ms,
          });
        }
      }

      return res.json({
        created: json.created ?? Math.floor(Date.now() / 1000),
        model: json.model ?? resolved.modelName,
        width: json.width,
        height: json.height,
        timings_ms: json.timings_ms,
        params: upstreamBody,
        assets: savedAssets,
        gatewayRequestId,
        serverName: resolved.baseUrl,
      });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error("Image generation error:", msg);
      if (!res.headersSent) res.status(502).json({ error: msg });
    }
  },
);

/* ------------------------------------------------------------------ */
/* POST /api/images/edits                                              */
/* ------------------------------------------------------------------ */

router.post(
  "/edits",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const userId = req.user?.id;
      if (!userId) return res.status(401).json({ error: "Unauthorized" });

      const {
        model,
        images,
        mask,
        mask_dilate_px,
        mask_feather_px,
        inpaint_mode,
        expand_mask_for_shadows,
        max_dim,
        crop_padding,
        width,
        height,
        prompt,
        steps,
        guidance_scale,
        seed,
        lora,
        lora_scale,
        negative_prompt,
        conversationId,
        key_id,
      } = req.body as Record<string, unknown> & {
        model?: string;
        images?: (string | { assetId?: string; dataUrl?: string })[];
        mask?: string;
        inpaint_mode?: string;
        expand_mask_for_shadows?: boolean;
        max_dim?: number;
        crop_padding?: number;
        width?: number;
        height?: number;
        prompt?: string;
        negative_prompt?: string;
        conversationId?: string | null;
        key_id?: string;
      };

      const parsedInpaintMode = parseInpaintMode(inpaint_mode);
      const rawPrompt = typeof prompt === "string" ? prompt.trim() : "";
      if (!rawPrompt && parsedInpaintMode !== "erase") {
        return res.status(400).json({ error: "`prompt` is required" });
      }
      const effectivePrompt = rawPrompt || DEFAULT_MAGIC_ERASER_PROMPT;

      const resolved = selectImageModel(model as string | undefined);
      if (!resolved) {
        return res.status(503).json({
          error: "No image-capable model is configured on this gateway",
        });
      }

      // Resolve reference images: assetId -> base64 or direct/data-URL base64
      const resolvedImages: string[] = [];
      for (const img of images || []) {
        if (typeof img === "string") {
          resolvedImages.push(img.replace(/^data:.*?;base64,/, ""));
        } else if (img.assetId) {
          const found = getMediaAssetForUser(img.assetId, userId);
          if (!found) {
            return res
              .status(404)
              .json({ error: `Image asset ${img.assetId} not found` });
          }
          const buf = fs.readFileSync(found.diskPath);
          resolvedImages.push(buf.toString("base64"));
        } else if (img.dataUrl) {
          resolvedImages.push(img.dataUrl.replace(/^data:.*?;base64,/, ""));
        }
      }

      // Resolve mask
      let resolvedMask: string | undefined;
      if (mask && typeof mask === "string") {
        if (mask.startsWith("data:")) {
          resolvedMask = mask.replace(/^data:.*?;base64,/, "");
        } else {
          resolvedMask = mask;
        }
      } else if (mask && typeof mask === "object" && (mask as any).assetId) {
        const found = getMediaAssetForUser((mask as any).assetId, userId);
        if (found) {
          resolvedMask = fs.readFileSync(found.diskPath).toString("base64");
        }
      }

      // Build upstream body
      const upstreamBody: Record<string, unknown> = {
        model: resolved.modelName,
        prompt: effectivePrompt,
        images: resolvedImages.length > 0 ? resolvedImages : undefined,
      };
      if (resolvedMask !== undefined) upstreamBody.mask = resolvedMask;
      if (!resolvedMask) {
        if (typeof width === "number" && Number.isFinite(width) && width >= 64) {
          upstreamBody.width = Math.round(width);
        }
        if (typeof height === "number" && Number.isFinite(height) && height >= 64) {
          upstreamBody.height = Math.round(height);
        }
      }
      if (mask_dilate_px !== undefined) upstreamBody.mask_dilate_px = mask_dilate_px;
      if (mask_feather_px !== undefined) upstreamBody.mask_feather_px = mask_feather_px;
      if (parsedInpaintMode !== undefined) upstreamBody.inpaint_mode = parsedInpaintMode;
      if (typeof expand_mask_for_shadows === "boolean") {
        upstreamBody.expand_mask_for_shadows = expand_mask_for_shadows;
      }
      if (typeof max_dim === "number" && Number.isFinite(max_dim) && max_dim >= 256) {
        upstreamBody.max_dim = Math.min(2048, Math.round(max_dim));
      }
      if (typeof crop_padding === "number" && Number.isFinite(crop_padding) && crop_padding > 1) {
        upstreamBody.crop_padding = crop_padding;
      }
      if (steps !== undefined) upstreamBody.steps = steps;
      if (guidance_scale !== undefined) upstreamBody.guidance_scale = guidance_scale;
      if (seed !== undefined) upstreamBody.seed = seed;
      if (lora !== undefined) upstreamBody.lora = lora;
      if (lora_scale !== undefined) upstreamBody.lora_scale = lora_scale;
      if (negative_prompt !== undefined && negative_prompt !== "") {
        upstreamBody.negative_prompt = negative_prompt;
      }

      const gatewayRequestId = mintGatewayRequestId();
      const { statusCode, json } = await proxyImageRequest(
        resolved.baseUrl,
        "/images/edits",
        upstreamBody,
        gatewayRequestId,
      );

      if (statusCode < 200 || statusCode >= 400) {
        const upstreamMsg = extractUpstreamErrorMessage(json);
        console.error(
          `[Images] /edits model="${resolved.modelName}" failed (HTTP ${statusCode}):`,
          upstreamMsg || JSON.stringify(json),
        );
        return res.status(statusCode).json({
          error: upstreamMsg || "Upstream image edit failed",
          detail: json,
        });
      }

      // Persist returned images
      const savedAssets: Array<{
        assetId: string;
        url: string;
        width: number | null;
        height: number | null;
      }> = [];

      for (const entry of json.data || []) {
        const buf = decodeBase64(entry.b64_json || "");
        if (!buf) continue;
        const asset = saveMediaAsset({
          userId,
          conversationId: conversationId ?? null,
          kind: "edited",
          mimeType: "image/png",
          data: buf,
          width: json.width ?? null,
          height: json.height ?? null,
          metadata: {
            prompt: effectivePrompt,
            ...(negative_prompt ? { negative_prompt } : {}),
            model: resolved.modelName,
            steps,
            guidance_scale,
            seed,
            lora,
            lora_scale,
            mask_dilate_px,
            mask_feather_px,
            ...(parsedInpaintMode ? { inpaint_mode: parsedInpaintMode } : {}),
            refCount: resolvedImages.length,
            timings_ms: json.timings_ms,
          },
        });
        savedAssets.push({
          assetId: asset.id,
          url: asset.url,
          width: asset.width,
          height: asset.height,
        });

        // Append image_artifact event to conversation if context exists
        if (conversationId) {
          appendImageArtifactEvent(conversationId, userId, {
            assetId: asset.id,
            url: asset.url,
            kind: "edited",
            prompt,
            model: resolved.modelName,
            width: asset.width,
            height: asset.height,
            timings_ms: json.timings_ms,
          });
        }
      }

      return res.json({
        created: json.created ?? Math.floor(Date.now() / 1000),
        model: json.model ?? resolved.modelName,
        width: json.width,
        height: json.height,
        timings_ms: json.timings_ms,
        params: upstreamBody,
        assets: savedAssets,
        gatewayRequestId,
        serverName: resolved.baseUrl,
      });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error("Image edit error:", msg);
      if (!res.headersSent) res.status(502).json({ error: msg });
    }
  },
);

/* ------------------------------------------------------------------ */
/* Server-side async image jobs (survive refresh & run 1..4 batches)   */
/* ------------------------------------------------------------------ */

router.get("/jobs", requireAuth, (req: SessionRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  return res.json({ jobs: listImageJobsForUser(userId) });
});

router.post("/jobs", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const {
      kind,
      model,
      prompt,
      negative_prompt,
      width,
      height,
      steps,
      guidance_scale,
      seed,
      randomize,
      count,
      lora,
      lora_scale,
      images,
      mask,
      mask_dilate_px,
      mask_feather_px,
      inpaint_mode,
      expand_mask_for_shadows,
      max_dim,
      crop_padding,
    } = req.body as Record<string, unknown> & {
      kind?: "generate" | "edit";
      model?: string;
      prompt?: string;
      negative_prompt?: string;
      width?: number;
      height?: number;
      steps?: number;
      guidance_scale?: number;
      seed?: number;
      randomize?: boolean;
      count?: number;
      lora?: string;
      lora_scale?: number;
      images?: (string | { assetId?: string; dataUrl?: string })[];
      mask?: string | { assetId?: string };
      mask_dilate_px?: number;
      mask_feather_px?: number;
      inpaint_mode?: string;
      expand_mask_for_shadows?: boolean;
      max_dim?: number;
      crop_padding?: number;
    };

    const parsedInpaintMode = parseInpaintMode(inpaint_mode);
    const rawPrompt = typeof prompt === "string" ? prompt.trim() : "";
    if (!rawPrompt && parsedInpaintMode !== "erase") {
      return res.status(400).json({ error: "`prompt` is required" });
    }
    const effectivePrompt = rawPrompt || DEFAULT_MAGIC_ERASER_PROMPT;

    const resolved = selectImageModel(model);
    if (!resolved) {
      return res.status(503).json({
        error: "No image-capable model is configured on this gateway",
      });
    }

    const effectiveKind: "generate" | "edit" =
      kind === "edit" || (Array.isArray(images) && images.length > 0)
        ? "edit"
        : "generate";

    const resolvedImages: string[] = [];
    if (effectiveKind === "edit") {
      for (const img of images || []) {
        if (typeof img === "string") {
          resolvedImages.push(img.replace(/^data:.*?;base64,/, ""));
        } else if (img?.assetId) {
          const found = getMediaAssetForUser(img.assetId, userId);
          if (!found) {
            return res
              .status(404)
              .json({ error: `Image asset ${img.assetId} not found` });
          }
          resolvedImages.push(fs.readFileSync(found.diskPath).toString("base64"));
        } else if (img?.dataUrl) {
          resolvedImages.push(img.dataUrl.replace(/^data:.*?;base64,/, ""));
        }
      }
    }

    let resolvedMask: string | undefined;
    if (typeof mask === "string" && mask) {
      resolvedMask = mask.replace(/^data:.*?;base64,/, "");
    } else if (mask && typeof mask === "object" && mask.assetId) {
      const found = getMediaAssetForUser(mask.assetId, userId);
      if (found) {
        resolvedMask = fs.readFileSync(found.diskPath).toString("base64");
      }
    }

    const job = startImageJob({
      userId,
      kind: effectiveKind,
      modelName: resolved.modelName,
      baseUrl: resolved.baseUrl,
      prompt: effectivePrompt,
      negativePrompt: typeof negative_prompt === "string" ? negative_prompt : undefined,
      width: typeof width === "number" ? width : undefined,
      height: typeof height === "number" ? height : undefined,
      steps: typeof steps === "number" ? steps : undefined,
      guidanceScale: typeof guidance_scale === "number" ? guidance_scale : undefined,
      seed: typeof seed === "number" ? seed : undefined,
      randomize: randomize !== false,
      count: typeof count === "number" ? count : 1,
      lora: typeof lora === "string" && lora ? lora : undefined,
      loraScale: typeof lora_scale === "number" ? lora_scale : undefined,
      resolvedImages,
      resolvedMask,
      maskDilatePx: typeof mask_dilate_px === "number" ? mask_dilate_px : undefined,
      maskFeatherPx: typeof mask_feather_px === "number" ? mask_feather_px : undefined,
      inpaintMode: parsedInpaintMode,
      expandMaskForShadows: typeof expand_mask_for_shadows === "boolean" ? expand_mask_for_shadows : undefined,
      maxDim: typeof max_dim === "number" && Number.isFinite(max_dim) && max_dim >= 256
        ? Math.min(2048, Math.round(max_dim))
        : undefined,
      cropPadding: typeof crop_padding === "number" && Number.isFinite(crop_padding) && crop_padding > 1
        ? crop_padding
        : undefined,
      executeUpstream: (upstreamPath, body, gatewayRequestId, signal) =>
        proxyImageRequest(
          resolved.baseUrl,
          upstreamPath,
          body,
          gatewayRequestId,
          0,
          signal,
        ),
    });

    return res.status(202).json({ job });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error starting image job:", msg);
    return res.status(500).json({ error: msg });
  }
});

router.post("/jobs/:jobId/cancel", requireAuth, (req: SessionRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: "Unauthorized" });

  const jobId = Array.isArray(req.params.jobId) ? req.params.jobId[0] : req.params.jobId;
  const result = cancelImageJobForUser(jobId, userId);
  if (!result) {
    return res.status(404).json({ error: "Image job not found" });
  }
  return res.json({
    job: result.job,
    gatewayRequestId: result.gatewayRequestId,
  });
});

/* ------------------------------------------------------------------ */
/* POST /api/images/upload — Save studio photo upload(s) to gallery    */
/* ------------------------------------------------------------------ */

const ALLOWED_UPLOAD_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);

router.post("/upload", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const body = req.body as {
      dataUrl?: string;
      name?: string;
      width?: number;
      height?: number;
      images?: Array<{ dataUrl: string; name?: string; width?: number; height?: number }>;
    };

    const items = Array.isArray(body.images)
      ? body.images
      : body.dataUrl
        ? [{ dataUrl: body.dataUrl, name: body.name, width: body.width, height: body.height }]
        : [];

    if (items.length === 0) {
      return res.status(400).json({ error: "`dataUrl` or `images` array is required" });
    }

    const saved = [];
    for (const item of items.slice(0, 20)) {
      if (!item?.dataUrl || typeof item.dataUrl !== "string") continue;
      const match = item.dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (!match) {
        return res.status(400).json({ error: "Invalid image dataUrl format" });
      }
      const mimeType = match[1].toLowerCase();
      if (!ALLOWED_UPLOAD_MIMES.has(mimeType)) {
        return res.status(400).json({ error: `Unsupported image type: ${mimeType}` });
      }
      const buf = decodeBase64(match[2]);
      if (!buf || buf.length === 0) {
        return res.status(400).json({ error: "Invalid base64 image payload" });
      }
      const width =
        typeof item.width === "number" && Number.isFinite(item.width) && item.width > 0
          ? Math.round(item.width)
          : null;
      const height =
        typeof item.height === "number" && Number.isFinite(item.height) && item.height > 0
          ? Math.round(item.height)
          : null;

      const asset = saveMediaAsset({
        userId,
        conversationId: null,
        kind: "upload",
        mimeType,
        data: buf,
        width,
        height,
        metadata: {
          source: "studio-upload",
          ...(item.name ? { originalName: item.name } : {}),
        },
      });
      saved.push({
        assetId: asset.id,
        url: asset.url,
        thumbUrl: asset.thumbUrl,
        kind: asset.kind,
        mimeType: asset.mimeType,
        width: asset.width,
        height: asset.height,
        sizeBytes: asset.sizeBytes,
        createdAt: asset.createdAt,
        deletedAt: asset.deletedAt,
        conversationId: asset.conversationId,
        metadata: asset.metadata,
      });
    }

    return res.json({ assets: saved });
  } catch (error) {
    console.error("Error uploading studio image:", error);
    return res.status(500).json({ error: "Failed to upload image" });
  }
});

/* ------------------------------------------------------------------ */
/* GET /api/images — Paginated user gallery                            */
/* ------------------------------------------------------------------ */

router.get("/", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const kindParam = req.query.kind as string | string[] | undefined;
    const mediaParam = typeof req.query.media === "string" ? req.query.media.toLowerCase() : "all";
    let kinds: import("../utils/mediaStore").MediaAssetKind[] | undefined;
    let includeStandaloneUploads = false;
    if (kindParam) {
      const valid = ["upload", "mask", "generated", "edited", "video"];
      const arr = Array.isArray(kindParam) ? kindParam : [kindParam];
      kinds = arr.filter((k) => valid.includes(k)) as typeof kinds;
    }
    // Default: unified gallery (photos + videos + standalone studio uploads; excludes chat attachments)
    if (!kinds || kinds.length === 0) {
      if (mediaParam === "video") {
        kinds = ["video"];
        includeStandaloneUploads = false;
      } else if (mediaParam === "image") {
        kinds = ["generated", "edited"];
        includeStandaloneUploads = true;
      } else {
        kinds = ["generated", "edited", "video"];
        includeStandaloneUploads = true;
      }
    }

    const conversationId =
      typeof req.query.conversationId === "string"
        ? req.query.conversationId
        : undefined;
    const includeDeleted = req.query.includeDeleted === "true";
    const onlyDeleted = req.query.onlyDeleted === "true";
    const parsedLimit = parseInt(String(req.query.limit ?? "50"), 10);
    const parsedOffset = parseInt(String(req.query.offset ?? "0"), 10);
    const limit = Number.isNaN(parsedLimit) ? 50 : Math.min(200, Math.max(1, parsedLimit));
    const offset = Number.isNaN(parsedOffset) ? 0 : Math.max(0, parsedOffset);

    const queryOpts = {
      kind: kinds,
      conversationId,
      includeDeleted,
      onlyDeleted,
      includeStandaloneUploads,
    };

    const assets = listMediaAssetsForUser(userId, { ...queryOpts, limit, offset });
    const counted = countMediaAssetsForUser(userId, queryOpts);
    const total = counted > 0 || assets.length === 0 ? counted : assets.length;

    res.json({
      assets: assets.map((a) => ({
        assetId: a.id,
        url: a.url,
        thumbUrl: a.thumbUrl,
        kind: a.kind,
        mimeType: a.mimeType,
        width: a.width,
        height: a.height,
        sizeBytes: a.sizeBytes,
        createdAt: a.createdAt,
        deletedAt: a.deletedAt,
        conversationId: a.conversationId,
        metadata: a.metadata,
      })),
      total,
      limit,
      offset,
    });
  } catch (error) {
    console.error("Error listing image gallery:", error);
    res.status(500).json({ error: "Failed to list images" });
  }
});

/* ------------------------------------------------------------------ */
/* GET /api/images/asset/:assetId — Single asset metadata              */
/* ------------------------------------------------------------------ */

router.get("/asset/:assetId", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const assetId = Array.isArray(req.params.assetId)
      ? req.params.assetId[0]
      : req.params.assetId;
    const found = getMediaAssetForUser(assetId, userId);
    if (!found) {
      return res.status(404).json({ error: "Image asset not found" });
    }
    const { asset } = found;
    return res.json({
      asset: {
        assetId: asset.id,
        url: asset.url,
        thumbUrl: asset.thumbUrl,
        kind: asset.kind,
        mimeType: asset.mimeType,
        width: asset.width,
        height: asset.height,
        sizeBytes: asset.sizeBytes,
        createdAt: asset.createdAt,
        deletedAt: asset.deletedAt,
        conversationId: asset.conversationId,
        metadata: asset.metadata,
      },
    });
  } catch (error) {
    console.error("Error fetching image asset metadata:", error);
    return res.status(500).json({ error: "Failed to load image asset" });
  }
});

/* ------------------------------------------------------------------ */
/* DELETE /api/images/trash — Permanently empty user's trash           */
/* ------------------------------------------------------------------ */

router.delete("/trash", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const count = emptyTrashForUser(userId);
    return res.json({ deleted: count });
  } catch (error) {
    console.error("Error emptying image trash:", error);
    return res.status(500).json({ error: "Failed to empty trash" });
  }
});

/* ------------------------------------------------------------------ */
/* DELETE /api/images/:assetId                                         */
/* ------------------------------------------------------------------ */

router.delete("/:assetId", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const assetId = Array.isArray(req.params.assetId)
      ? req.params.assetId[0]
      : req.params.assetId;

    const purge = req.query.purge === "true";
    const deleted = deleteMediaAssetForUser(assetId, userId, { purge });
    if (!deleted) {
      return res.status(404).json({ error: "Image asset not found" });
    }
    return res.json({ deleted: true });
  } catch (error) {
    console.error("Error deleting image asset:", error);
    return res.status(500).json({ error: "Failed to delete image asset" });
  }
});

/* ------------------------------------------------------------------ */
/* POST /api/images/bulk-delete                                        */
/* ------------------------------------------------------------------ */

router.post("/bulk-delete", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const { assetIds, purge } = req.body as { assetIds?: string[]; purge?: boolean };
    if (!Array.isArray(assetIds) || assetIds.length === 0) {
      return res.status(400).json({ error: "`assetIds` array is required" });
    }

    const count = bulkDeleteMediaAssetsForUser(assetIds, userId, {
      purge: Boolean(purge),
    });
    return res.json({ deleted: count });
  } catch (error) {
    console.error("Error bulk-deleting image assets:", error);
    return res.status(500).json({ error: "Failed to bulk-delete image assets" });
  }
});

/* ------------------------------------------------------------------ */
/* POST /api/images/restore/:assetId                                   */
/* ------------------------------------------------------------------ */

router.post("/restore/:assetId", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const assetId = Array.isArray(req.params.assetId)
      ? req.params.assetId[0]
      : req.params.assetId;

    const restored = restoreMediaAsset(assetId, userId);
    if (!restored) {
      return res.status(404).json({ error: "Asset not found or not in trash" });
    }
    return res.json({ restored: true });
  } catch (error) {
    console.error("Error restoring image asset:", error);
    return res.status(500).json({ error: "Failed to restore image asset" });
  }
});

export default router;
