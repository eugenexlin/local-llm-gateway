import { useCallback, useEffect, useRef, useState } from "react";
import { MASK_BRUSH_COLOR } from "../components/images/maskUtils";

export type MaskToolMode = "brush" | "eraser" | "pan";

const MAX_UNDO_STEPS = 30;

interface UseMaskCanvasOptions {
  open: boolean;
  sourceUrl: string;
  width: number;
  height: number;
  initialMaskDataUrl?: string | null;
  previewMaskOnly: boolean;
  brushRadius: number;
  tool: MaskToolMode;
  displayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  onReadyDims: (natW: number, natH: number) => void;
}

/**
 * Offscreen alpha-canvas engine for MaskEditorDialog.
 * Stores strokes on a transparent offscreen canvas so the source photo is never
 * obscured by opaque black, with GPU-fast tint compositing, accurate before-stroke
 * Undo/Redo, and FLUX.2 black/white PNG export at native source resolution.
 */
export function useMaskCanvas({
  open,
  sourceUrl,
  width,
  height,
  initialMaskDataUrl = null,
  previewMaskOnly,
  brushRadius,
  tool,
  displayCanvasRef,
  onReadyDims,
}: UseMaskCanvasOptions) {
  const alphaCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const tintCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sourceImgRef = useRef<HTMLImageElement | null>(null);
  const undoStackRef = useRef<ImageData[]>([]);
  const redoStackRef = useRef<ImageData[]>([]);

  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);

  const syncHistory = useCallback(() => setHistoryVersion((v) => v + 1), []);

  const renderDisplay = useCallback(() => {
    const dc = displayCanvasRef.current;
    const ac = alphaCanvasRef.current;
    const img = sourceImgRef.current;
    if (!dc || !ac || !img) return;
    const ctx = dc.getContext("2d");
    if (!ctx) return;

    const w = ac.width;
    const h = ac.height;
    if (dc.width !== w || dc.height !== h) {
      dc.width = w;
      dc.height = h;
    }
    ctx.clearRect(0, 0, w, h);

    if (previewMaskOnly) {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(ac, 0, 0, w, h);
      return;
    }

    ctx.drawImage(img, 0, 0, w, h);

    const tc = tintCanvasRef.current;
    if (tc) {
      if (tc.width !== w || tc.height !== h) {
        tc.width = w;
        tc.height = h;
      }
      const tctx = tc.getContext("2d");
      if (tctx) {
        tctx.globalCompositeOperation = "source-over";
        tctx.clearRect(0, 0, w, h);
        tctx.drawImage(ac, 0, 0, w, h);
        tctx.globalCompositeOperation = "source-in";
        tctx.fillStyle = MASK_BRUSH_COLOR;
        tctx.fillRect(0, 0, w, h);
        tctx.globalCompositeOperation = "source-over";

        ctx.save();
        ctx.globalAlpha = 0.54;
        ctx.drawImage(tc, 0, 0, w, h);
        ctx.restore();
      }
    }
  }, [displayCanvasRef, previewMaskOnly]);

  // Load source image & optional initial black/white mask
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

      const ac = document.createElement("canvas");
      ac.width = natW;
      ac.height = natH;
      alphaCanvasRef.current = ac;

      const tc = document.createElement("canvas");
      tc.width = natW;
      tc.height = natH;
      tintCanvasRef.current = tc;

      const finish = () => {
        if (cancelled) return;
        setReady(true);
        requestAnimationFrame(() => {
          onReadyDims(natW, natH);
          renderDisplay();
        });
      };

      if (initialMaskDataUrl) {
        const maskImg = new Image();
        maskImg.onload = () => {
          if (cancelled) return;
          const tmp = document.createElement("canvas");
          tmp.width = natW;
          tmp.height = natH;
          const tmpCtx = tmp.getContext("2d");
          const actx = ac.getContext("2d");
          if (tmpCtx && actx) {
            tmpCtx.drawImage(maskImg, 0, 0, natW, natH);
            const raw = tmpCtx.getImageData(0, 0, natW, natH);
            const out = actx.createImageData(natW, natH);
            for (let i = 0; i < raw.data.length; i += 4) {
              const isMasked = raw.data[i] > 127;
              out.data[i] = 255;
              out.data[i + 1] = 255;
              out.data[i + 2] = 255;
              out.data[i + 3] = isMasked ? 255 : 0;
            }
            actx.putImageData(out, 0, 0);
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
  }, [open, sourceUrl, width, height, initialMaskDataUrl, onReadyDims, renderDisplay, syncHistory]);

  useEffect(() => {
    if (ready) renderDisplay();
  }, [ready, previewMaskOnly, renderDisplay]);

  const pushUndoSnapshot = useCallback(() => {
    const ac = alphaCanvasRef.current;
    const ctx = ac?.getContext("2d");
    if (!ac || !ctx) return;
    const snap = ctx.getImageData(0, 0, ac.width, ac.height);
    undoStackRef.current = [...undoStackRef.current.slice(-(MAX_UNDO_STEPS - 1)), snap];
    redoStackRef.current = [];
    syncHistory();
  }, [syncHistory]);

  const undo = useCallback(
    (discardRedo = false) => {
      const ac = alphaCanvasRef.current;
      const ctx = ac?.getContext("2d");
      const stack = undoStackRef.current;
      if (!ac || !ctx || stack.length === 0) return;
      if (!discardRedo) {
        const cur = ctx.getImageData(0, 0, ac.width, ac.height);
        redoStackRef.current = [...redoStackRef.current.slice(-(MAX_UNDO_STEPS - 1)), cur];
      }
      const prev = stack[stack.length - 1];
      undoStackRef.current = stack.slice(0, -1);
      ctx.putImageData(prev, 0, 0);
      renderDisplay();
      syncHistory();
    },
    [renderDisplay, syncHistory],
  );

  const redo = useCallback(() => {
    const ac = alphaCanvasRef.current;
    const ctx = ac?.getContext("2d");
    const stack = redoStackRef.current;
    if (!ac || !ctx || stack.length === 0) return;
    const cur = ctx.getImageData(0, 0, ac.width, ac.height);
    undoStackRef.current = [...undoStackRef.current.slice(-(MAX_UNDO_STEPS - 1)), cur];
    const next = stack[stack.length - 1];
    redoStackRef.current = stack.slice(0, -1);
    ctx.putImageData(next, 0, 0);
    renderDisplay();
    syncHistory();
  }, [renderDisplay, syncHistory]);

  const clear = useCallback(() => {
    const ac = alphaCanvasRef.current;
    if (!ac) return;
    pushUndoSnapshot();
    ac.getContext("2d")?.clearRect(0, 0, ac.width, ac.height);
    renderDisplay();
  }, [pushUndoSnapshot, renderDisplay]);

  const invert = useCallback(() => {
    const ac = alphaCanvasRef.current;
    const ctx = ac?.getContext("2d");
    if (!ac || !ctx) return;
    pushUndoSnapshot();
    ctx.save();
    ctx.globalCompositeOperation = "xor";
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, ac.width, ac.height);
    ctx.restore();
    renderDisplay();
  }, [pushUndoSnapshot, renderDisplay]);

  const paintSegment = useCallback(
    (from: { x: number; y: number }, to: { x: number; y: number }) => {
      const ac = alphaCanvasRef.current;
      const ctx = ac?.getContext("2d");
      if (!ac || !ctx) return;

      const diameter = Math.max(2, brushRadius * ac.width);
      ctx.save();
      ctx.globalCompositeOperation = tool === "eraser" ? "destination-out" : "source-over";
      ctx.strokeStyle = "#ffffff";
      ctx.fillStyle = "#ffffff";
      ctx.lineWidth = diameter;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      const x1 = from.x * ac.width;
      const y1 = from.y * ac.height;
      const x2 = to.x * ac.width;
      const y2 = to.y * ac.height;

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
      renderDisplay();
    },
    [brushRadius, renderDisplay, tool],
  );

  const exportMaskBlob = useCallback((): Promise<Blob | null> => {
    return new Promise((resolve) => {
      const ac = alphaCanvasRef.current;
      if (!ac) return resolve(null);
      const exportCv = document.createElement("canvas");
      exportCv.width = ac.width;
      exportCv.height = ac.height;
      const ctx = exportCv.getContext("2d");
      if (!ctx) return resolve(null);
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, exportCv.width, exportCv.height);
      ctx.drawImage(ac, 0, 0);
      exportCv.toBlob((blob) => resolve(blob), "image/png");
    });
  }, []);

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
