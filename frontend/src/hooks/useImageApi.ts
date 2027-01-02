/**
 * useImageApi — thin wrapper around /api/images/* for the Image Studio.
 */
import { useState, useCallback, useMemo } from "react";

/* ------------------------------------------------------------------ */
/* Types                                                                */
/* ------------------------------------------------------------------ */

export interface ImageGenerationParams {
  model: string;
  prompt: string;
  size?: string;
  width?: number;
  height?: number;
  steps?: number;
  guidance_scale?: number;
  seed?: number;
  lora?: string;
  lora_scale?: number;
  negative_prompt?: string;
  conversationId?: string;
}

export type InpaintMode = "auto" | "crop_stitch" | "erase" | "full";

export interface VisionCapabilities {
  hasImageModel: boolean;
  inpaintCropStitch: { available: boolean; maxOutputDim?: number; reason?: string };
  magicEraser: { available: boolean; shadowAware: boolean; reason?: string };
  segment: { available: boolean; model?: string; reason?: string };
  cutout: { available: boolean; model?: string; reason?: string };
}

export interface NormalizedRoi {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ImageCutoutParams {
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
  roi?: NormalizedRoi | null;
}

export interface ImageCutoutResponse {
  asset?: GalleryAsset;
  maskDataUrl?: string;
  bbox: { x: number; y: number; w: number; h: number } | null;
  origWidth: number | null;
  origHeight: number | null;
  timings_ms?: Record<string, number>;
}

export type SegmentMaskScope = "whole" | "medium" | "part" | "auto";

export interface SegmentPointPrompt {
  id?: string;
  x: number;
  y: number;
  label: 0 | 1;
  scope?: SegmentMaskScope;
}

export interface SegmentBoxPrompt {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  exclude?: boolean;
}

export interface SegmentPromptGroup {
  points: Array<{ x: number; y: number; label: 0 | 1 }>;
  box?: NormalizedRoi | null;
  scope?: SegmentMaskScope;
  exclude?: boolean;
}

/**
 * Converts user click pins and dragged boxes into independent SAM 2 object groups.
 * Both Include (+) and Exclude (-) pins decode the object tapped at that location
 * using the pin's own scope, returning separate include and exclude masks so excludes
 * cleanly subtract from any existing selection (BiRefNet, Brush, Lasso, or earlier pins).
 */
export function buildSegmentGroupsFromPrompts(
  pins: SegmentPointPrompt[],
  boxes: SegmentBoxPrompt[] = [],
): SegmentPromptGroup[] {
  const groups: SegmentPromptGroup[] = [];
  for (const p of pins) {
    groups.push({
      points: [{ x: p.x, y: p.y, label: 1 }],
      scope: p.scope ?? "whole",
      exclude: p.label === 0,
    });
  }
  for (const b of boxes) {
    groups.push({
      points: [],
      box: { x: b.x, y: b.y, w: b.w, h: b.h },
      exclude: Boolean(b.exclude),
    });
  }
  return groups;
}

export interface ImageSegmentParams {
  assetId?: string;
  image?: string;
  points?: SegmentPointPrompt[];
  box?: NormalizedRoi | null;
  groups?: SegmentPromptGroup[];
  scope?: SegmentMaskScope;
  multimaskOutput?: boolean;
  returnCutoutRgba?: boolean;
  cropToSubject?: boolean;
  refineForeground?: boolean;
  cropMarginPx?: number;
}

export interface ImageSegmentResponse {
  maskDataUrl: string;
  excludeMaskDataUrl?: string;
  asset?: GalleryAsset;
  bbox: { x: number; y: number; w: number; h: number } | null;
  iouScore: number | null;
  cacheHit: boolean;
  origWidth: number | null;
  origHeight: number | null;
  timings_ms?: Record<string, number>;
}

export interface ImageEditParams {
  model: string;
  images: (string | { assetId?: string; dataUrl?: string })[];
  mask?: string;
  mask_dilate_px?: number;
  mask_feather_px?: number;
  inpaint_mode?: InpaintMode;
  expand_mask_for_shadows?: boolean;
  max_dim?: number;
  crop_padding?: number;
  prompt?: string;
  steps?: number;
  guidance_scale?: number;
  seed?: number;
  lora?: string;
  lora_scale?: number;
  negative_prompt?: string;
  conversationId?: string;
}

export interface StudioUploadItem {
  dataUrl: string;
  name?: string;
  width?: number;
  height?: number;
}

export interface ImageJobSnapshot {
  jobId: string;
  userId: string;
  kind: "generate" | "edit";
  model: string;
  prompt: string;
  width: number | null;
  height: number | null;
  count: number;
  completedCount: number;
  status: "queued" | "running" | "completed" | "cancelled" | "failed";
  activeGatewayRequestId: string | null;
  assets: GalleryAsset[];
  error: string | null;
  createdAt: number;
  updatedAt: number;
  finishedAt: number | null;
}

export interface StartServerJobParams {
  kind: "generate" | "edit";
  model: string;
  prompt: string;
  negative_prompt?: string;
  width?: number;
  height?: number;
  steps?: number;
  guidance_scale?: number;
  seed?: number;
  randomize: boolean;
  count: number;
  lora?: string;
  lora_scale?: number;
  images?: (string | { assetId?: string; dataUrl?: string })[];
  mask?: string;
  mask_dilate_px?: number;
  mask_feather_px?: number;
  inpaint_mode?: InpaintMode;
  expand_mask_for_shadows?: boolean;
  max_dim?: number;
  crop_padding?: number;
}

export interface ImageResultAsset {
  assetId: string;
  url: string;
  width: number | null;
  height: number | null;
}

export interface ImageGenerationResponse {
  created: number;
  model: string;
  width: number;
  height: number;
  timings_ms?: Record<string, number>;
  params: Record<string, unknown>;
  assets: ImageResultAsset[];
  gatewayRequestId?: string;
}

export type GalleryMediaFilter = "all" | "image" | "video";

export interface GalleryAsset {
  assetId: string;
  url: string;
  thumbUrl?: string;
  kind: "upload" | "mask" | "generated" | "edited" | "video";
  mimeType: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  createdAt: number;
  deletedAt?: number | null;
  conversationId: string | null;
  metadata: Record<string, unknown>;
}

export function isVideoAsset(
  asset: Pick<GalleryAsset, "kind" | "mimeType"> | null | undefined,
): boolean {
  if (!asset) return false;
  return asset.kind === "video" || (asset.mimeType || "").startsWith("video/");
}

export interface GalleryResponse {
  assets: GalleryAsset[];
  total: number;
  limit: number;
  offset: number;
}

/* ------------------------------------------------------------------ */
/* Hook                                                                 */
/* ------------------------------------------------------------------ */

const API_BASE = "/api/images";

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, {
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status}: ${body || res.statusText}`);
  }
  return (await res.json()) as T;
}

export function useImageApi() {
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const generate = useCallback(
    async (params: ImageGenerationParams): Promise<ImageGenerationResponse> => {
      setGenerating(true);
      setError(null);
      try {
        return await request<ImageGenerationResponse>(`${API_BASE}/generations`, {
          method: "POST",
          body: JSON.stringify(params),
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        throw err;
      } finally {
        setGenerating(false);
      }
    },
    [],
  );

  const edit = useCallback(
    async (params: ImageEditParams): Promise<ImageGenerationResponse> => {
      setGenerating(true);
      setError(null);
      try {
        return await request<ImageGenerationResponse>(`${API_BASE}/edits`, {
          method: "POST",
          body: JSON.stringify(params),
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        throw err;
      } finally {
        setGenerating(false);
      }
    },
    [],
  );

  const list = useCallback(
    async (opts?: {
      kind?: string;
      media?: GalleryMediaFilter;
      conversationId?: string;
      includeDeleted?: boolean;
      onlyDeleted?: boolean;
      limit?: number;
      offset?: number;
    }): Promise<GalleryResponse> => {
      const parts: string[] = [];
      if (opts?.kind) parts.push(`kind=${encodeURIComponent(opts.kind)}`);
      if (opts?.media && opts.media !== "all") {
        parts.push(`media=${encodeURIComponent(opts.media)}`);
      }
      if (opts?.conversationId) parts.push(`conversationId=${encodeURIComponent(opts.conversationId)}`);
      if (opts?.includeDeleted) parts.push(`includeDeleted=true`);
      if (opts?.onlyDeleted) parts.push(`onlyDeleted=true`);
      parts.push(`limit=${encodeURIComponent(String(opts?.limit ?? 48))}`);
      parts.push(`offset=${encodeURIComponent(String(opts?.offset ?? 0))}`);
      return request<GalleryResponse>(`${API_BASE}?${parts.join("&")}`);
    },
    [],
  );

  const upload = useCallback(
    async (images: StudioUploadItem[]): Promise<GalleryAsset[]> => {
      const res = await request<{ assets: GalleryAsset[] }>(`${API_BASE}/upload`, {
        method: "POST",
        body: JSON.stringify({ images }),
      });
      return res.assets;
    },
    [],
  );

  const remove = useCallback(async (assetId: string, purge = false): Promise<void> => {
    await request(`${API_BASE}/${encodeURIComponent(assetId)}${purge ? "?purge=true" : ""}`, {
      method: "DELETE",
    });
  }, []);

  const removeMany = useCallback(async (assetIds: string[], purge = false): Promise<number> => {
    const res = await request<{ deleted: number }>(`${API_BASE}/bulk-delete`, {
      method: "POST",
      body: JSON.stringify(purge ? { assetIds, purge: true } : { assetIds }),
    });
    return res.deleted;
  }, []);

  const emptyTrash = useCallback(async (): Promise<number> => {
    const res = await request<{ deleted: number }>(`${API_BASE}/trash`, {
      method: "DELETE",
    });
    return res.deleted;
  }, []);

  const restore = useCallback(async (assetId: string): Promise<void> => {
    await request(`${API_BASE}/restore/${encodeURIComponent(assetId)}`, {
      method: "POST",
    });
  }, []);

  const restoreMany = useCallback(async (assetIds: string[]): Promise<void> => {
    await Promise.all(
      assetIds.map((id) =>
        request(`${API_BASE}/restore/${encodeURIComponent(id)}`, {
          method: "POST",
        }).catch(() => undefined),
      ),
    );
  }, []);

  const listJobs = useCallback(async (): Promise<ImageJobSnapshot[]> => {
    const res = await request<{ jobs: ImageJobSnapshot[] }>(`${API_BASE}/jobs`);
    return res.jobs;
  }, []);

  const startJob = useCallback(
    async (params: StartServerJobParams): Promise<ImageJobSnapshot> => {
      setError(null);
      try {
        const res = await request<{ job: ImageJobSnapshot }>(`${API_BASE}/jobs`, {
          method: "POST",
          body: JSON.stringify(params),
        });
        return res.job;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        throw err;
      }
    },
    [],
  );

  const cancelServerJob = useCallback(
    async (jobId: string): Promise<{ job: ImageJobSnapshot; gatewayRequestId: string | null }> => {
      return request<{ job: ImageJobSnapshot; gatewayRequestId: string | null }>(
        `${API_BASE}/jobs/${encodeURIComponent(jobId)}/cancel`,
        { method: "POST" },
      );
    },
    [],
  );

  const getAsset = useCallback(async (assetId: string): Promise<GalleryAsset> => {
    const res = await request<{ asset: GalleryAsset }>(`${API_BASE}/asset/${encodeURIComponent(assetId)}`);
    return res.asset;
  }, []);

  const getCapabilities = useCallback(async (): Promise<VisionCapabilities> => {
    return request<VisionCapabilities>(`${API_BASE}/capabilities`);
  }, []);

  const cutout = useCallback(async (params: ImageCutoutParams): Promise<ImageCutoutResponse> => {
    setError(null);
    try {
      return await request<ImageCutoutResponse>(`${API_BASE}/cutout`, {
        method: "POST",
        body: JSON.stringify(params),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }, []);

  const segment = useCallback(async (params: ImageSegmentParams): Promise<ImageSegmentResponse> => {
    setError(null);
    try {
      return await request<ImageSegmentResponse>(`${API_BASE}/segment`, {
        method: "POST",
        body: JSON.stringify(params),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }, []);

  return useMemo(
    () => ({
      generating,
      error,
      generate,
      edit,
      list,
      upload,
      remove,
      removeMany,
      emptyTrash,
      restore,
      restoreMany,
      listJobs,
      startJob,
      cancelServerJob,
      getAsset,
      getCapabilities,
      cutout,
      segment,
    }),
    [
      generating,
      error,
      generate,
      edit,
      list,
      upload,
      remove,
      removeMany,
      emptyTrash,
      restore,
      restoreMany,
      listJobs,
      startJob,
      cancelServerJob,
      getAsset,
      getCapabilities,
      cutout,
      segment,
    ],
  );
}
