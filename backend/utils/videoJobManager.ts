import * as crypto from "crypto";
import {
  markRequestFinished,
  mintGatewayRequestId,
  registerRequest,
} from "./requestRegistry";
import { saveMediaAsset } from "./mediaStore";
import { recordMediaTiming } from "./mediaTimingStore";
import { extractUpstreamErrorMessage } from "./imageJobManager";

export type VideoJobMode = "t2v" | "i2v" | "transition";
export type VideoJobStatus =
  | "queued"
  | "running"
  | "completed"
  | "cancelled"
  | "failed";

export interface VideoJobAsset {
  assetId: string;
  url: string;
  thumbUrl: string;
  kind: "video";
  mimeType: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  createdAt: number;
  deletedAt: number | null;
  conversationId: string | null;
  metadata: Record<string, unknown>;
}

export interface VideoJobSnapshot {
  jobId: string;
  userId: string;
  mode: VideoJobMode;
  model: string;
  prompt: string;
  width: number;
  height: number;
  numFrames: number;
  fps: number;
  enableAudio: boolean;
  twoStage: boolean;
  status: VideoJobStatus;
  activeGatewayRequestId: string | null;
  asset: VideoJobAsset | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

export interface UpstreamVideoJobResponse {
  statusCode: number;
  json: {
    created?: number;
    model?: string;
    mime_type?: string;
    width?: number;
    height?: number;
    num_frames?: number;
    fps?: number;
    has_audio?: boolean;
    timings_ms?: Record<string, number>;
    data?: Array<{ b64_json?: string }>;
    error?: unknown;
  };
}

export interface StartVideoJobInput {
  userId: string;
  mode: VideoJobMode;
  modelName: string;
  baseUrl: string;
  prompt: string;
  negativePrompt?: string;
  width: number;
  height: number;
  numFrames: number;
  fps: number;
  steps?: number;
  guidanceScale?: number;
  audioGuidanceScale?: number;
  seed?: number;
  randomize: boolean;
  enableAudio: boolean;
  twoStage?: boolean;
  startImageB64?: string;
  midImageB64?: string;
  endImageB64?: string;
  startAssetId?: string;
  midAssetId?: string;
  endAssetId?: string;
  startStrength?: number;
  midFrame?: number;
  midStrength?: number;
  endStrength?: number;
  executeUpstream: (
    path: string,
    body: Record<string, unknown>,
    gatewayRequestId: string,
    signal: AbortSignal,
  ) => Promise<UpstreamVideoJobResponse>;
}

interface InternalVideoJob extends VideoJobSnapshot {
  abortController: AbortController;
  cancelled: boolean;
}

const FINISHED_JOB_TTL_MS = 15 * 60 * 1000;
const videoJobsById = new Map<string, InternalVideoJob>();

function pruneFinishedVideoJobs(now = Date.now()): void {
  for (const [id, job] of videoJobsById.entries()) {
    if (job.finishedAt !== null && now - job.finishedAt > FINISHED_JOB_TTL_MS) {
      videoJobsById.delete(id);
    }
  }
}

function toSnapshot(job: InternalVideoJob): VideoJobSnapshot {
  return {
    jobId: job.jobId,
    userId: job.userId,
    mode: job.mode,
    model: job.model,
    prompt: job.prompt,
    width: job.width,
    height: job.height,
    numFrames: job.numFrames,
    fps: job.fps,
    enableAudio: job.enableAudio,
    twoStage: job.twoStage,
    status: job.status,
    activeGatewayRequestId: job.activeGatewayRequestId,
    asset: job.asset,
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

export function startVideoJob(input: StartVideoJobInput): VideoJobSnapshot {
  pruneFinishedVideoJobs();

  const now = Date.now();
  const job: InternalVideoJob = {
    jobId: `vidjob-${crypto.randomUUID()}`,
    userId: input.userId,
    mode: input.mode,
    model: input.modelName,
    prompt: input.prompt,
    width: input.width,
    height: input.height,
    numFrames: input.numFrames,
    fps: input.fps,
    enableAudio: input.enableAudio,
    twoStage: Boolean(input.twoStage),
    status: "running",
    activeGatewayRequestId: null,
    asset: null,
    error: null,
    createdAt: now,
    updatedAt: now,
    finishedAt: null,
    abortController: new AbortController(),
    cancelled: false,
  };

  videoJobsById.set(job.jobId, job);

  void (async () => {
    const gatewayRequestId = mintGatewayRequestId();
    job.activeGatewayRequestId = gatewayRequestId;
    job.updatedAt = Date.now();

    registerRequest({
      requestId: gatewayRequestId,
      userId: input.userId,
      source: "web",
      kind: "video",
      model: input.modelName,
      serverName: input.baseUrl,
    });

    try {
      const effectiveSeed =
        input.randomize || input.seed === undefined
          ? Math.floor(Math.random() * 1e9)
          : input.seed;

      const body: Record<string, unknown> = {
        model: input.modelName,
        prompt: input.prompt,
        width: input.width,
        height: input.height,
        num_frames: input.numFrames,
        fps: input.fps,
        seed: effectiveSeed,
        audio: input.enableAudio,
        two_stage: Boolean(input.twoStage),
        response_format: "b64_json",
      };
      if (input.negativePrompt) body.negative_prompt = input.negativePrompt;
      if (input.steps !== undefined && input.steps > 0) body.steps = input.steps;
      if (input.guidanceScale !== undefined && input.guidanceScale > 0) {
        body.guidance_scale = input.guidanceScale;
      }
      if (input.audioGuidanceScale !== undefined && input.audioGuidanceScale > 0) {
        body.audio_guidance_scale = input.audioGuidanceScale;
      }
      if (input.startImageB64) {
        body.start_image = input.startImageB64;
        if (input.startStrength !== undefined) body.start_strength = input.startStrength;
      }
      if (input.midImageB64) {
        body.mid_image = input.midImageB64;
        if (input.midFrame !== undefined) body.mid_frame = input.midFrame;
        if (input.midStrength !== undefined) body.mid_strength = input.midStrength;
      }
      if (input.endImageB64) {
        body.end_image = input.endImageB64;
        if (input.endStrength !== undefined) body.end_strength = input.endStrength;
      }

      const tStart = Date.now();
      const { statusCode, json } = await input.executeUpstream(
        "/videos/generations",
        body,
        gatewayRequestId,
        job.abortController.signal,
      );
      const wallMs = Date.now() - tStart;

      if (job.cancelled || job.abortController.signal.aborted) {
        job.status = "cancelled";
        return;
      }

      if (statusCode < 200 || statusCode >= 400) {
        const upstreamMsg = extractUpstreamErrorMessage(json);
        throw new Error(
          upstreamMsg
            ? `${upstreamMsg} (HTTP ${statusCode})`
            : `Upstream video generation failed (HTTP ${statusCode})`,
        );
      }

      const first = (json.data || [])[0];
      const buf = first?.b64_json ? decodeBase64(first.b64_json) : null;
      if (!buf || buf.length === 0) {
        throw new Error("Upstream video generation returned empty media data");
      }

      const mimeType =
        typeof json.mime_type === "string" && json.mime_type.startsWith("video/")
          ? json.mime_type
          : "video/mp4";

      const finalW = json.width ?? input.width;
      const finalH = json.height ?? input.height;
      const finalFrames = json.num_frames ?? input.numFrames;
      const finalAudio = json.has_audio ?? input.enableAudio;
      const reportedTotal =
        typeof json.timings_ms?.total === "number" && json.timings_ms.total > 100
          ? json.timings_ms.total
          : wallMs;
      recordMediaTiming({
        kind: "video",
        serverKey: input.baseUrl,
        model: input.modelName,
        width: finalW,
        height: finalH,
        numFrames: finalFrames,
        steps: input.steps,
        twoStage: Boolean(input.twoStage),
        hasAudio: Boolean(finalAudio),
        totalMs: reportedTotal,
        ditMs: typeof json.timings_ms?.dit_denoise === "number" ? json.timings_ms.dit_denoise : undefined,
        vaeMs: typeof json.timings_ms?.video_decode === "number" ? json.timings_ms.video_decode : undefined,
      });

      const saved = saveMediaAsset({
        userId: input.userId,
        conversationId: null,
        kind: "video",
        mimeType,
        data: buf,
        width: finalW,
        height: finalH,
        metadata: {
          mode: input.mode,
          prompt: input.prompt,
          ...(input.negativePrompt ? { negative_prompt: input.negativePrompt } : {}),
          model: json.model || input.modelName,
          num_frames: finalFrames,
          fps: json.fps ?? input.fps,
          duration_sec: Number(
            ((finalFrames || 1) / ((json.fps ?? input.fps) || 24)).toFixed(2),
          ),
          has_audio: finalAudio,
          two_stage: Boolean(input.twoStage),
          steps: input.steps,
          guidance_scale: input.guidanceScale,
          seed: effectiveSeed,
          ...(input.startAssetId ? { startAssetId: input.startAssetId } : {}),
          ...(input.midAssetId ? { midAssetId: input.midAssetId } : {}),
          ...(input.endAssetId ? { endAssetId: input.endAssetId } : {}),
          ...(input.startStrength !== undefined ? { startStrength: input.startStrength } : {}),
          ...(input.midFrame !== undefined ? { midFrame: input.midFrame } : {}),
          ...(input.midStrength !== undefined ? { midStrength: input.midStrength } : {}),
          ...(input.endStrength !== undefined ? { endStrength: input.endStrength } : {}),
          timings_ms: json.timings_ms,
          created: json.created,
        },
      });

      job.asset = {
        assetId: saved.id,
        url: saved.url,
        thumbUrl: saved.thumbUrl,
        kind: "video",
        mimeType: saved.mimeType,
        width: saved.width,
        height: saved.height,
        sizeBytes: saved.sizeBytes,
        createdAt: saved.createdAt,
        deletedAt: saved.deletedAt,
        conversationId: saved.conversationId,
        metadata: saved.metadata,
      };
      job.status = "completed";
    } catch (err) {
      if (job.cancelled || job.abortController.signal.aborted) {
        job.status = "cancelled";
      } else {
        job.status = "failed";
        job.error = err instanceof Error ? err.message : String(err);
        console.error(
          `[VideoJob] ${job.jobId} (${input.mode}) model="${input.modelName}" failed:`,
          job.error,
        );
      }
    } finally {
      markRequestFinished(gatewayRequestId);
      job.activeGatewayRequestId = null;
      job.finishedAt = Date.now();
      job.updatedAt = job.finishedAt;
    }
  })();

  return toSnapshot(job);
}

export function listVideoJobsForUser(userId: string): VideoJobSnapshot[] {
  pruneFinishedVideoJobs();
  const results: VideoJobSnapshot[] = [];
  for (const job of videoJobsById.values()) {
    if (job.userId === userId) {
      results.push(toSnapshot(job));
    }
  }
  return results.sort((a, b) => b.createdAt - a.createdAt);
}

export function cancelVideoJobForUser(
  jobId: string,
  userId: string,
): { job: VideoJobSnapshot; gatewayRequestId: string | null } | null {
  pruneFinishedVideoJobs();
  const job = videoJobsById.get(jobId);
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

export function clearVideoJobs(): void {
  for (const job of videoJobsById.values()) {
    job.cancelled = true;
    job.abortController.abort();
  }
  videoJobsById.clear();
}
