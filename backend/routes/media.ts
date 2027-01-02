import express, { Response } from "express";
import fs from "fs";
import * as database from "../database";
import { requireAuth, SessionRequest } from "../middleware/auth";
import {
  deleteMediaAssetForUser,
  getMediaAssetForUser,
  listMediaAssetsForUser,
  MediaAssetKind,
  saveMediaAsset,
} from "../utils/mediaStore";
import { estimateMediaRuntime } from "../utils/mediaTimingStore";
import { ensureThumbnail } from "../utils/thumbnailer";
import {
  detectImageDimensions,
  detectImageMimeFromBuffer,
  parseBase64ImageInput,
} from "../utils/visionHydrator";

const router = express.Router();

const ALLOWED_UPLOAD_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const ALLOWED_UPLOAD_KINDS = new Set<MediaAssetKind>(["upload", "mask"]);
const MAX_UPLOAD_BYTES =
  Math.max(1, parseInt(process.env.MAX_IMAGE_UPLOAD_MB || "25", 10) || 25) *
  1024 *
  1024;

const getQueryString = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
};

const getParamString = (value: string | string[] | undefined): string => {
  if (Array.isArray(value)) return value[0] || "";
  return value || "";
};

router.get("/estimate", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const kindRaw = getQueryString(req.query.kind);
    const kind = kindRaw === "video" ? "video" : "image";
    const model = getQueryString(req.query.model) || "";
    const width = parseInt(getQueryString(req.query.width) || "0", 10);
    const height = parseInt(getQueryString(req.query.height) || "0", 10);
    const numFrames = parseInt(getQueryString(req.query.num_frames) || "0", 10) || undefined;
    const steps = parseInt(getQueryString(req.query.steps) || "0", 10) || undefined;
    const twoStage = getQueryString(req.query.two_stage) === "true";
    const hasAudio = getQueryString(req.query.audio) !== "false";
    const batchCount = parseInt(getQueryString(req.query.batch_count) || "1", 10) || 1;
    const serverKey = getQueryString(req.query.server_key);

    const estimate = estimateMediaRuntime({
      kind,
      model,
      serverKey,
      width,
      height,
      numFrames,
      steps,
      twoStage,
      hasAudio,
      batchCount,
    });
    return res.json(estimate);
  } catch (error) {
    console.error("Error computing media runtime estimate:", error);
    return res.status(500).json({ error: "Failed to compute runtime estimate" });
  }
});

router.get("/", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const userId = req.user.id;
    const rawKind = getQueryString(req.query.kind);
    const conversationId = getQueryString(req.query.conversationId);
    const limitRaw = getQueryString(req.query.limit);
    const offsetRaw = getQueryString(req.query.offset);

    const validKinds: MediaAssetKind[] = [
      "upload",
      "mask",
      "generated",
      "edited",
      "video",
    ];
    const kind =
      rawKind && validKinds.includes(rawKind as MediaAssetKind)
        ? (rawKind as MediaAssetKind)
        : undefined;

    const assets = listMediaAssetsForUser(userId, {
      kind,
      conversationId,
      limit: limitRaw ? parseInt(limitRaw, 10) : undefined,
      offset: offsetRaw ? parseInt(offsetRaw, 10) : undefined,
    });

    return res.json({ assets });
  } catch (error) {
    console.error("Error listing media assets:", error);
    return res.status(500).json({ error: "Failed to list media assets" });
  }
});

