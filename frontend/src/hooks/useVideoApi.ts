export type VideoJobMode = "t2v" | "i2v" | "transition";
export type VideoJobStatus =
  | "queued"
  | "running"
  | "completed"
  | "cancelled"
  | "failed";

export interface VideoAssetMetadata {
  mode?: VideoJobMode;
  prompt?: string;
  negative_prompt?: string;
  model?: string;
  num_frames?: number;
  fps?: number;
  duration_sec?: number;
  has_audio?: boolean;
  two_stage?: boolean;
  steps?: number;
  guidance_scale?: number;
  seed?: number;
  startAssetId?: string;
  endAssetId?: string;
  startStrength?: number;
  endStrength?: number;
  timings_ms?: Record<string, number>;
  created?: number;
  [key: string]: unknown;
}

export interface VideoAsset {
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
  metadata: VideoAssetMetadata;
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
  status: VideoJobStatus;
  activeGatewayRequestId: string | null;
  asset: VideoAsset | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

export interface KeyframeSelection {
  assetId?: string;
  dataUrl?: string;
  previewUrl: string;
  label: string;
  width?: number | null;
  height?: number | null;
  fromVideo?: boolean;
}

export interface StartVideoJobPayload {
  model: string;
  prompt: string;
  negative_prompt?: string;
  width: number;
  height: number;
  num_frames: number;
  fps: number;
  steps?: number;
  guidance_scale?: number;
  seed?: number;
  randomize: boolean;
  audio: boolean;
  two_stage?: boolean;
  start_image?: { assetId?: string; dataUrl?: string };
  mid_image?: { assetId?: string; dataUrl?: string };
  end_image?: { assetId?: string; dataUrl?: string };
  start_strength?: number;
  mid_frame?: number;
  mid_strength?: number;
  end_strength?: number;
}

export interface GalleryImageItem {
  assetId: string;
  url: string;
  thumbUrl: string;
  width: number | null;
  height: number | null;
  createdAt: number;
  metadata?: {
    prompt?: string;
    model?: string;
    [key: string]: unknown;
  };
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err =
      (data as { error?: string; message?: string }).error ||
      (data as { message?: string }).message ||
      `Request failed (HTTP ${res.status})`;
    throw new Error(err);
  }
  return data as T;
}

export async function fetchVideos(options?: {
  onlyDeleted?: boolean;
  limit?: number;
  offset?: number;
}): Promise<{ assets: VideoAsset[]; total: number }> {
  const params = new URLSearchParams();
  if (options?.onlyDeleted) params.set("onlyDeleted", "true");
  params.set("limit", String(options?.limit ?? 48));
  params.set("offset", String(options?.offset ?? 0));

  const res = await fetch(`/api/videos?${params.toString()}`, {
    credentials: "include",
    cache: "no-store",
  });
  return parseJsonOrThrow<{ assets: VideoAsset[]; total: number }>(res);
}

export async function fetchVideoJobs(): Promise<VideoJobSnapshot[]> {
  const res = await fetch("/api/videos/jobs", {
    credentials: "include",
    cache: "no-store",
  });
  const data = await parseJsonOrThrow<{ jobs: VideoJobSnapshot[] }>(res);
  return data.jobs || [];
}

