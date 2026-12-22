import { useCallback, useEffect, useRef } from "react";
import {
  applyPanResistance,
  getPanBounds,
  resolvePanRelease,
  resolveZoomTransform,
  type ImageDimensions,
  type Point,
} from "./imageTransformUtils";

import { initialGestureState, type GestureState } from "./imageGestureState";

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
  /** Mobile layout owns bottom-sheet gestures; touch zoom/pan is layout-independent. */
  isMobile: boolean;
  infoClosing: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  setZoom: (z: number) => void;
  setPan: (p: Point) => void;
  /** Animate a mobile pan release to a bounded target with an optional duration. */
  onPanRelease: (pan: Point, duration: number) => void;
  setTrackX: (x: number) => void;
  /** Animate a rejected horizontal drag back to the centered position. */
  onSnapBack: () => void;
  setDismissY: (y: number) => void;
  setChromeVisible: (toggle: (v: boolean) => boolean) => void;
  /** Measure the stage element's dimensions in px. */
  getStageWidth: () => number;
  getStageHeight: () => number;
  /** Untransformed fitted image size; null until dimensions are measurable. */
  getImageSize: () => ImageDimensions | null;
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
  /** Toggle double-tap or double-click zoom. */
  onToggleZoom: () => void;
}

export interface UseImageStageGesturesResult {
  /** Raw gesture state ref (mutated by event handlers). */
  touchRef: React.RefObject<GestureState>;
  onTouchStart: (e: React.TouchEvent) => void;
  onTouchMove: (e: React.TouchEvent) => void;
  onTouchEnd: (e: React.TouchEvent) => void;
  onTouchCancel: () => void;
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
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const tapTimerRef = useRef<number | null>(null);

  const clearTapTimer = useCallback(() => {
    if (tapTimerRef.current !== null) {
      window.clearTimeout(tapTimerRef.current);
      tapTimerRef.current = null;
    }
  }, []);

  useEffect(
    () => () => {
      if (tapTimerRef.current !== null) window.clearTimeout(tapTimerRef.current);
    },
    [],
  );

  const getCurrentPanBounds = useCallback(() => {
    const imageSize = opts.getImageSize();
    if (!imageSize) return null;
    return getPanBounds(
      imageSize,
      opts.getZoom(),
      opts.getStageWidth(),
      opts.getStageHeight(),
    );
  }, [opts]);

  const beginSingleTouch = useCallback(
    (touch: React.Touch) => {
      const st = touchRef.current;
      st.startX = touch.clientX;
      st.startY = touch.clientY;
      st.startTime = Date.now();
      st.lastPanSampleX = touch.clientX;
      st.lastPanSampleY = touch.clientY;
      st.lastPanSampleTime = st.startTime;
      st.panVelocityX = 0;
      st.panVelocityY = 0;
      st.deltaY = 0;
      st.startInfoScroll = opts.getInfoScroll();
      st.infoScroll = st.startInfoScroll;
      st.infoGesture = opts.isMobile && opts.getInfoOpen();
      st.openedInfo = false;
      const p =
        st.mode === "pinch"
          ? { x: st.currentPanX, y: st.currentPanY }
          : opts.getPan();
      st.startPanX = p.x;
      st.startPanY = p.y;
      st.currentPanX = p.x;
      st.currentPanY = p.y;
      // With details open, vertical swipes belong to the shared surface
      // rather than panning a zoomed image.
      st.mode = !st.infoGesture && opts.getZoom() > 1.05 ? "pan" : "pending";
    },
    [opts],
  );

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
      if (e.touches.length !== 1 || !target?.closest("[data-viewer-image]")) {
        clearTapTimer();
      }
      st.moved = false;
      st.tapTarget = target?.closest("[data-viewer-image]")
        ? "image"
        : target?.closest("[data-viewer-info-panel]")
          ? "info"
          : "other";

      if (e.touches.length > 2) {
        st.mode = "none";
        return;
      }

