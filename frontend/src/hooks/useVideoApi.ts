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
  end_image?: { assetId?: string; dataUrl?: string };
  start_strength?: number;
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