router.post("/", requireAuth, async (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user.id;
    const {
      data,
      mimeType: rawMimeType,
      kind: rawKind,
      conversationId,
      filename,
    } = req.body || {};

    if (typeof data !== "string" || !data.trim()) {
      return res.status(400).json({ error: "Image 'data' (base64 or data URL) is required" });
    }

    const parsed = parseBase64ImageInput(data, typeof rawMimeType === "string" ? rawMimeType : undefined);
    if (!parsed || parsed.buffer.length === 0) {
      return res.status(400).json({ error: "Invalid base64 image payload" });
    }

    if (parsed.buffer.length > MAX_UPLOAD_BYTES) {
      return res.status(413).json({
        error: `Image exceeds maximum allowed size of ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB`,
      });
    }

    const detectedMime = detectImageMimeFromBuffer(parsed.buffer) || parsed.mimeType;
    const normalizedMime = detectedMime === "image/jpg" ? "image/jpeg" : detectedMime;
    if (!normalizedMime || !ALLOWED_UPLOAD_MIMES.has(normalizedMime)) {
      return res.status(415).json({
        error: `Unsupported image MIME type "${normalizedMime || "unknown"}". Allowed: PNG, JPEG, WebP, GIF.`,
      });
    }

    const kind: MediaAssetKind =
      typeof rawKind === "string" && ALLOWED_UPLOAD_KINDS.has(rawKind as MediaAssetKind)
        ? (rawKind as MediaAssetKind)
        : "upload";

    let validatedConversationId: string | null = null;
    if (typeof conversationId === "string" && conversationId.trim()) {
      const db = database.getDb();
      const owned = db
        ?.prepare(`SELECT id FROM conversations WHERE id = ? AND user_id = ?`)
        .get(conversationId.trim(), userId);
      if (!owned) {
        return res.status(404).json({ error: "Conversation not found" });
      }
      validatedConversationId = conversationId.trim();
    }

    const dims = await detectImageDimensions(parsed.buffer, normalizedMime);
    const metadata: Record<string, unknown> = {};
    if (typeof filename === "string" && filename.trim()) {
      metadata.filename = filename.trim().slice(0, 200);
    }

    const asset = saveMediaAsset({
      userId,
      conversationId: validatedConversationId,
      kind,
      mimeType: normalizedMime,
      data: parsed.buffer,
      width: dims?.width ?? null,
      height: dims?.height ?? null,
      metadata,
    });

    return res.status(201).json({
      assetId: asset.id,
      url: asset.url,
      thumbUrl: asset.thumbUrl,
      mimeType: asset.mimeType,
      width: asset.width,
      height: asset.height,
      sizeBytes: asset.sizeBytes,
    });
  } catch (error) {
    console.error("Error uploading media asset:", error);
    return res.status(500).json({ error: "Failed to upload media asset" });
  }
});

router.get("/:assetId/thumb", requireAuth, async (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user.id;
    const assetId = getParamString(req.params.assetId);
    const found = getMediaAssetForUser(assetId, userId);

    if (!found || !fs.existsSync(found.diskPath)) {
      return res.status(404).json({ error: "Media asset not found" });
    }

    const tool = typeof found.asset.metadata?.tool === "string" ? found.asset.metadata.tool : "";
    const isCutout = tool === "cutout" || tool === "smart_cutout";
    const thumb = await ensureThumbnail(found.diskPath, found.asset.id, found.asset.mimeType, isCutout);
    const targetPath = thumb?.diskPath ?? found.diskPath;
    const targetMime = thumb?.mimeType ?? found.asset.mimeType;

    res.setHeader("Content-Type", targetMime);
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return fs.createReadStream(targetPath).pipe(res);
  } catch (error) {
    console.error("Error serving media thumbnail:", error);
    return res.status(500).json({ error: "Failed to read media thumbnail" });
  }
});

router.get("/:assetId", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user.id;
    const assetId = getParamString(req.params.assetId);
    const found = getMediaAssetForUser(assetId, userId);

    if (!found || !fs.existsSync(found.diskPath)) {
      return res.status(404).json({ error: "Media asset not found" });
    }

    const stat = fs.statSync(found.diskPath);
    const totalSize = stat.size;
    const rangeHeader = req.headers.range;

    res.setHeader("Content-Type", found.asset.mimeType);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");

    if (rangeHeader && typeof rangeHeader === "string") {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!match) {
        res.setHeader("Content-Range", `bytes */${totalSize}`);
        return res.status(416).end();
      }
      const start = match[1] ? parseInt(match[1], 10) : Math.max(0, totalSize - (match[2] ? parseInt(match[2], 10) : 0));
      const end = match[2] && match[1] ? Math.min(totalSize - 1, parseInt(match[2], 10)) : totalSize - 1;
      if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start > end || start >= totalSize) {
        res.setHeader("Content-Range", `bytes */${totalSize}`);
        return res.status(416).end();
      }
      const chunkSize = end - start + 1;
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${totalSize}`);
      res.setHeader("Content-Length", String(chunkSize));
      return fs.createReadStream(found.diskPath, { start, end }).pipe(res);
    }

    res.setHeader("Content-Length", String(totalSize));
    return fs.createReadStream(found.diskPath).pipe(res);
  } catch (error) {
    console.error("Error serving media asset:", error);
    return res.status(500).json({ error: "Failed to read media asset" });
  }
});

router.delete(
  "/:assetId",
  requireAuth,
  (req: SessionRequest, res: Response) => {
    try {
      const userId = req.user.id;
      const assetId = getParamString(req.params.assetId);
      const deleted = deleteMediaAssetForUser(assetId, userId);
      if (!deleted) {
        return res.status(404).json({ error: "Media asset not found" });
      }
      return res.json({ deleted: true });
    } catch (error) {
      console.error("Error deleting media asset:", error);
      return res.status(500).json({ error: "Failed to delete media asset" });
    }
  },
);

export default router;
