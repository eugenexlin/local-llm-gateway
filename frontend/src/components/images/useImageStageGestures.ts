import { useCallback, useRef } from "react";

/** Discriminator for the pointer-gesture state machine. */
export type GestureMode = "none" | "pending" | "horizontal" | "vertical" | "pan" | "pinch";

export interface GestureState {
  mode: GestureMode;
  startX: number;
  startY: number;
  startTime: number;
  startPanX: number;
  startPanY: number;
  pinchStartDist: number;
  pinchStartZoom: number;
  lastTapAt: number;
  moved: boolean;
}

const initialGestureState = (): GestureState => ({
  mode: "none",
  startX: 0,
  startY: 0,
  startTime: 0,
  startPanX: 0,
  startPanY: 0,
  pinchStartDist: 0,
  pinchStartZoom: 1,
  lastTapAt: 0,
  moved: false,
});

export interface UseImageStageGesturesOptions {
  /** Read the current zoom so a pan gesture can decide whether it is enabled. */
  getZoom: () => number;
  getPan: () => { x: number; y: number };
  getTrackX: () => number;
  getDismissY: () => number;
  hasPrev: boolean;
  hasNext: boolean;
  setZoom: (z: number) => void;
  setPan: (p: { x: number; y: number }) => void;
  setTrackX: (x: number) => void;
  setDismissY: (y: number) => void;
  setAnimating: (v: boolean) => void;
  setChromeVisible: (toggle: (v: boolean) => boolean) => void;
  /** Measure the stage element's width in px. */
  getStageWidth: () => number;
  /** Commit a slide to the next/previous image (delegates to usePhotoCarousel.go). */
  goTo: (direction: -1 | 1, animate?: boolean) => void;
  /** Cancel a pending animation commit (called on gesture start). */
  cancelPendingCommit: () => void;
  /** Called when a vertical swipe exceeds the dismiss threshold. */
  onDismiss: () => void;
  /** Called for a double-tap-to-zoom gesture. */
  onToggleZoom: () => void;
}

export interface UseImageStageGesturesResult {
  /** Raw gesture state ref (mutated by event handlers). */
  touchRef: React.RefObject<GestureState>;
  onTouchStart: (e: React.TouchEvent) => void;
  onTouchMove: (e: React.TouchEvent) => void;
  onTouchEnd: () => void;
}

/**
 * Owns the photo viewer's pointer gestures (swipe, dismiss, pinch, pan,
 * tap-to-toggle, double-tap-to-zoom) and the imperative zoom/pan/drag state
 * machine. Split out of the overlay so the overlay renders its DOM chrome
 * declaratively while gesture logic lives in one predictable hook.
 */
export function useImageStageGestures(
  opts: UseImageStageGesturesOptions,
): UseImageStageGesturesResult {
  const touchRef = useRef<GestureState>(initialGestureState());

  const onTouchStart = useCallback(
    (e: React.TouchEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("button, a, [role='button'], [data-viewer-chrome]")) {
        touchRef.current.mode = "none";
        return;
      }
      opts.cancelPendingCommit();
      opts.setAnimating(false);
      const st = touchRef.current;
      st.moved = false;

      if (e.touches.length === 2) {
        st.mode = "pinch";
        st.pinchStartDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY,
        );
        st.pinchStartZoom = opts.getZoom();
        return;
      }

      if (e.touches.length === 1) {
        st.startX = e.touches[0].clientX;
        st.startY = e.touches[0].clientY;
        st.startTime = Date.now();
        const p = opts.getPan();
        st.startPanX = p.x;
        st.startPanY = p.y;
        st.mode = opts.getZoom() > 1.05 ? "pan" : "pending";
      }
    },
    [opts],
  );

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      const st = touchRef.current;
      if (st.mode === "pinch" && e.touches.length === 2 && st.pinchStartDist > 0) {
        const dist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY,
        );
        const nextZoom = Math.max(1, Math.min(4, st.pinchStartZoom * (dist / st.pinchStartDist)));
        opts.setZoom(nextZoom);
        if (nextZoom <= 1.02) opts.setPan({ x: 0, y: 0 });
        st.moved = true;
        return;
      }

      if (e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - st.startX;
      const dy = e.touches[0].clientY - st.startY;
      if (Math.hypot(dx, dy) > 8) st.moved = true;

      if (st.mode === "pending" && Math.hypot(dx, dy) >= 8) {
        st.mode = Math.abs(dx) >= Math.abs(dy) ? "horizontal" : "vertical";
      }

      if (st.mode === "pan") {
        opts.setPan({ x: st.startPanX + dx, y: st.startPanY + dy });
      } else if (st.mode === "horizontal") {
        const atLeftEdge = dx > 0 && !opts.hasPrev;
        const atRightEdge = dx < 0 && !opts.hasNext;
        opts.setTrackX(atLeftEdge || atRightEdge ? dx * 0.28 : dx);
      } else if (st.mode === "vertical") {
        opts.setDismissY(dy > 0 ? dy : 0);
      }
    },
    [opts],
  );

  const onTouchEnd = useCallback(
    () => {
      const st = touchRef.current;
      if (st.mode === "none") return;
      const elapsed = Math.max(1, Date.now() - st.startTime);
      const trackX = opts.getTrackX();

      if (st.mode === "horizontal") {
        const velocity = Math.abs(trackX) / elapsed;
        const stageW = opts.getStageWidth();
        const threshold = Math.min(85, stageW * 0.22);
        const triggered = Math.abs(trackX) > threshold || (velocity > 0.35 && Math.abs(trackX) > 24);
        if (triggered && trackX < 0 && opts.hasNext) opts.goTo(1);
        else if (triggered && trackX > 0 && opts.hasPrev) opts.goTo(-1);
        else {
          opts.setAnimating(true);
          opts.setTrackX(0);
        }
      } else if (st.mode === "vertical") {
        if (opts.getDismissY() > 95) opts.onDismiss();
        else {
          opts.setAnimating(true);
          opts.setDismissY(0);
        }
      } else if (!st.moved && st.mode !== "pinch") {
        const now = Date.now();
        // Ignore the first tap of a double-tap so the zoom gesture stays intact.
        if (now - st.lastTapAt < 280) {
          opts.onToggleZoom();
          st.lastTapAt = 0;
        } else {
          st.lastTapAt = now;
          opts.setChromeVisible((v) => !v);
        }
      }
      st.mode = "none";
    },
    [opts],
  );

  return { touchRef, onTouchStart, onTouchMove, onTouchEnd };
}
