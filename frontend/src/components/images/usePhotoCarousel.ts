import { useCallback, useEffect, useRef, useState } from "react";

/** Horizontal gap (px) rendered between neighbour slides in the track. */
export const SLIDE_GAP_PX = 24;
/** Duration (ms) of the slide transition. */
export const SLIDE_ANIM_MS = 220;

export interface UsePhotoCarouselOptions {
  /** Total number of assets the viewer is traversing. */
  count: number;
  /** Index driven by the router / parent. The single source of truth. */
  activeIndex: number;
  /** Commit an index change to the parent. `animate` mirrors the gesture origin. */
  onChangeIndex: (index: number, animate?: boolean) => void;
}

export interface UsePhotoCarouselResult {
  /** Index currently shown in the centre pane. Mirrors `activeIndex`, but can
   * lead it by one commit while a slide animation resolves. */
  displayIndex: number;
  prevAssetExists: boolean;
  nextAssetExists: boolean;
  /** Current horizontal offset of the track (px). Drives the CSS transform. */
  trackX: number;
  /** True while a slide transition is running (enables the CSS transition). */
  animating: boolean;
  setTrackX: (x: number) => void;
  setAnimating: (v: boolean) => void;
  /** Reset every transient transform; called whenever `displayIndex` changes. */
  resetTransforms: () => void;
  /** Slide by `direction` (-1 | 1). `animate = false` performs an instant swap. */
  go: (direction: -1 | 1, animate?: boolean) => void;
  goPrev: () => void;
  goNext: () => void;
  /** Abort any pending commit (used when a gesture interrupts an animation). */
  cancelPendingCommit: () => void;
}

/**
 * Owns the carousel's index mirror + slide-animation state machine.
 *
 * Extracted from PhotoViewerOverlay so the swipe/commit animation logic can be
 * reasoned about (and, later, fixed for the commit-frame flash) independently of
 * the Dialog chrome, keyboard bindings, and pointer-gesture state machine.
 */
export function usePhotoCarousel({
  count,
  activeIndex,
  onChangeIndex,
}: UsePhotoCarouselOptions): UsePhotoCarouselResult {
  // Internal display mirror decouples this component from the async router
  // commit: during a swipe we commit locally first, then surface the URL change.
  const [displayIndex, setDisplayIndex] = useState(activeIndex);
  const [trackX, setTrackX] = useState(0);
  const [animating, setAnimating] = useState(false);

  const commitTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (commitTimerRef.current !== null) window.clearTimeout(commitTimerRef.current);
  }, []);

  const cancelPendingCommit = useCallback(() => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
  }, []);

  const resetTransforms = useCallback(() => {
    setTrackX(0);
    setAnimating(false);
  }, []);

  // Re-sync when an external commit (e.g. router navigation, gallery click)
  // changes the source index while this component is mounted.
  useEffect(() => {
    setDisplayIndex(activeIndex);
  }, [activeIndex]);

  const go = useCallback(
    (direction: -1 | 1, animate: boolean = true) => {
      const targetIndex = displayIndex + direction;
      if (targetIndex < 0 || targetIndex >= count) return;
      cancelPendingCommit();

      if (!animate) {
        setAnimating(false);
        setTrackX(0);
        setDisplayIndex(targetIndex);
        onChangeIndex(targetIndex, false);
        return;
      }

      const stageW =
        typeof window !== "undefined" ? window.innerWidth : 0;
      const targetX =
        direction === 1 ? -(stageW + SLIDE_GAP_PX) : stageW + SLIDE_GAP_PX;
      setAnimating(true);
      setTrackX(targetX);

      commitTimerRef.current = window.setTimeout(() => {
        commitTimerRef.current = null;
        setAnimating(false);
        setTrackX(0);
        setDisplayIndex(targetIndex);
        onChangeIndex(targetIndex, true);
      }, SLIDE_ANIM_MS);
    },
    [count, displayIndex, cancelPendingCommit, onChangeIndex],
  );

  const goPrev = useCallback(() => {
    if (displayIndex > 0) go(-1, false);
  }, [displayIndex, go]);

  const goNext = useCallback(() => {
    if (displayIndex < count - 1) go(1, false);
  }, [count, displayIndex, go]);

  return {
    displayIndex,
    prevAssetExists: displayIndex > 0,
    nextAssetExists: displayIndex < count - 1,
    trackX,
    animating,
    setTrackX,
    setAnimating,
    resetTransforms,
    go,
    goPrev,
    goNext,
    cancelPendingCommit,
  };
}
