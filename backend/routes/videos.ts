import express, { Response } from "express";
import http from "http";
import https from "https";
import fs from "fs";
import { selectModel, getServers } from "../config";
import { getModelInfo } from "../utils/serverHealth";
import { requireAuth, SessionRequest } from "../middleware/auth";
import {
  cancelVideoJobForUser,
  listVideoJobsForUser,
  startVideoJob,
  type UpstreamVideoJobResponse,
  type VideoJobMode,
} from "../utils/videoJobManager";
import {
  countMediaAssetsForUser,
  deleteMediaAssetForUser,
  emptyTrashForUser,
  getMediaAssetForUser,
  listMediaAssetsForUser,
  restoreMediaAsset,
  saveMediaAsset,
} from "../utils/mediaStore";
import { enhanceVideoPrompt } from "../utils/videoPromptEnhancer";
import {
  stitchVideoFiles,
  trimVideoFile,
  type StitchTransitionMode,
} from "../utils/videoMediaOps";

const router = express.Router();

function selectVideoModel(
  requestedModel?: string,
): { baseUrl: string; modelName: string } | null {
  if (requestedModel) {
    const match = selectModel(requestedModel);
    if (match) return { baseUrl: match.model.url, modelName: match.model.name };
  }
  const info = getModelInfo();
  for (const server of getServers()) {
    for (const model of server.models) {
      if (info[model.name]?.type === "video") {
        return { baseUrl: model.url, modelName: model.name };
      }
    }
  }
  return null;
}

function proxyVideoRequest(
  baseUrl: string,
  path: string,
  body: Record<string, unknown>,
  gatewayRequestId: string,
  signal?: AbortSignal,
): Promise<UpstreamVideoJobResponse> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(new Error("Request aborted"));
    }
    const url = `${baseUrl.replace(/\/+$/, "")}${path}`;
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
      sock.setTimeout(0);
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
    req.write(payload);
    req.end();
  });
}

function resolveKeyframeB64(
  input: { assetId?: string; dataUrl?: string } | string | undefined,
  userId: string,
): { b64?: string; assetId?: string; error?: string } {
  if (!input) return {};
  if (typeof input === "string") {
    const m = input.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/);
    return { b64: m ? m[1] : input };
  }
  if (input.assetId) {
    const found = getMediaAssetForUser(input.assetId, userId);
    if (!found || !fs.existsSync(found.diskPath)) {
      return { error: `Keyframe image asset not found: ${input.assetId}` };
    }
    return {
      b64: fs.readFileSync(found.diskPath).toString("base64"),
      assetId: input.assetId,
    };
  }
  if (input.dataUrl) {
    const m = input.dataUrl.match(/^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/);
    return { b64: m ? m[1] : input.dataUrl };
  }
  return {};
}

function snapMultiple(v: unknown, fallback: number, multiple = 32, minVal = 128, maxVal = 1920): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : fallback;
  const clamped = Math.max(minVal, Math.min(maxVal, Math.round(n)));
  return Math.max(minVal, Math.round(clamped / multiple) * multiple);
}

function snapFrames8kPlus1(v: unknown, fallback = 49): number {
  const n = typeof v === "number" && Number.isFinite(v) ? v : fallback;
  // LTX-2.5 RoPE max_pos[0] = 20s -> up to 481 frames @ 24fps (60*8 + 1)
  const clamped = Math.max(9, Math.min(481, Math.round(n)));
  const k = Math.max(1, Math.round((clamped - 1) / 8));
  return k * 8 + 1;
}

/* ------------------------------------------------------------------ */
/* GET /api/videos/jobs — Poll user's active & recent video jobs       */
/* ------------------------------------------------------------------ */

router.get("/jobs", requireAuth, (req: SessionRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  return res.json({ jobs: listVideoJobsForUser(userId) });
});

/* ------------------------------------------------------------------ */
/* POST /api/videos/jobs — Start background video generation job       */
/* ------------------------------------------------------------------ */

