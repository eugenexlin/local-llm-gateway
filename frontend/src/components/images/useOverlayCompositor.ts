import { useCallback, useEffect, useRef, useState } from "react";
import type { GalleryAsset } from "../../hooks/useImageApi";

export interface OverlayLayer {
  id: string;
  asset: GalleryAsset;
  fromX: number;
  toX: number;
  settled: boolean;
  /** True for a drag-release transition that temporarily hides the base track. */
  swipe?: boolean;
  /** Vertical surface offset captured for an outgoing photo/details pair. */
  infoScroll?: number;
  expiresAt: number;
}

export interface UseOverlayCompositorOptions {
  durationMs?: number;
}

export interface UseOverlayCompositorResult {
  layers: OverlayLayer[];
  pushEnter: (asset: GalleryAsset, fromX: number, swipe?: boolean) => void;
  /** Add an outgoing snapshot, optionally starting at a dragged X offset. */
  pushGhost: (
    asset: GalleryAsset,
    toX: number,
    fromX?: number,
    swipe?: boolean,
    infoScroll?: number,
  ) => void;
  reap: (id: string) => void;
  settle: (id: string) => void;
  clearSwipe: () => void;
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
    (asset: GalleryAsset, fromX: number, swipe = false) => {
      setLayers((prev) => [
        ...prev,
        {
          id: `enter-${seqRef.current++}`,
          asset,
          fromX,
          toX: 0,
          settled: false,
          swipe,
          expiresAt: Date.now() + duration + 250,
        },
      ]);
    },
    [duration],
  );

  const pushGhost = useCallback(
    (asset: GalleryAsset, toX: number, fromX = 0, swipe = false, infoScroll?: number) => {
      setLayers((prev) => [
        ...prev,
        {
          id: `ghost-${seqRef.current++}`,
          asset,
          fromX,
          toX,
          settled: false,
          swipe,
          infoScroll,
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

  const clearSwipe = useCallback(() => {
    setLayers((prev) => {
      const next = prev.filter((layer) => !layer.swipe);
      return next.length === prev.length ? prev : next;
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

  return { layers, pushEnter, pushGhost, reap, settle, clearSwipe };
}
