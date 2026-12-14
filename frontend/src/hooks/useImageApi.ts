/**
 * useImageApi — thin wrapper around /api/images/* for the Image Studio.
 */
import { useState, useCallback } from "react";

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

export interface ImageEditParams {
  model: string;
  images: (string | { assetId?: string; dataUrl?: string })[];
  mask?: string;
  mask_dilate_px?: number;
  mask_feather_px?: number;
  prompt: string;
  steps?: number;
  guidance_scale?: number;
  seed?: number;
  lora?: string;
  lora_scale?: number;
  conversationId?: string;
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

export interface GalleryAsset {
  assetId: string;
  url: string;
  kind: "upload" | "mask" | "generated" | "edited";
  mimeType: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  createdAt: number;
  conversationId: string | null;
  metadata: Record<string, unknown>;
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
      conversationId?: string;
      limit?: number;
      offset?: number;
    }): Promise<GalleryResponse> => {
      const parts: string[] = [];
      if (opts?.kind) parts.push(`kind=${encodeURIComponent(opts.kind)}`);
      if (opts?.conversationId) parts.push(`conversationId=${encodeURIComponent(opts.conversationId)}`);
      parts.push(`limit=${encodeURIComponent(String(opts?.limit ?? 30))}`);
      parts.push(`offset=${encodeURIComponent(String(opts?.offset ?? 0))}`);
      return request<GalleryResponse>(`${API_BASE}?${parts.join("&")}`);
    },
    [],
  );

  const remove = useCallback(async (assetId: string): Promise<void> => {
    await request(`${API_BASE}/${encodeURIComponent(assetId)}`, {
      method: "DELETE",
    });
  }, []);

  return { generating, error, generate, edit, list, remove };
}
