import { useCallback, useEffect, useRef, useState } from "react";
import type { GalleryAsset } from "../../hooks/useImageApi";

export interface OverlayLayer {
  id: string;
  kind: "enter" | "ghost";
  asset: GalleryAsset;
  fromX: number;
  toX: number;
  settled: boolean;
  /** True for a drag-release transition that temporarily hides the base track. */
  swipe?: boolean;
  /** Fade opacity out to 0 during the transition (used for deleted ghosts). */
  fade?: boolean;
  /** Slightly shrink while leaving (used for deleted ghosts). */
  scaleOut?: boolean;
  /** Vertical surface offset captured for an outgoing photo/details pair. */
  infoScroll?: number;
  expiresAt: number;
}

export interface PushGhostOptions {
  fromX?: number;
  swipe?: boolean;
  infoScroll?: number;
  fade?: boolean;
  scaleOut?: boolean;
}

export interface UseOverlayCompositorOptions {
  durationMs?: number;
}

export interface UseOverlayCompositorResult {
  layers: OverlayLayer[];
  /** True while any incoming slide or swipe release owns the center stage. */
  hasActiveTransition: boolean;
  pushEnter: (asset: GalleryAsset, fromX: number, swipe?: boolean) => void;
  /** Add an outgoing snapshot, optionally starting at a dragged X offset. */
  pushGhost: (asset: GalleryAsset, toX: number, options?: PushGhostOptions) => void;
  reap: (id: string) => void;
  settle: (id: string) => void;
  clearSwipe: () => void;
  clearAll: () => void;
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
        // Supersede any earlier incoming slide so rapid deletes/navs never stack
        // two entering layers on top of each other.
        ...prev.filter((l) => l.kind !== "enter"),
        {
          id: `enter-${seqRef.current++}`,
          kind: "enter",
          asset,
          fromX,
          toX: 0,
          settled: false,
          swipe,
          expiresAt: Date.now() + duration + 220,
        },
      ]);
    },
    [duration],
  );

  const pushGhost = useCallback(
    (asset: GalleryAsset, toX: number, options?: PushGhostOptions) => {
      const fromX = options?.fromX ?? 0;
      const swipe = options?.swipe ?? false;
      setLayers((prev) => [
        // If this asset was still sliding in from an earlier rapid delete,
        // stop its incoming layer so it transitions cleanly into a leaving ghost.
        ...prev.filter(
          (l) => !(l.kind === "enter" && l.asset.assetId === asset.assetId),
        ),
        {
          id: `ghost-${seqRef.current++}`,
          kind: "ghost",
          asset,
          fromX,
          toX,
          settled: false,
          swipe,
          fade: options?.fade,
          scaleOut: options?.scaleOut,
          infoScroll: options?.infoScroll,
          expiresAt: Date.now() + duration + 220,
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
      const next = prev.filter((layer) => !layer.swipe && layer.kind !== "enter");
      return next.length === prev.length ? prev : next;
    });
  }, []);

  const clearAll = useCallback(() => {
    setLayers((prev) => (prev.length === 0 ? prev : []));
  }, []);

  // Safety sweep -- catches layers whose onTransitionEnd didn't fire.
  useEffect(() => {
    if (layers.length === 0) return;
    const sweep = setInterval(() => {
      setLayers((prev) => {
        const now = Date.now();
        const next = prev.filter((l) => l.expiresAt > now);
        return next.length !== prev.length ? next : prev;
      });
    }, 120);
    return () => clearInterval(sweep);
  }, [layers.length]);

  const hasActiveTransition = layers.some(
    (layer) => layer.kind === "enter" || Boolean(layer.swipe),
  );

  return {
    layers,
    hasActiveTransition,
    pushEnter,
    pushGhost,
    reap,
    settle,
    clearSwipe,
    clearAll,
  };
}
