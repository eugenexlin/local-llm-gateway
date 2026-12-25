import { useCallback, useEffect, useRef, useState } from "react";

export const COMPARE_ZOOM_MIN = 1;
export const COMPARE_ZOOM_MAX = 8;
const HANDLE_HIT_PX = 26;
const DRAG_THRESHOLD_PX = 5;

function clampPan(
  panX: number,
  panY: number,
  zoom: number,
  stageW: number,
  stageH: number,
  vpW: number,
  vpH: number,
) {
  if (zoom <= 1.001) return { x: 0, y: 0 };
  const maxX = Math.max(0, (stageW * zoom - vpW) / 2 + 48);
  const maxY = Math.max(0, (stageH * zoom - vpH) / 2 + 48);
  return {
    x: Math.max(-maxX, Math.min(maxX, panX)),
    y: Math.max(-maxY, Math.min(maxY, panY)),
  };
}

interface UseCompareViewportOptions {
  beforeUrl: string;
  afterUrl: string;
  viewportRef: React.RefObject<HTMLDivElement | null>;
  stageRef: React.RefObject<HTMLDivElement | null>;
}

/**
 * Manages focal-point zoom, pan, pinch, and image-anchored split-line gestures
 * for BeforeAfterCompare.
 */
export function useCompareViewport({
  beforeUrl,
  afterUrl,
  viewportRef,
  stageRef,
}: UseCompareViewportOptions) {
  const natDimsRef = useRef({ w: 0, h: 0 });
  const [fitDims, setFitDims] = useState({ w: 0, h: 0 });
  const [splitPct, setSplitPct] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [spacePanning, setSpacePanning] = useState(false);
  const [hoverMode, setHoverMode] = useState<"split" | "pan">("split");
  const [isPanning, setIsPanning] = useState(false);

  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const gestureRef = useRef({
    mode: "none" as "none" | "split" | "pan" | "pending-pan" | "pinch",
    pointerId: null as number | null,
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
    startDist: 0,
    startZoom: 1,
    startMidX: 0,
    startMidY: 0,
  });

  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setSplitPct(50);
  }, [beforeUrl, afterUrl]);

  const recomputeFitDims = useCallback(() => {
    const vp = viewportRef.current;
    const { w: natW, h: natH } = natDimsRef.current;
    if (!vp || natW <= 0 || natH <= 0) return;
    const maxW = Math.max(160, vp.clientWidth - 24);
    const maxH = Math.max(160, vp.clientHeight - 24);
    const scale = Math.min(maxW / natW, maxH / natH, 1);
    setFitDims({
      w: Math.max(120, Math.round(natW * scale)),
      h: Math.max(120, Math.round(natH * scale)),
    });
  }, [viewportRef]);

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const ro = new ResizeObserver(recomputeFitDims);
    ro.observe(vp);
    return () => ro.disconnect();
  }, [viewportRef, recomputeFitDims]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.code === "Space" && !e.repeat) {
        e.preventDefault();
        setSpacePanning(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpacePanning(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  const setNaturalDims = useCallback(
    (w: number, h: number) => {
      if (w > 0 && h > 0) {
        natDimsRef.current = { w, h };
        recomputeFitDims();
      }
    },
    [recomputeFitDims],
  );

  const updateSplitFromClientX = useCallback(
    (clientX: number) => {
      const st = stageRef.current;
      if (!st) return;
      const rect = st.getBoundingClientRect();
      if (rect.width <= 0) return;
      setSplitPct(Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100)));
    },
    [stageRef],
  );

  const isNearSplitLine = useCallback(
    (clientX: number): boolean => {
      const st = stageRef.current;
      if (!st) return false;
      const rect = st.getBoundingClientRect();
      if (rect.width <= 0) return false;
      const splitScreenX = rect.left + (splitPct / 100) * rect.width;
      return Math.abs(clientX - splitScreenX) <= HANDLE_HIT_PX;
    },
    [splitPct, stageRef],
  );

  const zoomAtPoint = useCallback(
    (nextZoomRaw: number, focalClientX?: number, focalClientY?: number) => {
      const vp = viewportRef.current;
      if (!vp) return;
      const rect = vp.getBoundingClientRect();
      const nextZoom = Math.max(COMPARE_ZOOM_MIN, Math.min(COMPARE_ZOOM_MAX, nextZoomRaw));
      if (nextZoom <= 1.001) {
        setZoom(1);
        setPan({ x: 0, y: 0 });
        return;
      }
      const dx = focalClientX !== undefined ? focalClientX - rect.left - rect.width / 2 : 0;
      const dy = focalClientY !== undefined ? focalClientY - rect.top - rect.height / 2 : 0;
      const ratio = nextZoom / zoom;
      const rawPanX = dx - (dx - pan.x) * ratio;
      const rawPanY = dy - (dy - pan.y) * ratio;
      setZoom(nextZoom);
      setPan(clampPan(rawPanX, rawPanY, nextZoom, fitDims.w, fitDims.h, rect.width, rect.height));
    },
    [fitDims.h, fitDims.w, pan.x, pan.y, viewportRef, zoom],
  );

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement | null)?.closest("[data-compare-hud]")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      gestureRef.current = {
        mode: "pinch",
        pointerId: null,
        startX: 0,
        startY: 0,
        startPanX: pan.x,
        startPanY: pan.y,
        startDist: Math.max(10, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)),
        startZoom: zoom,
        startMidX: (pts[0].x + pts[1].x) / 2,
        startMidY: (pts[0].y + pts[1].y) / 2,
      };
      setIsPanning(false);
      return;
    }
    if (pointersRef.current.size > 2) return;

    if (spacePanning || e.button === 1 || e.button === 2) {
      gestureRef.current = {
        ...gestureRef.current,
        mode: "pan",
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startPanX: pan.x,
        startPanY: pan.y,
      };
      setIsPanning(true);
      return;
    }

    if (zoom <= 1.001 || isNearSplitLine(e.clientX)) {
      gestureRef.current = {
        ...gestureRef.current,
        mode: "split",
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
      };
      updateSplitFromClientX(e.clientX);
      return;
    }

    gestureRef.current = {
      ...gestureRef.current,
      mode: "pending-pan",
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startPanX: pan.x,
      startPanY: pan.y,
    };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    const g = gestureRef.current;
    if (g.mode === "none") {
      if (e.pointerType === "mouse") {
        const nextHover = spacePanning || (zoom > 1.001 && !isNearSplitLine(e.clientX)) ? "pan" : "split";
        if (nextHover !== hoverMode) setHoverMode(nextHover);
      }
      return;
    }

    if (g.mode === "pinch" && pointersRef.current.size === 2) {
      const vp = viewportRef.current;
      if (!vp) return;
      const rect = vp.getBoundingClientRect();
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.max(10, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const nextZoom = Math.max(COMPARE_ZOOM_MIN, Math.min(COMPARE_ZOOM_MAX, g.startZoom * (dist / g.startDist)));
      const ratio = nextZoom / g.startZoom;
      const dx = g.startMidX - rect.left - rect.width / 2;
      const dy = g.startMidY - rect.top - rect.height / 2;
      const rawPanX = dx - (dx - g.startPanX) * ratio + (midX - g.startMidX);
      const rawPanY = dy - (dy - g.startPanY) * ratio + (midY - g.startMidY);
      setZoom(nextZoom);
      setPan(clampPan(rawPanX, rawPanY, nextZoom, fitDims.w, fitDims.h, rect.width, rect.height));
      return;
    }

    if (g.pointerId !== e.pointerId) return;
    if (g.mode === "split") {
      updateSplitFromClientX(e.clientX);
      return;
    }
    if (g.mode === "pending-pan") {
      if (Math.hypot(e.clientX - g.startX, e.clientY - g.startY) >= DRAG_THRESHOLD_PX) {
        g.mode = "pan";
        setIsPanning(true);
      } else {
        return;
      }
    }
    if (g.mode === "pan") {
      const vp = viewportRef.current;
      setPan(
        clampPan(
          g.startPanX + (e.clientX - g.startX),
          g.startPanY + (e.clientY - g.startY),
          zoom,
          fitDims.w,
          fitDims.h,
          vp?.clientWidth ?? 0,
          vp?.clientHeight ?? 0,
        ),
      );
    }
  };

  const endPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (g.mode === "pending-pan" && g.pointerId === e.pointerId) {
      updateSplitFromClientX(e.clientX);
    }
    pointersRef.current.delete(e.pointerId);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (pointersRef.current.size < 2 && g.mode === "pinch") g.mode = "none";
    if (g.pointerId === e.pointerId) {
      g.mode = "none";
      g.pointerId = null;
      setIsPanning(false);
    }
  };

  const cursorStyle = isPanning
    ? "grabbing"
    : spacePanning || hoverMode === "pan"
      ? "grab"
      : "ew-resize";

  return {
    fitDims,
    splitPct,
    setSplitPct,
    zoom,
    pan,
    cursorStyle,
    setNaturalDims,
    zoomAtPoint,
    onPointerDown,
    onPointerMove,
    endPointer,
  };
}
