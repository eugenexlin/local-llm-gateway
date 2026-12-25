import React, { useCallback, useEffect, useRef, useState } from "react";
import { Box, Typography } from "@mui/material";
import type { MaskToolMode } from "../../hooks/useMaskCanvas";

export const EDITOR_ZOOM_MIN = 0.5;
export const EDITOR_ZOOM_MAX = 6;

interface CanvasHandle {
  ready: boolean;
  loadError: string | null;
  sourceImgRef: React.RefObject<HTMLImageElement | null>;
  pushUndoSnapshot: () => void;
  undo: (discardRedo?: boolean) => void;
  redo: () => void;
  paintSegment: (from: { x: number; y: number }, to: { x: number; y: number }) => void;
}

export interface PhotoEditorCanvasStageProps {
  sourceUrl: string;
  assetWidth: number;
  assetHeight: number;
  brushMode: MaskToolMode;
  brushRadius: number;
  zoom: number;
  pan: { x: number; y: number };
  disabled: boolean;
  displayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  canvas: CanvasHandle;
  fitDims: { w: number; h: number };
  onComputeFitDims: (natW: number, natH: number) => void;
  onZoomChange: React.Dispatch<React.SetStateAction<number>>;
  onPanChange: React.Dispatch<React.SetStateAction<{ x: number; y: number }>>;
  onBrushRadiusChange: React.Dispatch<React.SetStateAction<number>>;
  onStrokePainted: () => void;
}

