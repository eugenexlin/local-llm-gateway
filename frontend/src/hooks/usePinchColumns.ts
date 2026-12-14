import { useEffect, useLayoutEffect, useRef, useState } from "react";

const STORAGE_KEY = "imageStudio.mobileCols";
const MIN_COLS = 2;
const MAX_COLS = 5;
const DEFAULT_COLS = 3;
const ZOOM_IN_THRESHOLD = 1.28;
const ZOOM_OUT_THRESHOLD = 0.78;

function loadStoredCols(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? parseInt(raw, 10) : NaN;
    if (parsed >= MIN_COLS && parsed <= MAX_COLS) return parsed;
  } catch {
    // ignore storage errors
  }
  return DEFAULT_COLS;
}

function touchDistance(t1: Touch, t2: Touch): number {
  return Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
}

interface UsePinchColumnsOptions {
  enabled: boolean;
  gridContainerRef: React.RefObject<HTMLElement | null>;
  scrollContainerRef: React.RefObject<HTMLElement | null>;
}

/**
 * Mobile two-finger pinch-to-zoom column density controller (2..5 columns)
 * with hysteresis stepping, subtle visual scale damping, and scroll anchor lock.
 */
export function usePinchColumns({
  enabled,
  gridContainerRef,
  scrollContainerRef,
}: UsePinchColumnsOptions) {
  const [cols, setCols] = useState<number>(loadStoredCols);
  const [pinchScale, setPinchScale] = useState(1);
  const [showIndicator, setShowIndicator] = useState(false);

  const colsRef = useRef(cols);
  colsRef.current = cols;

  const anchorRef = useRef<{ assetId: string; offsetTop: number } | null>(null);
  const indicatorTimerRef = useRef<number | null>(null);
  const pinchRef = useRef<{ active: boolean; anchorDist: number }>({
    active: false,
    anchorDist: 0,
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, String(cols));
    } catch {
      // ignore storage errors
    }
  }, [cols]);

  // Restore scroll anchor immediately after a column reflow so the user keeps their place.
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const scrollEl = scrollContainerRef.current;
    if (!anchor || !scrollEl) return;
    anchorRef.current = null;

    const target = scrollEl.querySelector<HTMLElement>(
      `[data-asset-id="${CSS.escape(anchor.assetId)}"]`,
    );
    if (!target) return;
    const scrollRect = scrollEl.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const currentOffset = targetRect.top - scrollRect.top;
    const delta = currentOffset - anchor.offsetTop;
    if (Math.abs(delta) > 1) {
      scrollEl.scrollTop += delta;
    }
  }, [cols, scrollContainerRef]);

  useEffect(() => {
    if (!enabled) {
      setPinchScale(1);
      return;
    }
    const grid = gridContainerRef.current;
    if (!grid) return;

    const captureTopVisibleAnchor = () => {
      const scrollEl = scrollContainerRef.current;
      if (!scrollEl) return;
      const scrollRect = scrollEl.getBoundingClientRect();
      const tiles = grid.querySelectorAll<HTMLElement>("[data-asset-id]");
      for (const tile of tiles) {
        const rect = tile.getBoundingClientRect();
        if (rect.bottom > scrollRect.top + 48) {
          const assetId = tile.dataset.assetId;
          if (assetId) {
            anchorRef.current = { assetId, offsetTop: rect.top - scrollRect.top };
          }
          break;
        }
      }
    };

    const flashIndicator = () => {
      setShowIndicator(true);
      if (indicatorTimerRef.current) window.clearTimeout(indicatorTimerRef.current);
      indicatorTimerRef.current = window.setTimeout(() => {
        setShowIndicator(false);
      }, 900);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const dist = touchDistance(e.touches[0], e.touches[1]);
        if (dist > 10) {
          pinchRef.current = { active: true, anchorDist: dist };
          setPinchScale(1);
        }
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!pinchRef.current.active || e.touches.length !== 2) return;
      e.preventDefault();
      const dist = touchDistance(e.touches[0], e.touches[1]);
      if (pinchRef.current.anchorDist <= 0) return;

      const ratio = dist / pinchRef.current.anchorDist;
      const damped = Math.max(0.94, Math.min(1.06, 1 + (ratio - 1) * 0.16));
      setPinchScale(damped);

      if (ratio >= ZOOM_IN_THRESHOLD && colsRef.current > MIN_COLS) {
        captureTopVisibleAnchor();
        pinchRef.current.anchorDist = dist;
        setPinchScale(1);
        setCols((c) => Math.max(MIN_COLS, c - 1));
        flashIndicator();
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          navigator.vibrate(10);
        }
      } else if (ratio <= ZOOM_OUT_THRESHOLD && colsRef.current < MAX_COLS) {
        captureTopVisibleAnchor();
        pinchRef.current.anchorDist = dist;
        setPinchScale(1);
        setCols((c) => Math.min(MAX_COLS, c + 1));
        flashIndicator();
        if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
          navigator.vibrate(10);
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2 && pinchRef.current.active) {
        pinchRef.current.active = false;
        setPinchScale(1);
      }
    };

    grid.addEventListener("touchstart", onTouchStart, { passive: true });
    grid.addEventListener("touchmove", onTouchMove, { passive: false });
    grid.addEventListener("touchend", onTouchEnd);
    grid.addEventListener("touchcancel", onTouchEnd);

    return () => {
      grid.removeEventListener("touchstart", onTouchStart);
      grid.removeEventListener("touchmove", onTouchMove);
      grid.removeEventListener("touchend", onTouchEnd);
      grid.removeEventListener("touchcancel", onTouchEnd);
      if (indicatorTimerRef.current) window.clearTimeout(indicatorTimerRef.current);
    };
  }, [enabled, gridContainerRef, scrollContainerRef]);

  return { cols, pinchScale, showIndicator };
}