export async function startVideoJobRequest(
  payload: StartVideoJobPayload,
): Promise<VideoJobSnapshot> {
  const res = await fetch("/api/videos/jobs", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonOrThrow<{ job: VideoJobSnapshot }>(res);
  return data.job;
}

export async function cancelVideoJobRequest(
  jobId: string,
): Promise<{ job: VideoJobSnapshot; gatewayRequestId: string | null }> {
  const res = await fetch(`/api/videos/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST",
    credentials: "include",
  });
  return parseJsonOrThrow<{ job: VideoJobSnapshot; gatewayRequestId: string | null }>(res);
}

export async function deleteVideoAsset(
  assetId: string,
  purge = false,
): Promise<void> {
  const qs = purge ? "?purge=true" : "";
  const res = await fetch(`/api/videos/${encodeURIComponent(assetId)}${qs}`, {
    method: "DELETE",
    credentials: "include",
  });
  await parseJsonOrThrow<{ deleted: boolean }>(res);
}

export async function restoreVideoAsset(assetId: string): Promise<void> {
  const res = await fetch(`/api/videos/restore/${encodeURIComponent(assetId)}`, {
    method: "POST",
    credentials: "include",
  });
  await parseJsonOrThrow<{ restored: boolean }>(res);
}

export async function emptyVideoTrash(): Promise<number> {
  const res = await fetch("/api/videos/trash", {
    method: "DELETE",
    credentials: "include",
  });
  const data = await parseJsonOrThrow<{ deleted: number }>(res);
  return data.deleted ?? 0;
}

export async function fetchGalleryImages(limit = 60): Promise<GalleryImageItem[]> {
  const res = await fetch(`/api/images?limit=${limit}&offset=0`, {
    credentials: "include",
    cache: "no-store",
  });
  const data = await parseJsonOrThrow<{ assets: GalleryImageItem[] }>(res);
  return data.assets || [];
}

export async function enhanceVideoPromptRequest(payload: {
  prompt: string;
  mode: VideoJobMode;
  audio: boolean;
  chatModel?: string;
}): Promise<{ enhancedPrompt: string; modelUsed: string }> {
  const res = await fetch("/api/videos/enhance-prompt", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<{ enhancedPrompt: string; modelUsed: string }>(res);
}

export type StitchTransitionMode = "cut" | "crossfade";

export async function stitchVideosRequest(
  assetIds: string[],
  options?: {
    transition?: StitchTransitionMode;
    excludeAudio?: boolean;
    trimDuplicateFrames?: boolean;
  },
): Promise<VideoAsset> {
  const res = await fetch("/api/videos/stitch", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      assetIds,
      transition: options?.transition ?? "cut",
      excludeAudio: Boolean(options?.excludeAudio),
      trimDuplicateFrames: options?.trimDuplicateFrames !== false,
    }),
  });
  const data = await parseJsonOrThrow<{ asset: VideoAsset }>(res);
  return data.asset;
}

export async function trimVideoRequest(
  assetId: string,
  options: { startSec?: number; endSec: number; excludeAudio?: boolean },
): Promise<VideoAsset> {
  const res = await fetch(`/api/videos/${encodeURIComponent(assetId)}/trim`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options),
  });
  const data = await parseJsonOrThrow<{ asset: VideoAsset }>(res);
  return data.asset;
}

export function captureVideoLastFrame(
  videoUrl: string,
): Promise<{ dataUrl: string; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.crossOrigin = "use-credentials";

    let settled = false;
    const cleanup = () => {
      video.removeAttribute("src");
      video.load();
    };
    const fail = (msg: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(msg));
    };

    const timer = window.setTimeout(() => fail("Timed out reading video frame."), 12000);

    video.onloadedmetadata = () => {
      const targetTime =
        Number.isFinite(video.duration) && video.duration > 0.08
          ? Math.max(0, video.duration - 0.04)
          : 0;
      try {
        video.currentTime = targetTime;
      } catch {
        video.currentTime = 0;
      }
    };

    video.onseeked = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      const w = video.videoWidth || 768;
      const h = video.videoHeight || 512;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        cleanup();
        reject(new Error("Canvas 2D context unavailable."));
        return;
      }
      ctx.drawImage(video, 0, 0, w, h);
      const dataUrl = canvas.toDataURL("image/png");
      cleanup();
      resolve({ dataUrl, width: w, height: h });
    };

    video.onerror = () => {
      window.clearTimeout(timer);
      fail("Failed to load video for frame capture.");
    };

    video.src = videoUrl;
  });
}
