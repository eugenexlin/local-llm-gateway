import { useCallback, useEffect, useRef, useState } from "react";
import type { GalleryAsset } from "../../hooks/useImageApi";

export interface OverlayLayer {
  id: string;
  asset: GalleryAsset;
  fromX: number;
  toX: number;
  settled: boolean;
  expiresAt: number;
}

export interface UseOverlayCompositorOptions {
  durationMs?: number;
}

export interface UseOverlayCompositorResult {
  layers: OverlayLayer[];
  pushEnter: (asset: GalleryAsset, fromX: number) => void;
  pushGhost: (asset: GalleryAsset, toX: number) => void;
  reap: (id: string) => void;
  settle: (id: string) => void;
}

/**
 * A decoupled compositor for smooth transition animations in PhotoViewerOverlay.
 *
 * Layers are pushed as one-shot snapshots. They render with their own CSS
 * transition, self-reap on `transitionend` / timeout, and do not block or
 * coordinate with the source-of-truth mutations or carousel commit.
 */
export function useOverlayCompositor(
  opts?: UseOverlayCompositorOptions,
): UseOverlayCompositorResult {
  const duration = opts?.durationMs ?? 250;
  const [layers, setLayers] = useState<OverlayLayer[]>([]);
  const seqRef = useRef(0);

  const pushEnter = useCallback(
    (asset: GalleryAsset, fromX: number) => {
      setLayers((prev) => [
        ...prev,
        {
          id: `enter-${seqRef.current++}`,
          asset,
          fromX,
          toX: 0,
          settled: false,
          expiresAt: Date.now() + duration + 250,
        },
      ]);
    },
    [duration],
  );

  const pushGhost = useCallback(
    (asset: GalleryAsset, toX: number) => {
      setLayers((prev) => [
        ...prev,
        {
          id: `ghost-${seqRef.current++}`,
          asset,
          fromX: 0,
          toX,
          settled: false,
          expiresAt: Date.now() + duration + 250,
        },
      ]);
    },
    [duration],
  );

  const reap = useCallback((id: string) => {
    setLayers((prev) => prev.filter((l) => l.id !== id));
  }, []);

  const settle = useCallback((id: string) => {
    setLayers((prev) => {
      const next = [...prev];
      const idx = next.findIndex((l) => l.id === id);
      if (idx >= 0) next[idx] = { ...next[idx], settled: true };
      return next;
    });
  }, []);

  // Safety sweep -- catches layers whose onTransitionEnd didn't fire.
  useEffect(() => {
    const sweep = setInterval(() => {
      setLayers((prev) => {
        const now = Date.now();
        const next = prev.filter((l) => l.expiresAt > now);
        return next.length !== prev.length ? next : prev;
      });
    }, 150);
    return () => clearInterval(sweep);
  }, []);

  return { layers, pushEnter, pushGhost, reap, settle };
}
