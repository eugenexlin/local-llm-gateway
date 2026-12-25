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
  listImageJobsForUser,
  startImageJob,
  type InpaintMode,
} from "../utils/imageJobManager";
import { getAggregatedVisionCapabilities } from "../utils/flexTelemetry";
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
 */
function proxyImageRequest(
  baseUrl: string,
  path: string,
  body: Record<string, unknown>,
  gatewayRequestId: string,
  timeoutMs: number = 600_000,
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
        timeout: timeoutMs,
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

    const onAbort = () => {
      req.destroy();
      reject(new Error("Request aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    req.on("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    req.on("timeout", () => {
      signal?.removeEventListener("abort", onAbort);
      req.destroy();
      reject(new Error(`Upstream image request timed out after ${timeoutMs}ms`));
    });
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
        return res.status(statusCode).json({
          error: "Upstream image generation failed",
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
        return res.status(statusCode).json({
          error: "Upstream image edit failed",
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
          600_000,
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
    let kinds: import("../utils/mediaStore").MediaAssetKind[] | undefined;
    let includeStandaloneUploads = false;
    if (kindParam) {
      const valid = ["upload", "mask", "generated", "edited"];
      const arr = Array.isArray(kindParam) ? kindParam : [kindParam];
      kinds = arr.filter((k) => valid.includes(k)) as typeof kinds;
    }
    // Default: studio creations + standalone studio uploads (excludes chat attachments)
    if (!kinds || kinds.length === 0) {
      kinds = ["generated", "edited"];
      includeStandaloneUploads = true;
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