router.post("/jobs", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const {
      model,
      prompt,
      negative_prompt,
      width,
      height,
      num_frames,
      fps,
      steps,
      guidance_scale,
      audio_guidance_scale,
      seed,
      randomize,
      audio,
      two_stage,
      start_image,
      mid_image,
      end_image,
      start_strength,
      mid_frame,
      mid_strength,
      end_strength,
    } = req.body as Record<string, unknown>;

    const promptStr = typeof prompt === "string" ? prompt.trim() : "";
    const startKf = resolveKeyframeB64(
      start_image as { assetId?: string; dataUrl?: string } | string | undefined,
      userId,
    );
    if (startKf.error) return res.status(404).json({ error: startKf.error });

    const midKf = resolveKeyframeB64(
      mid_image as { assetId?: string; dataUrl?: string } | string | undefined,
      userId,
    );
    if (midKf.error) return res.status(404).json({ error: midKf.error });

    const endKf = resolveKeyframeB64(
      end_image as { assetId?: string; dataUrl?: string } | string | undefined,
      userId,
    );
    if (endKf.error) return res.status(404).json({ error: endKf.error });

    if (!promptStr && !startKf.b64) {
      return res.status(400).json({ error: "`prompt` or `start_image` is required" });
    }

    const resolved = selectVideoModel(typeof model === "string" ? model : undefined);
    if (!resolved) {
      return res.status(503).json({
        error: "No video generation model is configured on this gateway (expected LTX-2.5).",
      });
    }

    const mode: VideoJobMode =
      startKf.b64 && endKf.b64 ? "transition" : startKf.b64 ? "i2v" : "t2v";

    const twoStage = two_stage === true;
    const dimStep = twoStage ? 64 : 32;
    const finalWidth = snapMultiple(width, twoStage ? 1024 : 768, dimStep);
    const finalHeight = snapMultiple(height, twoStage ? 640 : 512, dimStep);
    const finalFrames = snapFrames8kPlus1(num_frames, 49);
    const finalFps =
      typeof fps === "number" && Number.isFinite(fps) && fps >= 8 && fps <= 60
        ? fps
        : 24;

    const job = startVideoJob({
      userId,
      mode,
      modelName: resolved.modelName,
      baseUrl: resolved.baseUrl,
      prompt: promptStr,
      negativePrompt:
        typeof negative_prompt === "string" && negative_prompt.trim()
          ? negative_prompt.trim()
          : undefined,
      width: finalWidth,
      height: finalHeight,
      numFrames: finalFrames,
      fps: finalFps,
      steps: typeof steps === "number" && steps > 0 ? Math.round(steps) : undefined,
      guidanceScale:
        typeof guidance_scale === "number" && guidance_scale > 0
          ? guidance_scale
          : undefined,
      audioGuidanceScale:
        typeof audio_guidance_scale === "number" && audio_guidance_scale > 0
          ? audio_guidance_scale
          : undefined,
      seed: typeof seed === "number" && Number.isFinite(seed) ? Math.floor(seed) : undefined,
      randomize: randomize !== false,
      enableAudio: audio !== false,
      twoStage,
      startImageB64: startKf.b64,
      midImageB64: midKf.b64,
      endImageB64: endKf.b64,
      startAssetId: startKf.assetId,
      midAssetId: midKf.assetId,
      endAssetId: endKf.assetId,
      startStrength:
        typeof start_strength === "number"
          ? Math.max(0, Math.min(1, start_strength))
          : undefined,
      midFrame:
        typeof mid_frame === "number" && Number.isFinite(mid_frame)
          ? Math.max(1, Math.min(finalFrames - 2, Math.round(mid_frame)))
          : undefined,
      midStrength:
        typeof mid_strength === "number"
          ? Math.max(0, Math.min(1, mid_strength))
          : undefined,
      endStrength:
        typeof end_strength === "number"
          ? Math.max(0, Math.min(1, end_strength))
          : undefined,
      executeUpstream: (upstreamPath, body, gatewayRequestId, signal) =>
        proxyVideoRequest(
          resolved.baseUrl,
          upstreamPath,
          body,
          gatewayRequestId,
          signal,
        ),
    });

    return res.status(202).json({ job });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    console.error("Error starting video job:", msg);
    return res.status(500).json({ error: msg });
  }
});

