import { useCallback, useEffect, useRef, useState } from "react";
import { MASK_BRUSH_COLOR } from "../components/images/maskUtils";

export type MaskToolMode = "brush" | "eraser" | "pan";

const MAX_UNDO_STEPS = 30;
/**
 * Cap internal mask canvas to 1536px on the long edge (exact aspect ratio).
 * Inference resizes the mask cleanly into full-res crop space, while keeping
 * painting, undo snapshots, and PNG export instantaneous on 4000x3000+ photos.
 */
const MAX_MASK_WORK_DIM = 1536;

// RGB for MASK_BRUSH_COLOR (#4d9fff)
const BRUSH_R = 77;
const BRUSH_G = 159;
const BRUSH_B = 255;

interface UseMaskCanvasOptions {
  open: boolean;
  sourceUrl: string;
  width: number;
  height: number;
  initialMaskDataUrl?: string | null;
  brushRadius: number;
  tool: MaskToolMode;
  displayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  onReadyDims: (natW: number, natH: number) => void;
}

/**
 * Lightweight direct-paint mask canvas hook.
 * Renders strokes directly onto the transparent overlay <canvas> (positioned over
 * a GPU-composited <img>) at <=1536px working resolution, eliminating per-frame
 * 12MP full-image redraws and multi-canvas blits.
 */