      if (e.touches.length === 2) {
        // Details owns the gesture surface while it is open on mobile.
        if (opts.isMobile && opts.getInfoOpen()) {
          st.mode = "none";
          return;
        }
        const first = e.touches[0];
        const second = e.touches[1];
        const pan =
          st.mode === "pan" || st.mode === "pinch"
            ? { x: st.currentPanX, y: st.currentPanY }
            : opts.getPan();
        st.currentPanX = pan.x;
        st.currentPanY = pan.y;
        st.mode = "pinch";
        st.moved = true;
        st.pinchStartDist = Math.max(
          1,
          Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY),
        );
        st.pinchStartZoom = opts.getZoom();
        st.pinchStartMidX = (first.clientX + second.clientX) / 2;
        st.pinchStartMidY = (first.clientY + second.clientY) / 2;
        st.pinchStartPanX = pan.x;
        st.pinchStartPanY = pan.y;
        return;
      }

      if (e.touches.length === 1) {
        beginSingleTouch(e.touches[0]);
      }
    },
    [opts, beginSingleTouch, clearTapTimer],
  );

  const onTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (opts.infoClosing) {
        touchRef.current.mode = "none";
        return;
      }
      const st = touchRef.current;
      if (
        st.mode === "pinch" &&
        e.touches.length === 2 &&
        st.pinchStartDist > 0
      ) {
        if (opts.isMobile && opts.getInfoOpen()) {
          st.mode = "none";
          return;
        }
        const first = e.touches[0];
        const second = e.touches[1];
        const dist = Math.max(
          1,
          Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY),
        );
        const midX = (first.clientX + second.clientX) / 2;
        const midY = (first.clientY + second.clientY) / 2;
        const stageWidth = opts.getStageWidth();
        const stageHeight = opts.getStageHeight();
        const transform = resolveZoomTransform({
          startZoom: st.pinchStartZoom,
          zoom: st.pinchStartZoom * (dist / st.pinchStartDist),
          startPan: { x: st.pinchStartPanX, y: st.pinchStartPanY },
          startPoint: { x: st.pinchStartMidX, y: st.pinchStartMidY },
          point: { x: midX, y: midY },
          center: { x: stageWidth / 2, y: stageHeight / 2 },
          image: opts.getImageSize(),
          viewportWidth: stageWidth,
          viewportHeight: stageHeight,
        });
        st.currentPanX = transform.pan.x;
        st.currentPanY = transform.pan.y;
        opts.setZoom(transform.zoom);
        opts.setPan(transform.pan);
        st.moved = true;
        return;
      }

      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      const dx = touch.clientX - st.startX;
      const dy = touch.clientY - st.startY;
      st.deltaY = dy;
      if (Math.hypot(dx, dy) > 8) {
        st.moved = true;
        clearTapTimer();
      }

      if (st.mode === "pending" && Math.hypot(dx, dy) >= 8) {
        st.mode = Math.abs(dx) >= Math.abs(dy) ? "horizontal" : "vertical";
      }

      if (st.mode === "pan") {
        if (opts.isMobile && opts.getInfoOpen()) {
          st.mode = "none";
          return;
        }
        const rawPan = { x: st.startPanX + dx, y: st.startPanY + dy };
        const nextPan = applyPanResistance(rawPan, getCurrentPanBounds());
        opts.setPan(nextPan);
        st.currentPanX = nextPan.x;
        st.currentPanY = nextPan.y;
        const now = Date.now();
        const sampleElapsed = Math.max(1, now - st.lastPanSampleTime);
        const instantaneousX = (touch.clientX - st.lastPanSampleX) / sampleElapsed;
        const instantaneousY = (touch.clientY - st.lastPanSampleY) / sampleElapsed;
        const blend = 0.35;
        st.panVelocityX = st.panVelocityX * (1 - blend) + instantaneousX * blend;
        st.panVelocityY = st.panVelocityY * (1 - blend) + instantaneousY * blend;
        st.lastPanSampleX = touch.clientX;
        st.lastPanSampleY = touch.clientY;
        st.lastPanSampleTime = now;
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
    [opts, getCurrentPanBounds, clearTapTimer],
  );

  const onTouchEnd = useCallback(
    (e: React.TouchEvent) => {
      if (opts.infoClosing) {
        touchRef.current.mode = "none";
        return;
      }
      const st = touchRef.current;
      if (st.mode === "none") return;
      if (st.mode === "pinch") {
        if (e.touches.length === 1) {
          // Keep the remaining finger in control without triggering a tap or
          // accidentally starting a carousel swipe from the old pinch origin.
          st.moved = true;
          beginSingleTouch(e.touches[0]);
          return;
        }
        st.mode = "none";
        return;
      }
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
      } else if (
        st.mode === "pan" &&
        st.moved &&
        !(opts.isMobile && opts.getInfoOpen())
      ) {
        const now = Date.now();
        const velocity =
          now - st.lastPanSampleTime > 100
            ? { x: 0, y: 0 }
            : { x: st.panVelocityX, y: st.panVelocityY };
        const release = resolvePanRelease(
          { x: st.currentPanX, y: st.currentPanY },
          velocity,
          getCurrentPanBounds(),
        );
        opts.onPanRelease(release.pan, release.duration);
      } else if (!st.moved) {
        const now = Date.now();
        if (opts.isMobile) {
          if (st.tapTarget === "image" && !opts.getInfoOpen()) {
            if (now - st.lastTapAt < 280) {
              clearTapTimer();
              st.lastTapAt = 0;
              opts.onToggleZoom();
            } else {
              st.lastTapAt = now;
              clearTapTimer();
              tapTimerRef.current = window.setTimeout(() => {
                tapTimerRef.current = null;
                const currentOpts = optsRef.current;
                if (currentOpts.isMobile && currentOpts.getInfoOpen()) {
                  currentOpts.onCloseInfo();
                } else {
                  currentOpts.setChromeVisible((v) => !v);
                }
              }, 280);
            }
          } else {
            clearTapTimer();
            st.lastTapAt = 0;
            if (st.infoGesture && st.tapTarget === "image") {
              opts.onCloseInfo();
            } else if (st.tapTarget !== "info") {
              opts.setChromeVisible((v) => !v);
            }
          }
        } else if (now - st.lastTapAt < 280) {
          clearTapTimer();
          opts.onToggleZoom();
          st.lastTapAt = 0;
        } else {
          clearTapTimer();
          st.lastTapAt = now;
          opts.setChromeVisible((v) => !v);
        }
      }
      st.mode = "none";
    },
    [opts, beginSingleTouch, getCurrentPanBounds, clearTapTimer],
  );

  const onTouchCancel = useCallback(() => {
    clearTapTimer();
    const st = touchRef.current;
    if (st.mode === "pan" && st.moved) {
      const release = resolvePanRelease(
        { x: st.currentPanX, y: st.currentPanY },
        { x: 0, y: 0 },
        getCurrentPanBounds(),
      );
      st.currentPanX = release.pan.x;
      st.currentPanY = release.pan.y;
      opts.setPan(release.pan);
    }
    st.mode = "none";
    st.moved = true;
  }, [opts, getCurrentPanBounds, clearTapTimer]);

  return { touchRef, onTouchStart, onTouchMove, onTouchEnd, onTouchCancel };
}
