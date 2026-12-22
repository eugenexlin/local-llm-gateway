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
  deltaY: number;
  startInfoScroll: number;
  infoScroll: number;
  infoGesture: boolean;
  openedInfo: boolean;
  pinchStartDist: number;
  pinchStartZoom: number;
  lastTapAt: number;
  tapTarget: "image" | "info" | "other";
  moved: boolean;
}

const initialGestureState = (): GestureState => ({
  mode: "none",
  startX: 0,
  startY: 0,
  startTime: 0,
  startPanX: 0,
  startPanY: 0,
  deltaY: 0,
  startInfoScroll: 0,
  infoScroll: 0,
  infoGesture: false,
  openedInfo: false,
  pinchStartDist: 0,
  pinchStartZoom: 1,
  lastTapAt: 0,
  tapTarget: "other",
  moved: false,
});

export interface UseImageStageGesturesOptions {
  /** Read the current zoom so a pan gesture can decide whether it is enabled. */
  getZoom: () => number;
  getPan: () => { x: number; y: number };
  getTrackX: () => number;
  getDismissY: () => number;
  getInfoOpen: () => boolean;
  getInfoScroll: () => number;
  setInfoScroll: (y: number) => void;
  /** Enable position easing for a release snap, not during finger tracking. */
  onInfoScrollSnap: () => void;
  /** Maximum vertical surface offset for the current picture/panel geometry. */
  getInfoMaxScroll: () => number;
  /** Surface offset that shows the default open panel. */
  getInfoReveal: () => number;
  /** Visible panel height in px at a given surface offset. */
  getInfoPanelVisibility: (scroll: number) => number;
  /** Minimum visible panel height required to remain open. */
  getInfoCloseThreshold: () => number;
  isMobile: boolean;
  infoClosing: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  setZoom: (z: number) => void;
  setPan: (p: { x: number; y: number }) => void;
  setTrackX: (x: number) => void;
  /** Animate a rejected horizontal drag back to the centered position. */
  onSnapBack: () => void;
  setDismissY: (y: number) => void;
  setChromeVisible: (toggle: (v: boolean) => boolean) => void;
  /** Measure the stage element's width in px. */
  getStageWidth: () => number;
  /**
   * Commit navigation to the next/previous image. `dragX` is the live track
   * offset at release so the compositor can continue from the dragged frame.
   */
  goTo: (direction: -1 | 1, dragX?: number) => void;
  /** Called when a downward swipe dismisses the viewer with details closed. */
  onDismiss: () => void;
  /** Called when an upward swipe opens details or a downward swipe closes them. */
  onOpenInfo: () => void;
  onCloseInfo: () => void;
  /** Called for a double-tap-to-zoom gesture on non-mobile viewers. */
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
      if (opts.infoClosing) {
        touchRef.current.mode = "none";
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest("button, a, [role='button'], [data-viewer-chrome]")) {
        touchRef.current.mode = "none";
        return;
      }
      const st = touchRef.current;
      st.moved = false;
      st.tapTarget = target?.closest("[data-viewer-image]")
        ? "image"
        : target?.closest("[data-viewer-info-panel]")
          ? "info"
          : "other";

      if (e.touches.length === 2) {
        st.mode = "pinch";
        st.moved = true;
        if (!opts.isMobile) {
          st.pinchStartDist = Math.hypot(
            e.touches[0].clientX - e.touches[1].clientX,
            e.touches[0].clientY - e.touches[1].clientY,
          );
          st.pinchStartZoom = opts.getZoom();
        }
        return;
      }

