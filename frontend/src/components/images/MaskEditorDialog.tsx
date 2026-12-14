import React, { useRef, useEffect, useState, useCallback } from "react";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Box,
  IconButton,
  Tooltip,
  Typography,
  Slider,
} from "@mui/material";
import BrushIcon from "@mui/icons-material/Brush";
import DeleteIcon from "@mui/icons-material/Delete";
import UndoIcon from "@mui/icons-material/Undo";
import InvertColorsIcon from "@mui/icons-material/InvertColors";
import ZoomOutIcon from "@mui/icons-material/ZoomOut";
import FitScreenIcon from "@mui/icons-material/FitScreen";

export interface MaskEditorDialogProps {
  open: boolean;
  sourceUrl: string;
  width: number;
  height: number;
  maskDilatePx?: number;
  maskFeatherPx?: number;
  onExport: (
    maskBlob: Blob,
    meta: { maskDilatePx: number; maskFeatherPx: number },
  ) => void;
  onCancel: () => void;
}

const ZOOM_MIN = 0.2;
const ZOOM_MAX = 4;

/**
 * P4.2 — Interactive Mask Editor Dialog
 *
 * Renders a black canvas overlay on top of the source image and paints a
 * translucent blue mask wherever the user brushes.  The exported PNG is
 * black (preserve) with white brush strokes (generate), matching FLUX.2's
 * expected mask contract.
 */