export function useMaskCanvas({
  open,
  sourceUrl,
  width,
  height,
  initialMaskDataUrl = null,
  brushRadius,
  tool,
  displayCanvasRef,
  onReadyDims,
}: UseMaskCanvasOptions) {
  const sourceImgRef = useRef<HTMLImageElement | null>(null);
  const undoStackRef = useRef<ImageData[]>([]);
  const redoStackRef = useRef<ImageData[]>([]);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);

  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);

  const syncHistory = useCallback(() => setHistoryVersion((v) => v + 1), []);

  const getCtx = useCallback((): { dc: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null => {
    const dc = displayCanvasRef.current;
    if (!dc) return null;
    if (ctxRef.current && ctxRef.current.canvas === dc) {
      return { dc, ctx: ctxRef.current };
    }
    const ctx = dc.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctxRef.current = ctx;
    return { dc, ctx };
  }, [displayCanvasRef]);

  // Load source image dimensions & optional initial black/white mask
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setReady(false);
    setLoadError(null);
    undoStackRef.current = [];
    redoStackRef.current = [];
    syncHistory();

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      if (cancelled) return;
      const natW = img.naturalWidth || width || 512;
      const natH = img.naturalHeight || height || 512;
      sourceImgRef.current = img;

      const longEdge = Math.max(natW, natH);
      const scale = longEdge > MAX_MASK_WORK_DIM ? MAX_MASK_WORK_DIM / longEdge : 1;
      const workW = Math.max(64, Math.round(natW * scale));
      const workH = Math.max(64, Math.round(natH * scale));

      const pair = getCtx();
      if (pair) {
        pair.dc.width = workW;
        pair.dc.height = workH;
        pair.ctx.clearRect(0, 0, workW, workH);
      }

      const finish = () => {
        if (cancelled) return;
        setReady(true);
        requestAnimationFrame(() => {
          onReadyDims(natW, natH);
        });
      };

      if (initialMaskDataUrl && pair) {
        const maskImg = new Image();
        maskImg.onload = () => {
          if (cancelled) return;
          const tmp = document.createElement("canvas");
          tmp.width = workW;
          tmp.height = workH;
          const tmpCtx = tmp.getContext("2d", { willReadFrequently: true });
          if (tmpCtx) {
            tmpCtx.drawImage(maskImg, 0, 0, workW, workH);
            const raw = tmpCtx.getImageData(0, 0, workW, workH);
            const out = pair.ctx.createImageData(workW, workH);
            const src = raw.data;
            const dst = out.data;
            for (let i = 0; i < src.length; i += 4) {
              if (src[i] > 127) {
                dst[i] = BRUSH_R;
                dst[i + 1] = BRUSH_G;
                dst[i + 2] = BRUSH_B;
                dst[i + 3] = 255;
              }
            }
            pair.ctx.putImageData(out, 0, 0);
          }
          finish();
        };
        maskImg.onerror = finish;
        maskImg.src = initialMaskDataUrl;
      } else {
        finish();
      }
    };
    img.onerror = () => {
      if (!cancelled) setLoadError("Failed to load source image.");
    };
    img.src = sourceUrl;

    return () => {
      cancelled = true;
    };
  }, [open, sourceUrl, width, height, initialMaskDataUrl, getCtx, onReadyDims, syncHistory]);

  const pushUndoSnapshot = useCallback(() => {
    const pair = getCtx();
    if (!pair) return;
    const snap = pair.ctx.getImageData(0, 0, pair.dc.width, pair.dc.height);
    undoStackRef.current = [...undoStackRef.current.slice(-(MAX_UNDO_STEPS - 1)), snap];
    redoStackRef.current = [];
    syncHistory();
  }, [getCtx, syncHistory]);

  const undo = useCallback(
    (discardRedo = false) => {
      const pair = getCtx();
      const stack = undoStackRef.current;
      if (!pair || stack.length === 0) return;
      if (!discardRedo) {
        const cur = pair.ctx.getImageData(0, 0, pair.dc.width, pair.dc.height);
        redoStackRef.current = [...redoStackRef.current.slice(-(MAX_UNDO_STEPS - 1)), cur];
      }
      const prev = stack[stack.length - 1];
      undoStackRef.current = stack.slice(0, -1);
      pair.ctx.putImageData(prev, 0, 0);
      syncHistory();
    },
    [getCtx, syncHistory],
  );

  const redo = useCallback(() => {
    const pair = getCtx();
    const stack = redoStackRef.current;
    if (!pair || stack.length === 0) return;
    const cur = pair.ctx.getImageData(0, 0, pair.dc.width, pair.dc.height);
    undoStackRef.current = [...undoStackRef.current.slice(-(MAX_UNDO_STEPS - 1)), cur];
    const next = stack[stack.length - 1];
    redoStackRef.current = stack.slice(0, -1);
    pair.ctx.putImageData(next, 0, 0);
    syncHistory();
  }, [getCtx, syncHistory]);

  const clear = useCallback(() => {
    const pair = getCtx();
    if (!pair) return;
    pushUndoSnapshot();
    pair.ctx.clearRect(0, 0, pair.dc.width, pair.dc.height);
  }, [getCtx, pushUndoSnapshot]);

  const invert = useCallback(() => {
    const pair = getCtx();
    if (!pair) return;
    pushUndoSnapshot();
    const { dc, ctx } = pair;
    ctx.save();
    ctx.globalCompositeOperation = "xor";
    ctx.fillStyle = MASK_BRUSH_COLOR;
    ctx.fillRect(0, 0, dc.width, dc.height);
    ctx.restore();
  }, [getCtx, pushUndoSnapshot]);

  const paintSegment = useCallback(
    (from: { x: number; y: number }, to: { x: number; y: number }) => {
      const pair = getCtx();
      if (!pair) return;
      const { dc, ctx } = pair;

      const diameter = Math.max(2, brushRadius * dc.width);
      ctx.save();
      ctx.globalCompositeOperation = tool === "eraser" ? "destination-out" : "source-over";
      ctx.strokeStyle = MASK_BRUSH_COLOR;
      ctx.fillStyle = MASK_BRUSH_COLOR;
      ctx.lineWidth = diameter;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      const x1 = from.x * dc.width;
      const y1 = from.y * dc.height;
      const x2 = to.x * dc.width;
      const y2 = to.y * dc.height;

      if (Math.hypot(x2 - x1, y2 - y1) < 0.5) {
        ctx.beginPath();
        ctx.arc(x1, y1, diameter / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      }
      ctx.restore();
    },
    [brushRadius, getCtx, tool],
  );

  const exportMaskBlob = useCallback((): Promise<Blob | null> => {
    return new Promise((resolve) => {
      const dc = displayCanvasRef.current;
      if (!dc || dc.width === 0 || dc.height === 0) return resolve(null);
      const exportCv = document.createElement("canvas");
      exportCv.width = dc.width;
      exportCv.height = dc.height;
      const ctx = exportCv.getContext("2d");
      if (!ctx) return resolve(null);
      // Convert painted mask strokes -> crisp white (#ffffff) over solid black (#000000)
      ctx.drawImage(dc, 0, 0);
      ctx.globalCompositeOperation = "source-in";
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, exportCv.width, exportCv.height);
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, exportCv.width, exportCv.height);
      exportCv.toBlob((blob) => resolve(blob), "image/png");
    });
  }, [displayCanvasRef]);

  void historyVersion;
  return {
    ready,
    loadError,
    sourceImgRef,
    canUndo: undoStackRef.current.length > 0,
    canRedo: redoStackRef.current.length > 0,
    pushUndoSnapshot,
    undo,
    redo,
    clear,
    invert,
    paintSegment,
    exportMaskBlob,
  };
}