export const PhotoEditorCanvasStage: React.FC<PhotoEditorCanvasStageProps> = ({
  sourceUrl,
  assetWidth,
  assetHeight,
  brushMode,
  brushRadius,
  zoom,
  pan,
  disabled,
  displayCanvasRef,
  canvas,
  fitDims,
  onComputeFitDims,
  onZoomChange,
  onPanChange,
  onBrushRadiusChange,
  onStrokePainted,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const cursorRef = useRef<HTMLDivElement | null>(null);
  const [spacePanning, setSpacePanning] = useState(false);

  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const strokeRef = useRef({
    active: false,
    pointerId: null as number | null,
    lastPt: null as { x: number; y: number } | null,
    startedAt: 0,
  });
  const panDragRef = useRef({
    active: false,
    pointerId: null as number | null,
    startX: 0,
    startY: 0,
    startPanX: 0,
    startPanY: 0,
  });
  const pinchRef = useRef({
    active: false,
    startDist: 0,
    startZoom: 1,
    startMidX: 0,
    startMidY: 0,
    startPanX: 0,
    startPanY: 0,
  });

  const measureAndFit = useCallback(
    (natW: number, natH: number) => {
      const vp = viewportRef.current;
      const maxW = Math.max(240, (vp?.clientWidth ?? 640) - 24);
      const maxH = Math.max(240, (vp?.clientHeight ?? 480) - 24);
      const scale = Math.min(maxW / natW, maxH / natH, 1);
      onComputeFitDims(Math.max(120, Math.round(natW * scale)), Math.max(120, Math.round(natH * scale)));
    },
    [onComputeFitDims],
  );

  useEffect(() => {
    if (!canvas.ready) return;
    const vp = viewportRef.current;
    const img = canvas.sourceImgRef.current;
    if (!vp || !img) return;
    const fitNow = () => measureAndFit(img.naturalWidth || assetWidth, img.naturalHeight || assetHeight);
    fitNow();
    const ro = new ResizeObserver(fitNow);
    ro.observe(vp);
    return () => ro.disconnect();
  }, [canvas.ready, canvas.sourceImgRef, measureAndFit, assetWidth, assetHeight]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.code === "Space" && !e.repeat) {
        e.preventDefault();
        setSpacePanning(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) canvas.redo();
        else canvas.undo();
      } else if (e.key === "[") {
        onBrushRadiusChange((r) => Math.max(0.01, r - 0.015));
      } else if (e.key === "]") {
        onBrushRadiusChange((r) => Math.min(0.25, r + 0.015));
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
  }, [canvas, onBrushRadiusChange]);

  const clientToNormalized = (clientX: number, clientY: number) => {
    const dc = displayCanvasRef.current;
    if (!dc) return { x: 0, y: 0 };
    const rect = dc.getBoundingClientRect();
    return {
      x: (clientX - rect.left) / Math.max(1, rect.width),
      y: (clientY - rect.top) / Math.max(1, rect.height),
    };
  };

  const onViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canvas.ready || disabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2) {
      if (strokeRef.current.active && Date.now() - strokeRef.current.startedAt < 250) {
        canvas.undo(true);
      }
      strokeRef.current.active = false;
      panDragRef.current.active = false;
      const pts = Array.from(pointersRef.current.values());
      pinchRef.current = {
        active: true,
        startDist: Math.max(10, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)),
        startZoom: zoom,
        startMidX: (pts[0].x + pts[1].x) / 2,
        startMidY: (pts[0].y + pts[1].y) / 2,
        startPanX: pan.x,
        startPanY: pan.y,
      };
      return;
    }
    if (pointersRef.current.size > 2) return;

    if (brushMode === "pan" || spacePanning || e.button === 1 || e.button === 2) {
      panDragRef.current = {
        active: true,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startPanX: pan.x,
        startPanY: pan.y,
      };
      return;
    }

    canvas.pushUndoSnapshot();
    const pt = clientToNormalized(e.clientX, e.clientY);
    strokeRef.current = { active: true, pointerId: e.pointerId, lastPt: pt, startedAt: Date.now() };
    canvas.paintSegment(pt, pt);
    if (brushMode === "brush") onStrokePainted();
  };

  const onViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && cursorRef.current) {
      const vpRect = viewportRef.current?.getBoundingClientRect();
      if (vpRect) {
        cursorRef.current.style.transform = `translate3d(${e.clientX - vpRect.left}px, ${e.clientY - vpRect.top}px, 0) translate(-50%, -50%)`;
        cursorRef.current.style.opacity = "1";
      }
    }
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (pinchRef.current.active && pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.max(10, Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y));
      onZoomChange(
        Math.max(EDITOR_ZOOM_MIN, Math.min(EDITOR_ZOOM_MAX, pinchRef.current.startZoom * (dist / pinchRef.current.startDist))),
      );
      onPanChange({
        x: pinchRef.current.startPanX + ((pts[0].x + pts[1].x) / 2 - pinchRef.current.startMidX),
        y: pinchRef.current.startPanY + ((pts[0].y + pts[1].y) / 2 - pinchRef.current.startMidY),
      });
      return;
    }
    if (panDragRef.current.active && panDragRef.current.pointerId === e.pointerId) {
      onPanChange({
        x: panDragRef.current.startPanX + (e.clientX - panDragRef.current.startX),
        y: panDragRef.current.startPanY + (e.clientY - panDragRef.current.startY),
      });
      return;
    }
    if (strokeRef.current.active && strokeRef.current.pointerId === e.pointerId) {
      const pt = clientToNormalized(e.clientX, e.clientY);
      canvas.paintSegment(strokeRef.current.lastPt ?? pt, pt);
      strokeRef.current.lastPt = pt;
    }
  };

  const endPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current.active = false;
    if (panDragRef.current.pointerId === e.pointerId) {
      panDragRef.current.active = false;
      panDragRef.current.pointerId = null;
    }
    if (strokeRef.current.pointerId === e.pointerId) {
      strokeRef.current.active = false;
      strokeRef.current.pointerId = null;
      strokeRef.current.lastPt = null;
    }
  };

  const effectivePan = brushMode === "pan" || spacePanning;
  const brushDisplayDiameter = Math.max(6, brushRadius * fitDims.w * zoom);

  return (
    <Box
      ref={viewportRef}
      onPointerDown={onViewportPointerDown}
      onPointerMove={onViewportPointerMove}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      onPointerLeave={() => {
        if (cursorRef.current) cursorRef.current.style.opacity = "0";
      }}
      onContextMenu={(e) => e.preventDefault()}
      onWheel={(e) => {
        e.preventDefault();
        onZoomChange((z) => Math.max(EDITOR_ZOOM_MIN, Math.min(EDITOR_ZOOM_MAX, z * (e.deltaY > 0 ? 0.9 : 1.1))));
      }}
      sx={{
        position: "relative",
        flex: 1,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        bgcolor: "#14141c",
        touchAction: "none",
        userSelect: "none",
        cursor: effectivePan ? "grab" : "none",
      }}
    >
      {canvas.loadError && <Typography color="error.main">{canvas.loadError}</Typography>}
      <Box
        sx={{
          position: "relative",
          width: fitDims.w,
          height: fitDims.h,
          transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
          transformOrigin: "center center",
          lineHeight: 0,
          boxShadow: "0 8px 32px rgba(0,0,0,0.55)",
          borderRadius: "2px",
          overflow: "hidden",
          display: canvas.ready ? "block" : "none",
        }}
      >
        <img
          src={sourceUrl}
          alt=""
          draggable={false}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            display: "block",
            pointerEvents: "none",
          }}
        />
        <canvas
          ref={displayCanvasRef}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            display: "block",
            opacity: 0.54,
          }}
        />
      </Box>
      <Box
        ref={cursorRef}
        aria-hidden="true"
        sx={{
          position: "absolute",
          left: 0,
          top: 0,
          width: brushDisplayDiameter,
          height: brushDisplayDiameter,
          borderRadius: "50%",
          border: "1.5px solid",
          borderColor: brushMode === "eraser" ? "#f87171" : "#ffffff",
          boxShadow: "0 0 0 1px rgba(0,0,0,0.65)",
          pointerEvents: "none",
          opacity: 0,
          visibility: !effectivePan && canvas.ready ? "visible" : "hidden",
          willChange: "transform",
        }}
      />
    </Box>
  );
};

export default PhotoEditorCanvasStage;
