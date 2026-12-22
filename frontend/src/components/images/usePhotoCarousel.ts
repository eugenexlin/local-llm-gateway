import { useCallback, useEffect, useRef, useState } from "react";

/** Horizontal gap (px) rendered between neighbour slides in the track. */
export const SLIDE_GAP_PX = 24;

/**
 * Determines which neighbour the carousel should slide toward after removing
 * the item at `currentIndex`. Returns -1 (prev), 1 (next), or null (none left).
 */
export function resolveAdjacentDirection(
  currentIndex: number,
  count: number,
  lastDirection: -1 | 1,
): -1 | 1 | null {
  if (count <= 1) return null;
  const preferred: -1 | 1 = lastDirection === -1 ? -1 : 1;
  const opposite: -1 | 1 = preferred === -1 ? 1 : -1;
  if (currentIndex + preferred >= 0 && currentIndex + preferred < count) return preferred;
  if (currentIndex + opposite >= 0 && currentIndex + opposite < count) return opposite;
  return null;
}

export interface UsePhotoCarouselOptions {
  /** Total number of assets the viewer is traversing. */
  count: number;
  /** Index driven by the router / parent. The single source of truth. */
  activeIndex: number;
  /**
   * Commit an index change to the parent. `animate` mirrors the gesture origin
   * and is retained for API parity, but is unused here: all animation now lives
   * in the decoupled overlay compositor.
   */
  onChangeIndex: (index: number, animate?: boolean) => void;
}

export interface UsePhotoCarouselResult {
  /** Index currently shown in the centre pane. Mirrors `activeIndex`. */
  displayIndex: number;
  prevAssetExists: boolean;
  nextAssetExists: boolean;
  /** Live horizontal drag offset (px) for the active track during a touch. */
  trackX: number;
  setTrackX: (x: number) => void;
  /**
   * True while the active track is animating its snap-back after a gesture
   * that did NOT commit navigation. Purely a visual flag — never gates state.
   */
  animating: boolean;
  setAnimating: (v: boolean) => void;
  /** Reset the transient drag transform. Called when the index changes. */
  resetTransforms: () => void;
  /** Navigate by `direction` (-1 | 1). Updates source of truth synchronously. */
  go: (direction: -1 | 1, animate?: boolean) => void;
  goPrev: () => void;
  goNext: () => void;
  /** Ease a rejected horizontal drag back to the centered position. */
  snapBack: () => void;
  /** Mutable ref tracking the last navigation direction (-1 = prev, 1 = next). */
  lastDirection: { current: -1 | 1 };
}

/**
 * Owns the carousel's index mirror and the transient drag offset used while a
 * touch is mid-drag.
 *
 * Fork A: there are no commit timers or display-index mirrors. Navigation
 * commits to the source of truth synchronously via `onChangeIndex`; any visual
 * slide is handled by the decoupled overlay compositor. This makes rapid
 * navigation flicks and deletes race-free.
 */
export function usePhotoCarousel({
  count,
  activeIndex,
  onChangeIndex,
}: UsePhotoCarouselOptions): UsePhotoCarouselResult {
  const [trackX, setTrackX] = useState(0);
  const [animating, setAnimating] = useState(false);
  const lastDirectionRef = useRef<-1 | 1>(1);

  useEffect(() => {
    if (!animating) return;
    const timer = window.setTimeout(() => setAnimating(false), 220);
    return () => window.clearTimeout(timer);
  }, [animating]);

  // The displayed index always mirrors the source of truth — no lagging mirror.
  useEffect(() => {
    setAnimating(false);
    setTrackX(0);
  }, [activeIndex]);

  const resetTransforms = useCallback(() => {
    setAnimating(false);
    setTrackX(0);
  }, []);

  /** No-op kept for backward-compat with the gesture hook. */
  const cancelPendingCommit = useCallback(() => {}, []);

  const go = useCallback(
    (direction: -1 | 1, _animate: boolean = true) => {
      const targetIndex = activeIndex + direction;
      if (targetIndex < 0 || targetIndex >= count) return;
      lastDirectionRef.current = direction;
      setAnimating(false);
      setTrackX(0);
      onChangeIndex(targetIndex, true);
    },
    [count, activeIndex, onChangeIndex],
  );

  const goPrev = useCallback(() => {
    if (activeIndex > 0) go(-1, false);
  }, [activeIndex, go]);

  const goNext = useCallback(() => {
    if (activeIndex < count - 1) go(1, false);
  }, [count, activeIndex, go]);

  const snapBack = useCallback(() => {
    setAnimating(true);
    setTrackX(0);
  }, []);

  return {
    displayIndex: activeIndex,
    prevAssetExists: activeIndex > 0,
    nextAssetExists: activeIndex < count - 1,
    trackX,
    setTrackX,
    animating,
    setAnimating,
    resetTransforms,
    go,
    goPrev,
    goNext,
    snapBack,
    cancelPendingCommit,
    lastDirection: lastDirectionRef,
  };
}
