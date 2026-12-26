import React, { useCallback, useEffect, useRef, useState } from "react";
import { Box, Typography } from "@mui/material";
import type { SegmentBoxPrompt, SegmentPointPrompt } from "../../hooks/useImageApi";
import type { MaskToolMode } from "../../hooks/useMaskCanvas";
import PhotoEditorCanvasOverlays from "./PhotoEditorCanvasOverlays";
import type { SelectionPolarity } from "./PhotoEditorSmartStrip";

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
  applyLassoPolygon: (pts: Array<{ x: number; y: number }>, mode: "add" | "subtract") => void;
}

export interface PhotoEditorCanvasStageProps {
  sourceUrl: string;
  assetWidth: number;
  assetHeight: number;
  brushMode: MaskToolMode;
  brushRadius: number;
  polarity: SelectionPolarity;
  previewMaskOnly?: boolean;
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
  smartPoints?: SegmentPointPrompt[];
  smartBoxes?: SegmentBoxPrompt[];
  onSmartPinAdd?: (x: number, y: number, label: 0 | 1) => void;
  onSmartPinRemove?: (index: number) => void;
  onSmartBoxAdd?: (box: { x: number; y: number; w: number; h: number; exclude: boolean }) => void;
  onSmartBoxRemove?: (id: string) => void;
}

