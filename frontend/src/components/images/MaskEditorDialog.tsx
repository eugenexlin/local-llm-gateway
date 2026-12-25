import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { useMaskCanvas, type MaskToolMode } from "../../hooks/useMaskCanvas";
import { MaskEditorHeaderTools, MaskEditorSlidersBar } from "./MaskEditorToolbar";

export interface MaskEditorDialogProps {
  open: boolean;
  sourceUrl: string;
  width: number;
  height: number;
  initialMaskDataUrl?: string | null;
  maskDilatePx?: number;
  maskFeatherPx?: number;
  onExport: (
    maskBlob: Blob,
    meta: { maskDilatePx: number; maskFeatherPx: number },
  ) => void;
  onCancel: () => void;
}

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 6;

const MaskEditorDialog: React.FC<MaskEditorDialogProps> = ({
  open,
  sourceUrl,
  width,
  height,
  initialMaskDataUrl = null,
  maskDilatePx: dilateInit = 0,
  maskFeatherPx: featherInit = 0,
  onExport,
  onCancel,
}) => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const cursorRef = useRef<HTMLDivElement | null>(null);

  const [tool, setTool] = useState<MaskToolMode>("brush");
  const [brushRadius, setBrushRadius] = useState(0.06);
  const [dilatePx, setDilatePx] = useState(dilateInit);
  const [featherPx, setFeatherPx] = useState(featherInit);
  const [previewMaskOnly, setPreviewMaskOnly] = useState(false);

  const [fitDims, setFitDims] = useState({ w: 400, h: 400 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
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

  const computeFitDims = useCallback((natW: number, natH: number) => {
    const vp = viewportRef.current;
    const maxW = Math.max(240, (vp?.clientWidth ?? 640) - 24);
    const maxH = Math.max(240, (vp?.clientHeight ?? 480) - 24);
    const scale = Math.min(maxW / natW, maxH / natH, 1);
    setFitDims({
      w: Math.max(120, Math.round(natW * scale)),
      h: Math.max(120, Math.round(natH * scale)),
    });
  }, []);

  const canvas = useMaskCanvas({
    open,
    sourceUrl,
    width,
    height,
    initialMaskDataUrl,
    brushRadius,
    tool,
    displayCanvasRef,
    onReadyDims: computeFitDims,
  });

  useEffect(() => {
    if (!open) return;
    setDilatePx(dilateInit);
    setFeatherPx(featherInit);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setPreviewMaskOnly(false);
  }, [open, dilateInit, featherInit]);

  useEffect(() => {
    if (!open || !canvas.ready) return;
    const vp = viewportRef.current;
    const img = canvas.sourceImgRef.current;
    if (!vp || !img) return;
    const ro = new ResizeObserver(() => {
      computeFitDims(img.naturalWidth || width, img.naturalHeight || height);
    });
    ro.observe(vp);
    return () => ro.disconnect();
  }, [open, canvas.ready, canvas.sourceImgRef, computeFitDims, width, height]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !e.repeat) {
        e.preventDefault();
        setSpacePanning(true);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) canvas.redo();
        else canvas.undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        canvas.redo();
      } else if (e.key === "[") {
        setBrushRadius((r) => Math.max(0.01, r - 0.015));
      } else if (e.key === "]") {
        setBrushRadius((r) => Math.min(0.25, r + 0.015));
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
  }, [open, canvas]);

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
    if (!canvas.ready) return;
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

    if (tool === "pan" || spacePanning || e.button === 1 || e.button === 2) {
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
    strokeRef.current = {
      active: true,
      pointerId: e.pointerId,
      lastPt: pt,
      startedAt: Date.now(),
    };
    canvas.paintSegment(pt, pt);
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
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      setZoom(
        Math.max(
          ZOOM_MIN,
          Math.min(ZOOM_MAX, pinchRef.current.startZoom * (dist / pinchRef.current.startDist)),
        ),
      );
      setPan({
        x: pinchRef.current.startPanX + (midX - pinchRef.current.startMidX),
        y: pinchRef.current.startPanY + (midY - pinchRef.current.startMidY),
      });
      return;
    }

    if (panDragRef.current.active && panDragRef.current.pointerId === e.pointerId) {
      setPan({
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

  const handleExport = async () => {
    const blob = await canvas.exportMaskBlob();
    if (blob) onExport(blob, { maskDilatePx: dilatePx, maskFeatherPx: featherPx });
  };

  const effectivePan = tool === "pan" || spacePanning;
  const brushDisplayDiameter = Math.max(6, brushRadius * fitDims.w * zoom);

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      fullScreen={isMobile}
      maxWidth="lg"
      fullWidth
      style={{ zIndex: 1600 }}
      sx={{ zIndex: 1600 }}
      slotProps={{
        paper: {
          sx: {
            bgcolor: "background.paper",
            height: isMobile ? "100dvh" : "88vh",
            display: "flex",
            flexDirection: "column",
          },
        },
      }}
    >
      <DialogTitle sx={{ py: 1.25, px: 2, borderBottom: "1px solid", borderColor: "divider" }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
          <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
            Paint Mask
          </Typography>
          <MaskEditorHeaderTools
            tool={tool}
            canUndo={canvas.canUndo}
            canRedo={canvas.canRedo}
            previewMaskOnly={previewMaskOnly}
            onToolChange={setTool}
            onUndo={() => canvas.undo()}
            onRedo={canvas.redo}
            onInvert={canvas.invert}
            onClear={canvas.clear}
            onTogglePreview={() => setPreviewMaskOnly((v) => !v)}
          />
        </Box>
      </DialogTitle>

      <DialogContent sx={{ p: 0, flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <MaskEditorSlidersBar
          isMobile={isMobile}
          brushRadius={brushRadius}
          zoom={zoom}
          dilatePx={dilatePx}
          featherPx={featherPx}
          onBrushRadiusChange={setBrushRadius}
          onZoomOut={() => setZoom((z) => Math.max(ZOOM_MIN, z - 0.35))}
          onZoomIn={() => setZoom((z) => Math.min(ZOOM_MAX, z + 0.35))}
          onFitToView={() => {
            setZoom(1);
            setPan({ x: 0, y: 0 });
          }}
          onDilateChange={setDilatePx}
          onFeatherChange={setFeatherPx}
        />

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
            setZoom((z) => Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z * (e.deltaY > 0 ? 0.9 : 1.1))));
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
              boxShadow: "0 8px 32px rgba(0, 0, 0, 0.55)",
              borderRadius: "2px",
              overflow: "hidden",
              bgcolor: "#000000",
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
                opacity: previewMaskOnly ? 1 : 0.54,
                filter: previewMaskOnly ? "brightness(0) invert(1)" : "none",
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
              borderColor: tool === "eraser" ? "#f87171" : "#ffffff",
              boxShadow: "0 0 0 1px rgba(0,0,0,0.65)",
              pointerEvents: "none",
              opacity: 0,
              visibility: !effectivePan && canvas.ready ? "visible" : "hidden",
              willChange: "transform",
            }}
          />
        </Box>

        <Box sx={{ px: 2, py: 0.75, textAlign: "center", borderTop: "1px solid", borderColor: "divider" }}>
          <Typography variant="caption" color="text.secondary">
            {isMobile
              ? "Blue = regenerate | 1 finger paints | 2 fingers pinch to zoom & pan"
              : "Blue = regenerate | Unpainted = preserve | Scroll to zoom | Space + drag to pan | [ ] brush size"}
          </Typography>
        </Box>
      </DialogContent>

      <DialogActions sx={{ px: 2, py: 1.25, borderTop: "1px solid", borderColor: "divider" }}>
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="contained" color="primary" disabled={!canvas.ready} onClick={() => void handleExport()}>
          Apply Mask
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default MaskEditorDialog;