router.post("/jobs/:jobId/cancel", requireAuth, (req: SessionRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: "Unauthorized" });

  const jobId = Array.isArray(req.params.jobId) ? req.params.jobId[0] : req.params.jobId;
  const result = cancelVideoJobForUser(jobId, userId);
  if (!result) {
    return res.status(404).json({ error: "Video job not found" });
  }
  return res.json({
    job: result.job,
    gatewayRequestId: result.gatewayRequestId,
  });
});

/* ------------------------------------------------------------------ */
/* POST /api/videos/enhance-prompt — LLM cinematography & audio expand */
/* ------------------------------------------------------------------ */

router.post("/enhance-prompt", requireAuth, async (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const { prompt, mode, audio, chatModel } = req.body as Record<string, unknown>;
    const promptStr = typeof prompt === "string" ? prompt.trim() : "";
    if (!promptStr) {
      return res.status(400).json({ error: "`prompt` is required to enhance" });
    }
    const modeVal: VideoJobMode =
      mode === "i2v" || mode === "transition" ? mode : "t2v";

    const result = await enhanceVideoPrompt({
      prompt: promptStr,
      mode: modeVal,
      enableAudio: audio !== false,
      chatModel: typeof chatModel === "string" && chatModel.trim() ? chatModel.trim() : undefined,
    });
    return res.json(result);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const status = msg.includes("No chat LLM") ? 503 : 502;
    return res.status(status).json({ error: msg });
  }
});

/* ------------------------------------------------------------------ */
/* POST /api/videos/:assetId/trim — Frame-accurate clip slice/trim     */
/* ------------------------------------------------------------------ */