export const PhotoEditorCanvasStage: React.FC<PhotoEditorCanvasStageProps> = ({
  sourceUrl,
  assetWidth,
  assetHeight,
  brushMode,
  brushRadius,
  polarity,
  previewMaskOnly = false,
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
  smartPoints = [],
  smartBoxes = [],
  onSmartPinAdd,
  onSmartPinRemove,
  onSmartBoxAdd,
  onSmartBoxRemove,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const cursorRef = useRef<HTMLDivElement | null>(null);
  const vpRectRef = useRef<DOMRect | null>(null);
  const dcRectRef = useRef<DOMRect | null>(null);
  const [spacePanning, setSpacePanning] = useState(false);
  const [draftBox, setDraftBox] = useState<{ x: number; y: number; w: number; h: number; exclude?: boolean } | null>(null);
  const [lassoPts, setLassoPts] = useState<Array<{ x: number; y: number }>>([]);
  const [lassoActiveMode, setLassoActiveMode] = useState<SelectionPolarity>("add");

  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const strokeRef = useRef({ active: false, pointerId: null as number | null, lastPt: null as { x: number; y: number } | null, startedAt: 0 });
  const panDragRef = useRef({ active: false, pointerId: null as number | null, startX: 0, startY: 0, startPanX: 0, startPanY: 0 });
  const pinchRef = useRef({ active: false, startDist: 0, startZoom: 1, startMidX: 0, startMidY: 0, startPanX: 0, startPanY: 0 });
  const smartDragRef = useRef({ active: false, pointerId: null as number | null, startClientX: 0, startClientY: 0, startNormX: 0, startNormY: 0, label: 1 as 0 | 1 });
  const lassoRef = useRef({ active: false, pointerId: null as number | null, mode: "add" as SelectionPolarity, pts: [] as Array<{ x: number; y: number }> });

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
    const fitNow = () => {
      vpRectRef.current = null;
      dcRectRef.current = null;
      measureAndFit(img.naturalWidth || assetWidth, img.naturalHeight || assetHeight);
    };
    fitNow();
    const ro = new ResizeObserver(fitNow);
    ro.observe(vp);
    return () => ro.disconnect();
  }, [canvas.ready, canvas.sourceImgRef, measureAndFit, assetWidth, assetHeight]);

  useEffect(() => {
    dcRectRef.current = null;
  }, [zoom, pan.x, pan.y, fitDims.w, fitDims.h]);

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
    let rect = dcRectRef.current;
    if (!rect) {
      const dc = displayCanvasRef.current;
      if (!dc) return { x: 0, y: 0 };
      rect = dc.getBoundingClientRect();
      dcRectRef.current = rect;
    }
    return {
      x: (clientX - rect.left) / Math.max(1, rect.width),
      y: (clientY - rect.top) / Math.max(1, rect.height),
    };
  };

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

  const onViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!canvas.ready || disabled) return;
    vpRectRef.current = viewportRef.current?.getBoundingClientRect() ?? null;
    dcRectRef.current = displayCanvasRef.current?.getBoundingClientRect() ?? null;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2) {
      if (strokeRef.current.active && Date.now() - strokeRef.current.startedAt < 250) {
        canvas.undo(true);
      }
      strokeRef.current.active = false;
      panDragRef.current.active = false;
      smartDragRef.current.active = false;
      lassoRef.current.active = false;
      setDraftBox(null);
      setLassoPts([]);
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

    if (brushMode === "pan" || spacePanning || e.button === 1 || (e.button === 2 && brushMode !== "smart_select")) {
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

    const pt = clientToNormalized(e.clientX, e.clientY);
    const flipped = e.altKey || e.ctrlKey;
    const effectivePol: SelectionPolarity = flipped
      ? polarity === "add"
        ? "subtract"
        : "add"
      : polarity;

    if (brushMode === "smart_select") {
      if (e.button !== 0 && e.button !== 2) return;
      if (pt.x < 0 || pt.x > 1 || pt.y < 0 || pt.y > 1) return;
      const label: 0 | 1 = e.button === 2 ? 0 : effectivePol === "subtract" ? 0 : 1;
      smartDragRef.current = {
        active: true,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startNormX: pt.x,
        startNormY: pt.y,
        label,
      };
      return;
    }

    if (brushMode === "lasso") {
      if (e.button !== 0) return;
      const clamped = { x: clamp01(pt.x), y: clamp01(pt.y) };
      lassoRef.current = { active: true, pointerId: e.pointerId, mode: effectivePol, pts: [clamped] };
      setLassoActiveMode(effectivePol);
      setLassoPts([clamped]);
      return;
    }

    canvas.pushUndoSnapshot();
    strokeRef.current = { active: true, pointerId: e.pointerId, lastPt: pt, startedAt: Date.now() };
    canvas.paintSegment(pt, pt);
    if (brushMode === "brush") onStrokePainted();
  };

  const onViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && cursorRef.current) {
      const vpRect = vpRectRef.current ?? (vpRectRef.current = viewportRef.current?.getBoundingClientRect() ?? null);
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
    if (smartDragRef.current.active && smartDragRef.current.pointerId === e.pointerId) {
      const distPx = Math.hypot(
        e.clientX - smartDragRef.current.startClientX,
        e.clientY - smartDragRef.current.startClientY,
      );
      if (distPx >= 12) {
        const pt = clientToNormalized(e.clientX, e.clientY);
        const nx = clamp01(pt.x);
        const ny = clamp01(pt.y);
        setDraftBox({
          x: Math.min(smartDragRef.current.startNormX, nx),
          y: Math.min(smartDragRef.current.startNormY, ny),
          w: Math.abs(nx - smartDragRef.current.startNormX),
          h: Math.abs(ny - smartDragRef.current.startNormY),
          exclude: smartDragRef.current.label === 0,
        });
      } else {
        setDraftBox(null);
      }
      return;
    }
    if (lassoRef.current.active && lassoRef.current.pointerId === e.pointerId) {
      const pt = clientToNormalized(e.clientX, e.clientY);
      const next = { x: clamp01(pt.x), y: clamp01(pt.y) };
      const prev = lassoRef.current.pts[lassoRef.current.pts.length - 1];
      if (!prev || Math.hypot(next.x - prev.x, next.y - prev.y) > 0.004) {
        lassoRef.current.pts.push(next);
        setLassoPts([...lassoRef.current.pts]);
      }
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
    if (smartDragRef.current.active && smartDragRef.current.pointerId === e.pointerId) {
      const sd = smartDragRef.current;
      smartDragRef.current.active = false;
      smartDragRef.current.pointerId = null;
      const distPx = Math.hypot(e.clientX - sd.startClientX, e.clientY - sd.startClientY);
      if (distPx >= 12) {
        const pt = clientToNormalized(e.clientX, e.clientY);
        const nx = clamp01(pt.x);
        const ny = clamp01(pt.y);
        const w = Math.abs(nx - sd.startNormX);
        const h = Math.abs(ny - sd.startNormY);
        setDraftBox(null);
        if (w >= 0.015 && h >= 0.015) {
          onSmartBoxAdd?.({
            x: Math.min(sd.startNormX, nx),
            y: Math.min(sd.startNormY, ny),
            w,
            h,
            exclude: sd.label === 0,
          });
        }
      } else {
        setDraftBox(null);
        onSmartPinAdd?.(sd.startNormX, sd.startNormY, sd.label);
      }
    }
    if (lassoRef.current.active && lassoRef.current.pointerId === e.pointerId) {
      const lr = lassoRef.current;
      lassoRef.current.active = false;
      lassoRef.current.pointerId = null;
      if (lr.pts.length >= 3) {
        canvas.applyLassoPolygon(lr.pts, lr.mode);
        if (lr.mode === "add") onStrokePainted();
      }
      setLassoPts([]);
    }
    if (strokeRef.current.pointerId === e.pointerId) {
      strokeRef.current.active = false;
      strokeRef.current.pointerId = null;
      strokeRef.current.lastPt = null;
    }
  };

  const effectivePan = brushMode === "pan" || spacePanning;
  const isCrosshair = (brushMode === "smart_select" || brushMode === "lasso") && !spacePanning;
  const brushDisplayDiameter = Math.max(6, brushRadius * fitDims.w * zoom);

  return (
    <Box
      ref={viewportRef}
      onPointerEnter={() => {
        vpRectRef.current = viewportRef.current?.getBoundingClientRect() ?? null;
      }}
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
        cursor: effectivePan ? "grab" : isCrosshair ? "crosshair" : "none",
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
          bgcolor: previewMaskOnly ? "#000000" : "transparent",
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
            visibility: previewMaskOnly ? "hidden" : "visible",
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
            opacity: previewMaskOnly ? 1 : 0.56,
            filter: previewMaskOnly ? "brightness(0) invert(1)" : "none",
          }}
        />

        <PhotoEditorCanvasOverlays
          zoom={zoom}
          smartPoints={smartPoints}
          smartBoxes={smartBoxes}
          draftBox={draftBox}
          lassoPts={lassoPts}
          lassoActiveMode={lassoActiveMode}
          onSmartPinRemove={onSmartPinRemove}
          onSmartBoxRemove={onSmartBoxRemove}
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
          visibility: !effectivePan && !isCrosshair && canvas.ready ? "visible" : "hidden",
          willChange: "transform",
        }}
      />
    </Box>
  );
};

export default PhotoEditorCanvasStage;
