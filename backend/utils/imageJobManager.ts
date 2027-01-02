import * as crypto from "crypto";
import {
  markRequestFinished,
  mintGatewayRequestId,
  registerRequest,
} from "./requestRegistry";
import { saveMediaAsset } from "./mediaStore";
import { recordMediaTiming } from "./mediaTimingStore";

export type ImageJobKind = "generate" | "edit";
export type InpaintMode = "auto" | "crop_stitch" | "erase" | "full";
export type ImageJobStatus =
  | "queued"
  | "running"
  | "completed"
  | "cancelled"
  | "failed";

export interface ImageJobAsset {
  assetId: string;
  url: string;
  thumbUrl: string;
  kind: "generated" | "edited";
  mimeType: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  createdAt: number;
  deletedAt: number | null;
  conversationId: string | null;
  metadata: Record<string, unknown>;
}

export interface ImageJobSnapshot {
  jobId: string;
  userId: string;
  kind: ImageJobKind;
  model: string;
  prompt: string;
  width: number | null;
  height: number | null;
  count: number;
  completedCount: number;
  status: ImageJobStatus;
  activeGatewayRequestId: string | null;
  assets: ImageJobAsset[];
  error: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

export interface UpstreamJobResponse {
  statusCode: number;
  json: {
    created?: number;
    model?: string;
    width?: number;
    height?: number;
    timings_ms?: Record<string, number>;
    data?: Array<{ b64_json?: string }>;
    error?: unknown;
  };
}

export interface StartImageJobInput {
  userId: string;
  kind: ImageJobKind;
  modelName: string;
  baseUrl: string;
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  steps?: number;
  guidanceScale?: number;
  seed?: number;
  randomize: boolean;
  count: number;
  lora?: string;
  loraScale?: number;
  resolvedImages?: string[];
  resolvedMask?: string;
  maskDilatePx?: number;
  maskFeatherPx?: number;
  inpaintMode?: InpaintMode;
  expandMaskForShadows?: boolean;
  maxDim?: number;
  cropPadding?: number;
  executeUpstream: (
    path: string,
    body: Record<string, unknown>,
    gatewayRequestId: string,
    signal: AbortSignal,
  ) => Promise<UpstreamJobResponse>;
}

interface InternalImageJob extends ImageJobSnapshot {
  abortController: AbortController;
  cancelled: boolean;
}

const FINISHED_JOB_TTL_MS = 10 * 60 * 1000;
const jobsById = new Map<string, InternalImageJob>();

function pruneFinishedJobs(now = Date.now()): void {
  for (const [id, job] of jobsById.entries()) {
    if (job.finishedAt !== null && now - job.finishedAt > FINISHED_JOB_TTL_MS) {
      jobsById.delete(id);
    }
  }
}

function toSnapshot(job: InternalImageJob): ImageJobSnapshot {
  return {
    jobId: job.jobId,
    userId: job.userId,
    kind: job.kind,
    model: job.model,
    prompt: job.prompt,
    width: job.width,
    height: job.height,
    count: job.count,
    completedCount: job.completedCount,
    status: job.status,
    activeGatewayRequestId: job.activeGatewayRequestId,
    assets: [...job.assets],
    error: job.error,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    finishedAt: job.finishedAt,
  };
}

function decodeBase64(b64: string): Buffer | null {
  try {
    return Buffer.from(b64, "base64");
  } catch {
    return null;
  }
}

export function extractUpstreamErrorMessage(json: unknown): string | null {
  if (!json || typeof json !== "object") return null;
  const rec = json as Record<string, unknown>;
  const err = rec.error;
  if (typeof err === "string" && err.trim().length > 0) return err.trim();
  if (err && typeof err === "object") {
    const msg = (err as Record<string, unknown>).message;
    if (typeof msg === "string" && msg.trim().length > 0) return msg.trim();
  }
  if (typeof rec.message === "string" && rec.message.trim().length > 0) {
    return rec.message.trim();
  }
  return null;
}

export function startImageJob(input: StartImageJobInput): ImageJobSnapshot {
  pruneFinishedJobs();

  const count = Math.max(1, Math.min(4, Math.round(input.count || 1)));
  const now = Date.now();
  const job: InternalImageJob = {
    jobId: `imgjob-${crypto.randomUUID()}`,
    userId: input.userId,
    kind: input.kind,
    model: input.modelName,
    prompt: input.prompt,
    width: input.width ?? null,
    height: input.height ?? null,
    count,
    completedCount: 0,
    status: "running",
    activeGatewayRequestId: null,
    assets: [],
    error: null,
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
    abortController: new AbortController(),
    cancelled: false,
  };

  jobsById.set(job.jobId, job);

  // Run sequentially in the background so browser refreshes/disconnects never lose progress.
  void (async () => {
    const upstreamPath = input.kind === "edit" ? "/images/edits" : "/images/generations";
    try {
      for (let i = 0; i < count; i++) {
        if (job.cancelled || job.abortController.signal.aborted) break;

        const useRandomSeed = input.randomize || count > 1 || input.seed === undefined;
        const effectiveSeed = useRandomSeed
          ? Math.floor(Math.random() * 1e9)
          : input.seed!;

        const gatewayRequestId = mintGatewayRequestId();
        job.activeGatewayRequestId = gatewayRequestId;
        job.updatedAt = Date.now();

        registerRequest({
          requestId: gatewayRequestId,
          userId: input.userId,
          source: "web",
          kind: "image",
          model: input.modelName,
          serverName: input.baseUrl,
        });

        const body: Record<string, unknown> = {
          model: input.modelName,
          prompt: input.prompt,
          seed: effectiveSeed,
        };
        if (input.kind === "generate") {
          if (input.width !== undefined) body.width = input.width;
          if (input.height !== undefined) body.height = input.height;
        } else {
          if (input.resolvedImages && input.resolvedImages.length > 0) {
            body.images = input.resolvedImages;
          }
          if (input.resolvedMask !== undefined) body.mask = input.resolvedMask;
          if (!input.resolvedMask) {
            if (input.width !== undefined) body.width = input.width;
            if (input.height !== undefined) body.height = input.height;
          }
          if (input.maskDilatePx !== undefined) body.mask_dilate_px = input.maskDilatePx;
          if (input.maskFeatherPx !== undefined) body.mask_feather_px = input.maskFeatherPx;
          if (input.inpaintMode !== undefined) body.inpaint_mode = input.inpaintMode;
          if (input.expandMaskForShadows !== undefined) body.expand_mask_for_shadows = input.expandMaskForShadows;
          if (input.maxDim !== undefined) body.max_dim = input.maxDim;
          if (input.cropPadding !== undefined) body.crop_padding = input.cropPadding;
        }
        if (input.steps !== undefined) body.steps = input.steps;
        if (input.guidanceScale !== undefined) body.guidance_scale = input.guidanceScale;
        if (input.lora) body.lora = input.lora;
        if (input.lora && input.loraScale !== undefined) body.lora_scale = input.loraScale;
        if (input.negativePrompt) body.negative_prompt = input.negativePrompt;

        try {
          const tStart = Date.now();
          const { statusCode, json } = await input.executeUpstream(
            upstreamPath,
            body,
            gatewayRequestId,
            job.abortController.signal,
          );
          const wallMs = Date.now() - tStart;

          if (job.cancelled || job.abortController.signal.aborted) break;

          if (statusCode < 200 || statusCode >= 400) {
            const upstreamMsg = extractUpstreamErrorMessage(json);
            const message = upstreamMsg
              ? `${upstreamMsg} (HTTP ${statusCode})`
              : `Upstream image ${input.kind} failed (HTTP ${statusCode})`;
            console.error(
              `[ImageJob] ${job.jobId} ${input.kind} model="${input.modelName}" failed:`,
              message,
            );
            throw new Error(message);
          }

          const reportedTotal =
            typeof json.timings_ms?.total === "number" && json.timings_ms.total > 100
              ? json.timings_ms.total
              : wallMs;
          const imgW = json.width ?? input.width ?? 1024;
          const imgH = json.height ?? input.height ?? 1024;
          if ((json.data || []).length > 0) {
            recordMediaTiming({
              kind: "image",
              serverKey: input.baseUrl,
              model: input.modelName,
              width: imgW,
              height: imgH,
              steps: input.steps,
              totalMs: reportedTotal,
            });
          }

          for (const entry of json.data || []) {
            const buf = decodeBase64(entry.b64_json || "");
            if (!buf) continue;
            const saved = saveMediaAsset({
              userId: input.userId,
              conversationId: null,
              kind: input.kind === "edit" ? "edited" : "generated",
              mimeType: "image/png",
              data: buf,
              width: json.width ?? input.width ?? null,
              height: json.height ?? input.height ?? null,
              metadata: {
                prompt: input.prompt,
                ...(input.negativePrompt ? { negative_prompt: input.negativePrompt } : {}),
                model: input.modelName,
                steps: input.steps,
                guidance_scale: input.guidanceScale,
                seed: effectiveSeed,
                ...(input.lora ? { lora: input.lora, lora_scale: input.loraScale } : {}),
                ...(input.kind === "generate" && input.width && input.height
                  ? { size: `${input.width}x${input.height}` }
                  : {}),
                ...(input.kind === "edit"
                  ? {
                      mask_dilate_px: input.maskDilatePx,
                      mask_feather_px: input.maskFeatherPx,
                      ...(input.inpaintMode ? { inpaint_mode: input.inpaintMode } : {}),
                      ...(input.expandMaskForShadows !== undefined
                        ? { expand_mask_for_shadows: input.expandMaskForShadows }
                        : {}),
                      ...(input.maxDim !== undefined ? { max_dim: input.maxDim } : {}),
                      refCount: input.resolvedImages?.length ?? 0,
                    }
                  : {}),
                timings_ms: json.timings_ms,
                created: json.created,
              },
            });

            job.assets.push({
              assetId: saved.id,
              url: saved.url,
              thumbUrl: saved.thumbUrl,
              kind: saved.kind as "generated" | "edited",
              mimeType: saved.mimeType,
              width: saved.width,
              height: saved.height,
              sizeBytes: saved.sizeBytes,
              createdAt: saved.createdAt,
              deletedAt: saved.deletedAt,
              conversationId: saved.conversationId,
              metadata: saved.metadata,
            });
          }

          job.completedCount = i + 1;
          job.updatedAt = Date.now();
        } finally {
          markRequestFinished(gatewayRequestId);
        }
      }

      if (job.cancelled || job.abortController.signal.aborted) {
        job.status = "cancelled";
      } else {
        job.status = "completed";
      }
    } catch (err) {
      if (job.cancelled || job.abortController.signal.aborted) {
        job.status = "cancelled";
      } else {
        job.status = "failed";
        job.error = err instanceof Error ? err.message : String(err);
        if (!job.error.includes("(HTTP ")) {
          console.error(
            `[ImageJob] ${job.jobId} ${input.kind} model="${input.modelName}" error:`,
            job.error,
          );
        }
      }
    } finally {
      job.activeGatewayRequestId = null;
      job.finishedAt = Date.now();
      job.updatedAt = job.finishedAt;
    }
  })();

  return toSnapshot(job);
}

export function listImageJobsForUser(userId: string): ImageJobSnapshot[] {
  pruneFinishedJobs();
  const results: ImageJobSnapshot[] = [];
  for (const job of jobsById.values()) {
    if (job.userId === userId) {
      results.push(toSnapshot(job));
    }
  }
  return results.sort((a, b) => b.createdAt - a.createdAt);
}

export function cancelImageJobForUser(
  jobId: string,
  userId: string,
): { job: ImageJobSnapshot; gatewayRequestId: string | null } | null {
  pruneFinishedJobs();
  const job = jobsById.get(jobId);
  if (!job || job.userId !== userId) return null;

  const activeRequestId = job.activeGatewayRequestId;
  if (job.status === "queued" || job.status === "running") {
    job.cancelled = true;
    job.status = "cancelled";
    job.updatedAt = Date.now();
    job.finishedAt = job.updatedAt;
    job.abortController.abort();
  }

  return { job: toSnapshot(job), gatewayRequestId: activeRequestId };
}

export function clearImageJobs(): void {
  for (const job of jobsById.values()) {
    job.cancelled = true;
    job.abortController.abort();
  }
  jobsById.clear();
}
