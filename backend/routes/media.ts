import express, { Response } from "express";
import fs from "fs";
import { requireAuth, SessionRequest } from "../middleware/auth";
import {
  deleteMediaAssetForUser,
  getMediaAssetForUser,
  listMediaAssetsForUser,
  MediaAssetKind,
} from "../utils/mediaStore";
import { ensureThumbnail } from "../utils/thumbnailer";

const router = express.Router();

const getQueryString = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
};

const getParamString = (value: string | string[] | undefined): string => {
  if (Array.isArray(value)) return value[0] || "";
  return value || "";
};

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

    res.setHeader("Content-Type", found.asset.mimeType);
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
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