      if (e.touches.length === 1) {
        st.startX = e.touches[0].clientX;
        st.startY = e.touches[0].clientY;
        st.startTime = Date.now();
        st.deltaY = 0;
        st.startInfoScroll = opts.getInfoScroll();
        st.infoScroll = st.startInfoScroll;
        st.infoGesture = opts.isMobile && opts.getInfoOpen();
        st.openedInfo = false;
        const p = opts.getPan();
        st.startPanX = p.x;
        st.startPanY = p.y;
        // With details open, vertical swipes belong to the shared surface
        // rather than panning a zoomed image.
        st.mode = !st.infoGesture && opts.getZoom() > 1.05 ? "pan" : "pending";
      }
    },
    [opts],
  );

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (opts.infoClosing) {
        touchRef.current.mode = "none";
        return;
      }
      const st = touchRef.current;
      if (
        !opts.isMobile &&
        st.mode === "pinch" &&
        e.touches.length === 2 &&
        st.pinchStartDist > 0
      ) {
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
      st.deltaY = dy;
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
        if (opts.isMobile && dy < 0 && !st.infoGesture && !st.openedInfo && !opts.getInfoOpen()) {
          // Open immediately so the panel can move with the finger instead of
          // appearing only after the gesture has ended.
          opts.onOpenInfo();
          st.openedInfo = true;
        }

        if (opts.isMobile && (st.infoGesture || st.openedInfo)) {
          const maxScroll = Math.max(0, opts.getInfoMaxScroll());
          const nextScroll = Math.max(
            0,
            Math.min(maxScroll, st.startInfoScroll - dy),
          );
          st.infoScroll = nextScroll;
          opts.setInfoScroll(nextScroll);
          opts.setDismissY(0);
        } else {
          opts.setDismissY(dy > 0 ? dy : 0);
        }
      }
    },
    [opts],
  );

  const onTouchEnd = useCallback(
    () => {
      if (opts.infoClosing) {
        touchRef.current.mode = "none";
        return;
      }
      const st = touchRef.current;
      if (st.mode === "none") return;
      const elapsed = Math.max(1, Date.now() - st.startTime);
      const trackX = opts.getTrackX();

      if (st.mode === "horizontal") {
        const velocity = Math.abs(trackX) / elapsed;
        const stageW = opts.getStageWidth();
        const threshold = Math.min(85, stageW * 0.22);
        const triggered = Math.abs(trackX) > threshold || (velocity > 0.35 && Math.abs(trackX) > 24);
        // Commit synchronously; the compositor handles any slide animation.
        if (triggered && trackX < 0 && opts.hasNext) opts.goTo(1, trackX);
        else if (triggered && trackX > 0 && opts.hasPrev) opts.goTo(-1, trackX);
        else opts.onSnapBack();
      } else if (st.mode === "vertical") {
        const deltaY = st.deltaY;
        // Match the horizontal gesture's flick rule: a short, quick downward
        // gesture can close, while a slower drag still uses the 33% threshold.
        const fastDown =
          opts.isMobile && deltaY > 24 && deltaY / elapsed > 0.35;

        if (opts.isMobile && st.infoGesture) {
          opts.setDismissY(0);
          if (deltaY > 0) {
            // Use the unclamped release position: landscape pictures can leave
            // part of the panel visible at the zero-scroll clamp, and the
            // gesture must still be able to request a close.
            const visiblePanel = opts.getInfoPanelVisibility(
              st.startInfoScroll - deltaY,
            );
            const closeThreshold = opts.getInfoCloseThreshold();
            if (fastDown || visiblePanel < closeThreshold) {
              opts.onCloseInfo();
            } else if (st.startInfoScroll > opts.getInfoReveal() + 1) {
              // This gesture started in the metadata scrolling range. A
              // downward drag should reveal more photo without snapping back
              // to the fully scrolled-up position unless it requests a close.
              opts.setInfoScroll(st.infoScroll);
            } else {
              // At the default reveal position, a failed close returns to the
              // original 66% open position.
              opts.onInfoScrollSnap();
              opts.setInfoScroll(st.startInfoScroll);
            }
          } else {
            // Upward movement reveals more metadata; do not snap it back to
            // the default reveal position.
            opts.setInfoScroll(st.infoScroll);
          }
        } else if (opts.isMobile && st.openedInfo) {
          opts.setDismissY(0);
          if (deltaY < 0) {
            const reveal = opts.getInfoReveal();
            const nextScroll = Math.max(
              0,
              Math.min(
                opts.getInfoMaxScroll(),
                Math.max(st.infoScroll, reveal),
              ),
            );
            opts.onInfoScrollSnap();
            opts.setInfoScroll(nextScroll);
          } else {
            opts.onCloseInfo();
          }
        } else if (opts.isMobile && deltaY < 0) {
          opts.setDismissY(0);
          opts.onOpenInfo();
        } else if (fastDown || deltaY > 95 || opts.getDismissY() > 95) {
          opts.onDismiss();
        } else {
          opts.setDismissY(0);
        }
      } else if (!st.moved && st.mode !== "pinch") {
        const now = Date.now();
        if (opts.isMobile) {
          st.lastTapAt = 0;
          if (st.infoGesture && st.tapTarget === "image") {
            opts.onCloseInfo();
          } else if (st.tapTarget !== "info") {
            opts.setChromeVisible((v) => !v);
          }
        } else if (now - st.lastTapAt < 280) {
          // Ignore the first tap of a double-tap so the zoom gesture stays intact.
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