const MaskEditorDialog: React.FC<MaskEditorDialogProps> = ({
  open,
  sourceUrl,
  width,
  height,
  maskDilatePx: dilateInit = 0,
  maskFeatherPx: featherInit = 0,
  onExport,
  onCancel,
}) => {
  // --- Refs ---
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // --- State ---
  const [sourceImg, setSourceImg] = useState<HTMLImageElement | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Undo stack (snapshots as ImageData)
  const [undoStack, setUndoStack] = useState<ImageData[]>([]);
  const [dilatePx, setDilatePx] = useState(dilateInit);
  const [featherPx, setFeatherPx] = useState(featherInit);

  // Brush / zoom / pan
  const [brushRadius, setBrushRadius] = useState(0.06);
  const [zoom, setZoom] = useState(1);
  const [panX, setPanX] = useState(0);
  const [panY, setPanY] = useState(0);
  const [isPanning, setIsPanning] = useState(false);
  const [tool, setTool] = useState<"brush" | "eraser">("brush");

  // --- Init mask canvas & undo stack on open ---
  useEffect(() => {
    if (!open) return;
    setLoadError(null);
    setUndoStack([]);

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = sourceUrl;
    img.onload = () => {
      setSourceImg(img);
      // Initialize black mask canvas at native resolution
      const c = maskCanvasRef.current;
      if (c) {
        c.width = width;
        c.height = height;
        const ctx = c.getContext("2d")!;
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, width, height);
      }
      drawPreview();
    };
    img.onerror = () => setLoadError("Failed to load source image.");
  }, [open, sourceUrl, width, height]);

  // --- Draw source + translucent mask overlay on the preview canvas ---
  const drawPreview = useCallback(() => {
    const pc = previewCanvasRef.current;
    const mc = maskCanvasRef.current;
    if (!pc || !mc || !sourceImg) return;
    const ctx = pc.getContext("2d")!;
    const w = sourceImg.width;
    const h = sourceImg.height;
    pc.width = w;
    pc.height = h;
    ctx.clearRect(0, 0, w, h);
    // Source layer
    ctx.drawImage(sourceImg, 0, 0, w, h);
    // Mask overlay with translucent blue
    ctx.globalAlpha = 0.45;
    ctx.drawImage(mc, 0, 0, w, h);
    ctx.globalAlpha = 1;
  }, [sourceImg]);

  useEffect(() => {
    if (sourceImg) drawPreview();
  }, [drawPreview, sourceImg, zoom, panX, panY]);

  // --- Coordinate conversion (screen -> canvas) ---
  const screenToCanvas = useCallback(
    (e: React.MouseEvent | MouseEvent) => {
      const c = maskCanvasRef.current;
      if (!c) return { x: 0, y: 0 };
      const rect = c.getBoundingClientRect();
      return {
        x: (e.clientX - rect.left) / rect.width,
        y: (e.clientY - rect.top) / rect.height,
      };
    },
    [],
  );

  // --- Brush painting ---
  const [drawing, setDrawing] = useState(false);
  const drawPath = useRef<{ x: number; y: number }[]>([]);
  const lastDrawPoint = useRef<{ x: number; y: number } | null>(null);

  const applyStroke = useCallback(
    (ctx: CanvasRenderingContext2D, path: { x: number; y: number }[]) => {
      ctx.fillStyle = tool === "brush" ? "#ffffff" : "#000000";
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = brushRadius * ctx.canvas.width;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      const r = (brushRadius * ctx.canvas.width) / 2;

      // Draw circles at each sample + connecting lines for smooth strokes
      for (const p of path) {
        ctx.beginPath();
        ctx.arc(p.x * ctx.canvas.width, p.y * ctx.canvas.height, r, 0, Math.PI * 2);
        ctx.fill();
      }
    },
    [tool, brushRadius],
  );

  // --- Pointer handlers ---
  const onMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (e.button === 1 || e.ctrlKey || isPanning) return;
      setDrawing(true);
      drawPath.current = [screenToCanvas(e)];
      lastDrawPoint.current = drawPath.current[0];
    },
    [screenToCanvas, isPanning],
  );

  const onMouseMove = useCallback(
    (e: React.MouseEvent) => {
      if (!drawing) return;
      if (isPanning) {
        setPanX((p) => p + e.movementX);
        setPanY((p) => p + e.movementY);
        return;
      }

      // Interpolate between the previous and current sample for smooth strokes
      const current = screenToCanvas(e);
      if (lastDrawPoint.current) {
        const dx = current.x - lastDrawPoint.current.x;
        const dy = current.y - lastDrawPoint.current.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const step = brushRadius / 4;
        if (dist > step) {
          const steps = Math.floor(dist / step);
          for (let i = 1; i <= steps; i++) {
            drawPath.current.push({
              x: lastDrawPoint.current.x + dx * (i / steps),
              y: lastDrawPoint.current.y + dy * (i / steps),
            });
          }
        } else {
          drawPath.current.push(current);
        }
      } else {
        drawPath.current.push(current);
      }

      // Paint on the mask canvas
      const mc = maskCanvasRef.current;
      if (mc) {
        const ctx = mc.getContext("2d");
        if (ctx && drawPath.current.length > 1) applyStroke(ctx, drawPath.current);
      }

      lastDrawPoint.current = current;

      // Update preview
      drawPreview();
    },
    [drawing, isPanning, screenToCanvas, brushRadius, applyStroke, drawPreview],
  );

  const onMouseUp = useCallback(() => {
    if (!drawing) return;
    setDrawing(false);

    // Push a snapshot of the canvas into the undo stack
    const mc = maskCanvasRef.current;
    if (mc) {
      const ctx = mc.getContext("2d");
      if (ctx) {
        try {
          const snap = ctx.getImageData(0, 0, mc.width, mc.height);
          setUndoStack((prev) => [...prev.slice(-30), snap]);
        } catch {
          /* ignore security errors from cross-origin images */
        }
      }
    }

    lastDrawPoint.current = null;
    drawPath.current = [];
  }, [drawing]);

  // --- Wheel zoom / pan ---
  const onWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.1 : 0.1;
    setZoom((z) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z + delta)));
  }, []);

  // --- Actions ---
  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const mc = maskCanvasRef.current;
    if (!mc) return;
    const ctx = mc.getContext("2d");
    if (!ctx) return;
    try {
      const snap = undoStack[undoStack.length - 1];
      ctx.putImageData(snap, 0, 0);
      setUndoStack(undoStack.slice(0, -1));
      drawPreview();
    } catch {
      /* ignore */
    }
  }, [undoStack, drawPreview]);

  const handleClear = useCallback(() => {
    const mc = maskCanvasRef.current;
    if (!mc) return;
    const ctx = mc.getContext("2d")!;
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, width, height);
    setUndoStack([]);
    drawPreview();
  }, [width, height, drawPreview]);

  const handleInvert = useCallback(() => {
    const mc = maskCanvasRef.current;
    if (!mc) return;
    const ctx = mc.getContext("2d")!;
    try {
      const data = ctx.getImageData(0, 0, width, height);
      for (let i = 0; i < data.data.length; i += 4) {
        data.data[i] = 255 - data.data[i];
        data.data[i + 1] = 255 - data.data[i + 1];
        data.data[i + 2] = 255 - data.data[i + 2];
        data.data[i + 3] = 255;
      }
      ctx.putImageData(data, 0, 0);
      drawPreview();
    } catch {
      /* ignore */
    }
  }, [width, height, drawPreview]);

  const fitToView = useCallback(() => {
    setZoom(1);
    setPanX(0);
    setPanY(0);
  }, []);

  // --- Export (FLUX.2 contract: white = generate, black = preserve) ---
  const handleExport = useCallback(() => {
    const mc = maskCanvasRef.current;
    if (!mc) return;
    // The mask is already black/white.  We composite it onto a full-size canvas
    // so the exported image exactly matches source dimensions.
    const exportCv = document.createElement("canvas");
    exportCv.width = width;
    exportCv.height = height;
    exportCv.getContext("2d")!.drawImage(mc, 0, 0);
    exportCv.toBlob(
      (blob) => {
        if (!blob) return;
        onExport(blob, { maskDilatePx: dilatePx, maskFeatherPx: featherPx });
      },
      "image/png",
    );
  }, [width, height, dilatePx, featherPx, onExport]);

  // --- Apply dilation / feather via canvas (approximate) ---
  const applyDilate = useCallback(() => {
    if (dilatePx <= 0 && featherPx <= 0) return;
    const mc = maskCanvasRef.current;
    if (!mc) return;
    const ctx = mc.getContext("2d");
    if (!ctx || dilatePx <= 0) return;
    try {
      const data = ctx.getImageData(0, 0, width, height);
      const src = data.data;
      const out = new ImageData(width, height);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          let minV = 255;
          for (let ky = -dilatePx; ky <= dilatePx; ky++) {
            for (let kx = -dilatePx; kx <= dilatePx; kx++) {
              const v =
                src[
                  Math.max(0, Math.min(height - 1, y + ky)) * width +
                    Math.max(0, Math.min(width - 1, x + kx))
                ] * 4;
              if (v < minV) minV = v;
            }
          }
          const idx = (y * width + x) * 4;
          out.data[idx] = out.data[idx + 1] = out.data[idx + 2] = minV;
          out.data[idx + 3] = 255;
        }
      }
      ctx.putImageData(out, 0, 0);
      drawPreview();
    } catch {
      /* ignore */
    }
  }, [dilatePx, featherPx, width, height, drawPreview]);

  const hasContent = undoStack.length > 0 || sourceImg !== null;
  const displayW = width * zoom;
  const displayH = height * zoom;

  return (
    <Dialog
      open={open}
      onClose={onCancel}
      maxWidth="xl"
      fullWidth
      sx={{ "& .MuiPaper-root": { bgcolor: "background.paper" } } }
    >
      <DialogTitle>
        <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", width: "100%" }}>
          <Typography variant="h6">Paint Mask — {width}x{height}</Typography>
          <Box sx={{ display: "flex", gap: 0.5, flexWrap: "wrap" }}>
            <Tooltip title={tool === "brush" ? "Eraser" : "Brush"}>
              <IconButton onClick={() => setTool(tool === "brush" ? "eraser" : "brush")} color={tool === "brush" ? "primary" : "default"} size="small">
                <BrushIcon />
              </IconButton>
            </Tooltip>
            <Tooltip title="Clear all">
              <IconButton onClick={handleClear} size="small"><DeleteIcon /></IconButton>
            </Tooltip>
            <Tooltip title="Invert mask (swap keep/generate)">
              <IconButton onClick={handleInvert} size="small"><InvertColorsIcon /></IconButton>
            </Tooltip>
            <Tooltip title="Undo stroke">
              <IconButton onClick={handleUndo} disabled={undoStack.length === 0} size="small"><UndoIcon /></IconButton>
            </Tooltip>
          </Box>
        </Box>
      </DialogTitle>

      <DialogContent sx={{ p: 0, overflow: "hidden" }}>
        {/* Toolbar row */}
        <Box
          sx={{
            display: "flex",
            gap: 2,
            alignItems: "center",
            px: 2,
            py: 1,
            flexWrap: "wrap",
            borderBottom: "1px solid",
            borderColor: "divider",
          }}
        >
          <Typography variant="caption" sx={{ minWidth: 64 }}>
            Brush: {(brushRadius * 100).toFixed(1)}%
          </Typography>
          <Slider
            size="small"
            value={brushRadius}
            min={0.005}
            max={0.3}
            step={0.005}
            onChange={(_, v) => setBrushRadius(v as number)}
            sx={{ width: 130 }}
          />

          <Box sx={{ display: "flex", gap: 1, alignItems: "center" }}>
            <Tooltip title="Fit to view">
              <IconButton size="small" onClick={fitToView}><FitScreenIcon /></IconButton>
            </Tooltip>
            <Tooltip title={`Zoom ${Math.round(zoom * 100)}%`}>
              <IconButton size="small" onClick={() => setZoom(Math.max(ZOOM_MIN, zoom - 0.5))}>
                <ZoomOutIcon />
              </IconButton>
            </Tooltip>
          </Box>

          {/* Dilate / Feather sliders */}
          <Box sx={{ display: "flex", gap: 0.5, alignItems: "center", ml: "auto" }}>
            <Typography variant="caption">Dilate</Typography>
            <Slider
              size="small"
              value={dilatePx}
              min={0}
              max={32}
              step={1}
              onChange={(_, v) => setDilatePx(v as number)}
              sx={{ width: 90 }}
            />
          </Box>
          <Box sx={{ display: "flex", gap: 0.5, alignItems: "center" }}>
            <Typography variant="caption">Feather</Typography>
            <Slider
              size="small"
              value={featherPx}
              min={0}
              max={64}
              step={1}
              onChange={(_, v) => setFeatherPx(v as number)}
              sx={{ width: 90 }}
            />
          </Box>
          {(dilatePx > 0 || featherPx > 0) && (
            <Button size="small" onClick={applyDilate}>Apply</Button>
          )}
        </Box>

        {/* Canvas region */}
        <Box
          sx={{
            display: "flex",
            justifyContent: "center",
            alignItems: "center",
            minHeight: 280,
            maxHeight: "calc(100vh - 360px)",
            overflow: "auto",
            p: 2,
            bgcolor: "#1a1a2e",
          }}
          onMouseDown={(e) => {
            if (e.button === 1) setIsPanning(true);
          }}
          onMouseUp={() => setIsPanning(false)}
          onMouseLeave={onMouseUp}
          onWheel={onWheel}
        >
          {loadError && <Typography color="error.main">{loadError}</Typography>}
          <Box
            sx={{
              position: "relative",
              cursor: isPanning ? "grab" : "crosshair",
              flexShrink: 0,
              lineHeight: 0,
            }}
          >
            {/* Source image preview (rendered in a canvas for zoom/pan) */}
            <canvas
              ref={previewCanvasRef}
              width={width}
              height={height}
              style={{ display: hasContent ? "block" : "none" }}
            />
            {hasContent && (
              <canvas
                ref={maskCanvasRef}
                width={width}
                height={height}
                onMouseDown={onMouseDown}
                onMouseMove={onMouseMove}
                onMouseUp={onMouseUp}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: displayW,
                  height: displayH,
                  pointerEvents: isPanning ? "none" : "auto",
                }}
              />
            )}
          </Box>
        </Box>

        {/* Legend */}
        <Box sx={{ p: 1.5, textAlign: "center" }}>
          <Typography variant="caption" color="text.secondary">
            Blue = mask (generate here) &nbsp;|&nbsp; Black = preserve source &nbsp;|&nbsp;
            Scroll to zoom &middot; Right-click drag to pan
          </Typography>
        </Box>
      </DialogContent>

      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onCancel}>Cancel</Button>
        <Button
          onClick={handleExport}
          variant="contained"
          color="primary"
          disabled={!hasContent}
        >
          Export Mask
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export default MaskEditorDialog;
