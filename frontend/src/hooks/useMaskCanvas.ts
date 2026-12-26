import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MASK_BRUSH_COLOR } from "../components/images/maskUtils";

export type MaskToolMode = "brush" | "eraser" | "lasso" | "smart_select" | "pan";

const MAX_UNDO_STEPS = 30;
const MAX_MASK_WORK_DIM = 1536;

// RGB for MASK_BRUSH_COLOR (#4d9fff)
const BRUSH_R = 77;
const BRUSH_G = 159;
const BRUSH_B = 255;

interface HistoryEntry<TMeta> {
  imageData: ImageData;
  meta: TMeta | null;
}

interface UseMaskCanvasOptions<TMeta = unknown> {
  open: boolean;
  sourceUrl: string;
  width: number;
  height: number;
  initialMaskDataUrl?: string | null;
  brushRadius: number;
  tool: MaskToolMode;
  displayCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  onReadyDims: (natW: number, natH: number) => void;
  getHistoryMeta?: () => TMeta | null;
  onRestoreHistoryMeta?: (meta: TMeta | null, hasMaskPixels: boolean) => void;
}

function loadMaskAlphaPlane(dataUrl: string, w: number, h: number): Promise<Uint8ClampedArray | null> {
  return new Promise((resolve) => {
    if (!dataUrl) return resolve(null);
    const img = new Image();
    img.onload = () => {
      const tmp = document.createElement("canvas");
      tmp.width = w;
      tmp.height = h;
      const tctx = tmp.getContext("2d", { willReadFrequently: true });
      if (!tctx) return resolve(null);
      tctx.drawImage(img, 0, 0, w, h);
      const raw = tctx.getImageData(0, 0, w, h).data;
      const out = new Uint8ClampedArray(w * h);
      for (let i = 0, p = 0; i < raw.length; i += 4, p++) {
        out[p] = raw[i] >= 4 ? raw[i] : 0;
      }
      resolve(out);
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function checkImageDataHasAlpha(img: ImageData): boolean {
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] >= 4) return true;
  }
  return false;
}

/**
 * Lightweight direct-paint mask canvas hook with a unified Undo/Redo stack that
 * snapshots both raw mask pixels and optional caller metadata (e.g. Smart Select pins/boxes).
 */
export function useMaskCanvas<TMeta = unknown>({
  open,
  sourceUrl,
  width,
  height,
  initialMaskDataUrl = null,
  brushRadius,
  tool,
  displayCanvasRef,
  onReadyDims,
  getHistoryMeta,
  onRestoreHistoryMeta,
}: UseMaskCanvasOptions<TMeta>) {
  const sourceImgRef = useRef<HTMLImageElement | null>(null);
  const undoStackRef = useRef<Array<HistoryEntry<TMeta>>>([]);
  const redoStackRef = useRef<Array<HistoryEntry<TMeta>>>([]);
  const ctxRef = useRef<CanvasRenderingContext2D | null>(null);
  const getMetaRef = useRef(getHistoryMeta);
  const restoreMetaRef = useRef(onRestoreHistoryMeta);
  getMetaRef.current = getHistoryMeta;
  restoreMetaRef.current = onRestoreHistoryMeta;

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
        loadMaskAlphaPlane(initialMaskDataUrl, workW, workH)
          .then((plane) => {
            if (cancelled) return;
            if (plane) {
              const out = pair.ctx.createImageData(workW, workH);
              const dst = out.data;
              for (let p = 0, i = 0; p < plane.length; p++, i += 4) {
                const a = plane[p];
                if (a >= 4) {
                  dst[i] = BRUSH_R;
                  dst[i + 1] = BRUSH_G;
                  dst[i + 2] = BRUSH_B;
                  dst[i + 3] = a;
                }
              }
              pair.ctx.putImageData(out, 0, 0);
            }
            finish();
          })
          .catch(finish);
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

  const captureCurrentMask = useCallback((): ImageData | null => {
    const pair = getCtx();
    if (!pair || pair.dc.width === 0 || pair.dc.height === 0) return null;
    return pair.ctx.getImageData(0, 0, pair.dc.width, pair.dc.height);
  }, [getCtx]);

  const pushUndoSnapshot = useCallback(
    (explicitMeta?: TMeta | null) => {
      const pair = getCtx();
      if (!pair) return;
      const snap = pair.ctx.getImageData(0, 0, pair.dc.width, pair.dc.height);
      const meta = explicitMeta !== undefined ? explicitMeta : (getMetaRef.current?.() ?? null);
      undoStackRef.current = [...undoStackRef.current.slice(-(MAX_UNDO_STEPS - 1)), { imageData: snap, meta }];
      redoStackRef.current = [];
      syncHistory();
    },
    [getCtx, syncHistory],
  );

  const undo = useCallback(
    (discardRedo = false) => {
      const pair = getCtx();
      const stack = undoStackRef.current;
      if (!pair || stack.length === 0) return;
      if (!discardRedo) {
        const cur = pair.ctx.getImageData(0, 0, pair.dc.width, pair.dc.height);
        const curMeta = getMetaRef.current?.() ?? null;
        redoStackRef.current = [...redoStackRef.current.slice(-(MAX_UNDO_STEPS - 1)), { imageData: cur, meta: curMeta }];
      }
      const prev = stack[stack.length - 1];
      undoStackRef.current = stack.slice(0, -1);
      pair.ctx.putImageData(prev.imageData, 0, 0);
      restoreMetaRef.current?.(prev.meta, checkImageDataHasAlpha(prev.imageData));
      syncHistory();
    },
    [getCtx, syncHistory],
  );

  const redo = useCallback(() => {
    const pair = getCtx();
    const stack = redoStackRef.current;
    if (!pair || stack.length === 0) return;
    const cur = pair.ctx.getImageData(0, 0, pair.dc.width, pair.dc.height);
    const curMeta = getMetaRef.current?.() ?? null;
    undoStackRef.current = [...undoStackRef.current.slice(-(MAX_UNDO_STEPS - 1)), { imageData: cur, meta: curMeta }];
    const next = stack[stack.length - 1];
    redoStackRef.current = stack.slice(0, -1);
    pair.ctx.putImageData(next.imageData, 0, 0);
    restoreMetaRef.current?.(next.meta, checkImageDataHasAlpha(next.imageData));
    syncHistory();
  }, [getCtx, syncHistory]);

  const clear = useCallback(
    (pushUndo = true) => {
      const pair = getCtx();
      if (!pair) return;
      if (pushUndo) pushUndoSnapshot();
      pair.ctx.clearRect(0, 0, pair.dc.width, pair.dc.height);
    },
    [getCtx, pushUndoSnapshot],
  );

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

  const applyLassoPolygon = useCallback(
    (points: Array<{ x: number; y: number }>, mode: "add" | "subtract") => {
      if (points.length < 3) return;
      const pair = getCtx();
      if (!pair) return;
      const { dc, ctx } = pair;
      pushUndoSnapshot();
      ctx.save();
      ctx.globalCompositeOperation = mode === "subtract" ? "destination-out" : "source-over";
      ctx.fillStyle = MASK_BRUSH_COLOR;
      ctx.beginPath();
      ctx.moveTo(points[0].x * dc.width, points[0].y * dc.height);
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(points[i].x * dc.width, points[i].y * dc.height);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    },
    [getCtx, pushUndoSnapshot],
  );

  const applyMaskFromDataUrl = useCallback(
    async (maskDataUrl: string, pushUndo = true): Promise<boolean> => {
      const pair = getCtx();
      if (!pair || pair.dc.width === 0 || pair.dc.height === 0) return false;
      const plane = await loadMaskAlphaPlane(maskDataUrl, pair.dc.width, pair.dc.height);
      if (!plane) return false;
      if (pushUndo) pushUndoSnapshot();
      const out = pair.ctx.createImageData(pair.dc.width, pair.dc.height);
      const dst = out.data;
      let any = false;
      for (let p = 0, i = 0; p < plane.length; p++, i += 4) {
        const a = plane[p];
        if (a >= 4) {
          any = true;
          dst[i] = BRUSH_R;
          dst[i + 1] = BRUSH_G;
          dst[i + 2] = BRUSH_B;
          dst[i + 3] = a;
        }
      }
      pair.ctx.putImageData(out, 0, 0);
      return any;
    },
    [getCtx, pushUndoSnapshot],
  );

  const compositeSmartSession = useCallback(
    async (
      baseMask: ImageData | null,
      includeMaskUrl: string | null,
      excludeMaskUrl: string | null,
    ): Promise<boolean> => {
      const pair = getCtx();
      if (!pair || pair.dc.width === 0 || pair.dc.height === 0) return false;
      const w = pair.dc.width;
      const h = pair.dc.height;
      const [incPlane, excPlane] = await Promise.all([
        includeMaskUrl ? loadMaskAlphaPlane(includeMaskUrl, w, h) : Promise.resolve(null),
        excludeMaskUrl ? loadMaskAlphaPlane(excludeMaskUrl, w, h) : Promise.resolve(null),
      ]);
      const baseData = baseMask && baseMask.width === w && baseMask.height === h ? baseMask.data : null;
      const out = pair.ctx.createImageData(w, h);
      const dst = out.data;
      let any = false;
      const total = w * h;
      for (let p = 0, i = 0; p < total; p++, i += 4) {
        const bA = baseData ? baseData[i + 3] : 0;
        const iA = incPlane ? incPlane[p] : 0;
        const eA = excPlane ? excPlane[p] : 0;
        let combined = bA > iA ? bA : iA;
        if (eA > 0 && combined > 0) {
          combined = Math.round(combined * (1 - eA / 255));
        }
        if (combined >= 4) {
          any = true;
          dst[i] = BRUSH_R;
          dst[i + 1] = BRUSH_G;
          dst[i + 2] = BRUSH_B;
          dst[i + 3] = combined;
        }
      }
      pair.ctx.putImageData(out, 0, 0);
      return any;
    },
    [getCtx],
  );

  const restoreMaskImageData = useCallback(
    (imgData: ImageData | null): boolean => {
      const pair = getCtx();
      if (!pair) return false;
      if (!imgData) {
        pair.ctx.clearRect(0, 0, pair.dc.width, pair.dc.height);
        return false;
      }
      pair.ctx.putImageData(imgData, 0, 0);
      return checkImageDataHasAlpha(imgData);
    },
    [getCtx],
  );

  const exportMaskBlob = useCallback((): Promise<Blob | null> => {
    return new Promise((resolve) => {
      const pair = getCtx();
      if (!pair || pair.dc.width === 0 || pair.dc.height === 0) return resolve(null);
      const { dc, ctx: srcCtx } = pair;
      const exportCv = document.createElement("canvas");
      exportCv.width = dc.width;
      exportCv.height = dc.height;
      const ctx = exportCv.getContext("2d");
      if (!ctx) return resolve(null);
      const srcData = srcCtx.getImageData(0, 0, dc.width, dc.height).data;
      const outImg = ctx.createImageData(dc.width, dc.height);
      const dst = outImg.data;
      for (let i = 0; i < srcData.length; i += 4) {
        const a = srcData[i + 3];
        dst[i] = a;
        dst[i + 1] = a;
        dst[i + 2] = a;
        dst[i + 3] = 255;
      }
      ctx.putImageData(outImg, 0, 0);
      exportCv.toBlob((blob) => resolve(blob), "image/png");
    });
  }, [getCtx]);

  const canUndo = undoStackRef.current.length > 0;
  const canRedo = redoStackRef.current.length > 0;
  void historyVersion;

  return useMemo(
    () => ({
      ready,
      loadError,
      sourceImgRef,
      canUndo,
      canRedo,
      captureCurrentMask,
      pushUndoSnapshot,
      undo,
      redo,
      clear,
      invert,
      paintSegment,
      applyLassoPolygon,
      applyMaskFromDataUrl,
      compositeSmartSession,
      restoreMaskImageData,
      exportMaskBlob,
    }),
    [
      ready,
      loadError,
      canUndo,
      canRedo,
      captureCurrentMask,
      pushUndoSnapshot,
      undo,
      redo,
      clear,
      invert,
      paintSegment,
      applyLassoPolygon,
      applyMaskFromDataUrl,
      compositeSmartSession,
      restoreMaskImageData,
      exportMaskBlob,
    ],
  );
}