router.post("/:assetId/trim", requireAuth, async (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const assetId = Array.isArray(req.params.assetId)
      ? req.params.assetId[0]
      : req.params.assetId;
    const found = getMediaAssetForUser(assetId, userId);
    if (!found || found.asset.kind !== "video" || !fs.existsSync(found.diskPath)) {
      return res.status(404).json({ error: `Video asset not found: ${assetId}` });
    }

    const { startSec, endSec, excludeAudio } = req.body as Record<string, unknown>;
    if (typeof endSec !== "number" || !Number.isFinite(endSec) || endSec <= 0) {
      return res.status(400).json({ error: "`endSec` must be a positive number." });
    }

    const trimmed = await trimVideoFile(found.diskPath, {
      startSec: typeof startSec === "number" && Number.isFinite(startSec) ? startSec : 0,
      endSec,
      excludeAudio: excludeAudio === true,
    });

    const saved = saveMediaAsset({
      userId,
      kind: "video",
      mimeType: "video/mp4",
      data: trimmed.buffer,
      width: trimmed.width,
      height: trimmed.height,
      metadata: {
        ...(found.asset.metadata || {}),
        mode: "trimmed",
        trimmed_from: found.asset.id,
        duration_sec: trimmed.durationSec,
        fps: trimmed.fps,
        has_audio: trimmed.hasAudio,
      },
    });

    return res.status(201).json({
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
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return res.status(500).json({ error: `Failed to trim video: ${msg}` });
  }
});

/* ------------------------------------------------------------------ */
/* POST /api/videos/stitch — Concatenate 2..8 gallery videos into MP4  */
/* ------------------------------------------------------------------ */

router.post("/stitch", requireAuth, async (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const { assetIds, transition, excludeAudio, trimDuplicateFrames } = req.body as {
      assetIds?: unknown;
      transition?: unknown;
      excludeAudio?: unknown;
      trimDuplicateFrames?: unknown;
    };
    if (!Array.isArray(assetIds) || assetIds.length < 2 || assetIds.length > 8) {
      return res.status(400).json({ error: "Select between 2 and 8 video clips to stitch." });
    }

    const diskPaths: string[] = [];
    const sourceIds: string[] = [];
    const prompts: string[] = [];

    for (const rawId of assetIds) {
      if (typeof rawId !== "string" || !rawId.trim()) {
        return res.status(400).json({ error: "Invalid assetId in stitch list." });
      }
      const found = getMediaAssetForUser(rawId, userId);
      if (!found || found.asset.kind !== "video" || !fs.existsSync(found.diskPath)) {
        return res.status(404).json({ error: `Video asset not found: ${rawId}` });
      }
      diskPaths.push(found.diskPath);
      sourceIds.push(found.asset.id);
      if (typeof found.asset.metadata?.prompt === "string" && found.asset.metadata.prompt.trim()) {
        prompts.push(found.asset.metadata.prompt.trim());
      }
    }

    const modeVal: StitchTransitionMode = transition === "crossfade" ? "crossfade" : "cut";
    const stitched = await stitchVideoFiles(diskPaths, {
      transition: modeVal,
      excludeAudio: excludeAudio === true,
      trimDuplicateFrames: trimDuplicateFrames !== false,
    });

    const saved = saveMediaAsset({
      userId,
      kind: "video",
      mimeType: "video/mp4",
      data: stitched.buffer,
      width: stitched.width,
      height: stitched.height,
      metadata: {
        mode: "stitched",
        stitch_transition: modeVal,
        source_asset_ids: sourceIds,
        clip_count: sourceIds.length,
        duration_sec: stitched.durationSec,
        fps: stitched.fps,
        has_audio: stitched.hasAudio,
        prompt: prompts.length > 0 ? prompts.join(" -> ") : `Stitched ${sourceIds.length} clips`,
      },
    });

    return res.status(201).json({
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
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return res.status(500).json({ error: `Failed to stitch videos: ${msg}` });
  }
});

/* ------------------------------------------------------------------ */
/* GET /api/videos — Paginated user video library                      */
/* ------------------------------------------------------------------ */

router.get("/", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ error: "Unauthorized" });

    const onlyDeleted = req.query.onlyDeleted === "true";
    const parsedLimit = parseInt(String(req.query.limit ?? "40"), 10);
    const parsedOffset = parseInt(String(req.query.offset ?? "0"), 10);
    const limit = Number.isNaN(parsedLimit) ? 40 : Math.min(100, Math.max(1, parsedLimit));
    const offset = Number.isNaN(parsedOffset) ? 0 : Math.max(0, parsedOffset);

    const queryOpts = { kind: "video" as const, onlyDeleted };
    const assets = listMediaAssetsForUser(userId, { ...queryOpts, limit, offset });
    const total = countMediaAssetsForUser(userId, queryOpts);

    return res.json({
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
    console.error("Error listing videos:", error);
    return res.status(500).json({ error: "Failed to list videos" });
  }
});

router.delete("/trash", requireAuth, (req: SessionRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: "Unauthorized" });
  const deleted = emptyTrashForUser(userId, "video");
  return res.json({ deleted });
});

router.delete("/:assetId", requireAuth, (req: SessionRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: "Unauthorized" });

  const assetId = Array.isArray(req.params.assetId)
    ? req.params.assetId[0]
    : req.params.assetId;
  const purge = req.query.purge === "true";
  const deleted = deleteMediaAssetForUser(assetId, userId, { purge });
  if (!deleted) {
    return res.status(404).json({ error: "Video asset not found" });
  }
  return res.json({ deleted: true });
});

router.post("/restore/:assetId", requireAuth, (req: SessionRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ error: "Unauthorized" });

  const assetId = Array.isArray(req.params.assetId)
    ? req.params.assetId[0]
    : req.params.assetId;
  const restored = restoreMediaAsset(assetId, userId);
  if (!restored) {
    return res.status(404).json({ error: "Video asset not found or not in trash" });
  }
  return res.json({ restored: true });
});

export default router;
