import { useCallback, useMemo, useRef, useState } from "react";
import {
  buildSegmentGroupsFromPrompts,
  type GalleryAsset,
  type ImageCutoutParams,
  type ImageCutoutResponse,
  type ImageSegmentParams,
  type ImageSegmentResponse,
  type SegmentBoxPrompt,
  type SegmentMaskScope,
  type SegmentPointPrompt,
} from "./useImageApi";

export interface SmartSessionSnapshot {
  baseMask: ImageData | null;
  points: SegmentPointPrompt[];
  boxes: SegmentBoxPrompt[];
}

export interface SelectionImageSource {
  assetId?: string;
  imageDataUrl?: string;
}

interface UsePhotoEditorSelectionOptions {
  source: SelectionImageSource | null;
  cutoutApi: (params: ImageCutoutParams) => Promise<ImageCutoutResponse>;
  segmentApi: (params: ImageSegmentParams) => Promise<ImageSegmentResponse>;
  captureCurrentMask: () => ImageData | null;
  pushUndoSnapshot: (meta?: SmartSessionSnapshot | null) => void;
  applyMaskDataUrl: (dataUrl: string, pushUndo?: boolean) => Promise<boolean>;
  compositeSmartSession: (
    baseMask: ImageData | null,
    includeMaskUrl: string | null,
    excludeMaskUrl: string | null,
  ) => Promise<boolean>;
  restoreMaskImageData: (imgData: ImageData | null) => boolean;
  exportMaskBlob: () => Promise<Blob | null>;
  onMaskChanged: (hasMask: boolean) => void;
}

export function usePhotoEditorSelection({
  source,
  cutoutApi,
  segmentApi,
  captureCurrentMask,
  pushUndoSnapshot,
  applyMaskDataUrl,
  compositeSmartSession,
  restoreMaskImageData,
  exportMaskBlob,
  onMaskChanged,
}: UsePhotoEditorSelectionOptions) {
  const [smartPoints, setSmartPoints] = useState<SegmentPointPrompt[]>([]);
  const [smartBoxes, setSmartBoxes] = useState<SegmentBoxPrompt[]>([]);
  const [smartScope, setSmartScope] = useState<SegmentMaskScope>("whole");
  const [smartLoading, setSmartLoading] = useState(false);
  const [autoSubjectLoading, setAutoSubjectLoading] = useState(false);
  const [cutoutResult, setCutoutResult] = useState<GalleryAsset | null>(null);
  const [cutoutTimingMs, setCutoutTimingMs] = useState<number | null>(null);
  const [cutoutRunning, setCutoutRunning] = useState(false);
  const [cropToSubject, setCropToSubject] = useState(false);
  const [refineForeground, setRefineForeground] = useState(true);
  const [edgeOffsetPx, setEdgeOffsetPx] = useState(0);
  const [edgeFeatherPx, setEdgeFeatherPx] = useState(0);
  const [selectionError, setSelectionError] = useState<string | null>(null);

  // Holds the frozen pre-session raw mask so adding/removing pins or excludes always recomputes cleanly
  const sessionBaseMaskRef = useRef<ImageData | null>(null);
  const sessionActiveRef = useRef(false);
  const pointsRef = useRef<SegmentPointPrompt[]>([]);
  const boxesRef = useRef<SegmentBoxPrompt[]>([]);
  pointsRef.current = smartPoints;
  boxesRef.current = smartBoxes;

  const getCurrentSessionSnapshot = useCallback((): SmartSessionSnapshot | null => {
    if (!sessionActiveRef.current && pointsRef.current.length === 0 && boxesRef.current.length === 0) {
      return null;
    }
    return {
      baseMask: sessionBaseMaskRef.current,
      points: [...pointsRef.current],
      boxes: [...boxesRef.current],
    };
  }, []);

  const restoreSessionSnapshot = useCallback(
    (snap: SmartSessionSnapshot | null, hasMaskPixels: boolean) => {
      if (snap && (snap.points.length > 0 || snap.boxes.length > 0)) {
        sessionActiveRef.current = true;
        sessionBaseMaskRef.current = snap.baseMask;
        setSmartPoints(snap.points);
        setSmartBoxes(snap.boxes);
      } else {
        sessionActiveRef.current = false;
        sessionBaseMaskRef.current = null;
        setSmartPoints([]);
        setSmartBoxes([]);
      }
      onMaskChanged(hasMaskPixels);
    },
    [onMaskChanged],
  );

  const ensureSessionBase = useCallback((): ImageData | null => {
    if (!sessionActiveRef.current) {
      sessionBaseMaskRef.current = captureCurrentMask();
      sessionActiveRef.current = true;
    }
    return sessionBaseMaskRef.current;
  }, [captureCurrentMask]);

  const hasSource = Boolean(source?.assetId || source?.imageDataUrl);
  const sourcePayload = useMemo(
    () =>
      source?.assetId
        ? { assetId: source.assetId }
        : source?.imageDataUrl
          ? { image: source.imageDataUrl }
          : null,
    [source?.assetId, source?.imageDataUrl],
  );

  const recomputeOverBase = useCallback(
    async (
      baseMask: ImageData | null,
      nextPoints: SegmentPointPrompt[],
      nextBoxes: SegmentBoxPrompt[],
    ) => {
      if (!sourcePayload) return;
      const groups = buildSegmentGroupsFromPrompts(nextPoints, nextBoxes);
      if (groups.length === 0) {
        const hasAny = restoreMaskImageData(baseMask);
        sessionActiveRef.current = false;
        sessionBaseMaskRef.current = null;
        onMaskChanged(hasAny);
        return;
      }
      setSmartLoading(true);
      setSelectionError(null);
      try {
        const res = await segmentApi({ ...sourcePayload, groups });
        const hasAny = await compositeSmartSession(
          baseMask,
          res.maskDataUrl || null,
          res.excludeMaskDataUrl || null,
        );
        onMaskChanged(hasAny);
      } catch (err) {
        setSelectionError(err instanceof Error ? err.message : "Smart selection failed.");
      } finally {
        setSmartLoading(false);
      }
    },
    [compositeSmartSession, onMaskChanged, restoreMaskImageData, segmentApi, sourcePayload],
  );

  const addPin = useCallback(
    async (x: number, y: number, label: 0 | 1) => {
      if (!hasSource || smartLoading) return;
      pushUndoSnapshot(getCurrentSessionSnapshot());
      const baseMask = ensureSessionBase();
      const id = `pin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const nextPoints: SegmentPointPrompt[] = [
        ...pointsRef.current,
        { id, x, y, label, scope: smartScope },
      ];
      setSmartPoints(nextPoints);
      await recomputeOverBase(baseMask, nextPoints, boxesRef.current);
    },
    [ensureSessionBase, getCurrentSessionSnapshot, hasSource, pushUndoSnapshot, recomputeOverBase, smartLoading, smartScope],
  );

  const removePinAt = useCallback(
    async (index: number) => {
      if (smartLoading || index < 0 || index >= pointsRef.current.length) return;
      pushUndoSnapshot(getCurrentSessionSnapshot());
      const baseMask = sessionBaseMaskRef.current;
      const nextPoints = pointsRef.current.filter((_, i) => i !== index);
      setSmartPoints(nextPoints);
      await recomputeOverBase(baseMask, nextPoints, boxesRef.current);
    },
    [getCurrentSessionSnapshot, pushUndoSnapshot, recomputeOverBase, smartLoading],
  );

  const addBox = useCallback(
    async (box: { x: number; y: number; w: number; h: number; exclude: boolean }) => {
      if (!hasSource || smartLoading) return;
      pushUndoSnapshot(getCurrentSessionSnapshot());
      const baseMask = ensureSessionBase();
      const id = `box-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const nextBoxes: SegmentBoxPrompt[] = [...boxesRef.current, { id, ...box }];
      setSmartBoxes(nextBoxes);
      await recomputeOverBase(baseMask, pointsRef.current, nextBoxes);
    },
    [ensureSessionBase, getCurrentSessionSnapshot, hasSource, pushUndoSnapshot, recomputeOverBase, smartLoading],
  );

  const removeBox = useCallback(
    async (id: string) => {
      if (smartLoading) return;
      pushUndoSnapshot(getCurrentSessionSnapshot());
      const baseMask = sessionBaseMaskRef.current;
      const nextBoxes = boxesRef.current.filter((b) => b.id !== id);
      setSmartBoxes(nextBoxes);
      await recomputeOverBase(baseMask, pointsRef.current, nextBoxes);
    },
    [getCurrentSessionSnapshot, pushUndoSnapshot, recomputeOverBase, smartLoading],
  );

  // Bakes active Smart Select pins into the raw selection (undoable via Ctrl+Z!)
  const applyAndBakePrompts = useCallback(
    (pushUndo = true) => {
      if (!sessionActiveRef.current && pointsRef.current.length === 0 && boxesRef.current.length === 0) {
        return;
      }
      if (pushUndo) {
        pushUndoSnapshot(getCurrentSessionSnapshot());
      }
      sessionActiveRef.current = false;
      sessionBaseMaskRef.current = null;
      setSmartPoints([]);
      setSmartBoxes([]);
    },
    [getCurrentSessionSnapshot, pushUndoSnapshot],
  );

  const runAutoSubject = useCallback(async () => {
    if (!sourcePayload || autoSubjectLoading || cutoutRunning) return;
    setAutoSubjectLoading(true);
    setSelectionError(null);
    try {
      const res = await cutoutApi({ ...sourcePayload, maskOnly: true });
      if (!res.maskDataUrl) throw new Error("Auto subject did not return a mask.");
      pushUndoSnapshot(getCurrentSessionSnapshot());
      sessionActiveRef.current = false;
      sessionBaseMaskRef.current = null;
      setSmartPoints([]);
      setSmartBoxes([]);
      const hasAny = await applyMaskDataUrl(res.maskDataUrl, false);
      onMaskChanged(hasAny);
    } catch (err) {
      setSelectionError(err instanceof Error ? err.message : "Auto subject detection failed.");
    } finally {
      setAutoSubjectLoading(false);
    }
  }, [applyMaskDataUrl, autoSubjectLoading, cutoutApi, cutoutRunning, getCurrentSessionSnapshot, onMaskChanged, pushUndoSnapshot, sourcePayload]);

  const runCutoutExtract = useCallback(
    async (hasMask: boolean): Promise<string | null> => {
      if (!sourcePayload || cutoutRunning) return null;
      setCutoutRunning(true);
      setSelectionError(null);
      try {
        let maskDataUrl: string | undefined;
        if (hasMask) {
          const blob = await exportMaskBlob();
          if (blob) {
            maskDataUrl = await new Promise<string>((resolve) => {
              const reader = new FileReader();
              reader.onloadend = () => resolve(String(reader.result || ""));
              reader.readAsDataURL(blob);
            });
          }
        }
        const res = await cutoutApi({
          ...sourcePayload,
          ...(maskDataUrl ? { mask: maskDataUrl } : {}),
          cropToSubject,
          refineForeground,
          edgeOffsetPx,
          edgeFeatherPx,
        });
        if (!res.asset) throw new Error("Cutout did not return an image asset.");
        setCutoutResult(res.asset);
        const totalMs =
          typeof res.timings_ms?.infer_ms === "number"
            ? res.timings_ms.infer_ms + (res.timings_ms.post_ms ?? 0)
            : null;
        setCutoutTimingMs(totalMs);
        return maskDataUrl ?? null;
      } catch (err) {
        setSelectionError(err instanceof Error ? err.message : "Subject cutout failed.");
        return null;
      } finally {
        setCutoutRunning(false);
      }
    },
    [cropToSubject, cutoutApi, cutoutRunning, edgeFeatherPx, edgeOffsetPx, exportMaskBlob, refineForeground, sourcePayload],
  );

  const resetAll = useCallback(() => {
    sessionActiveRef.current = false;
    sessionBaseMaskRef.current = null;
    setSmartPoints([]);
    setSmartBoxes([]);
    setCutoutResult(null);
    setCutoutTimingMs(null);
    setSelectionError(null);
  }, []);

  const clearCutoutResult = useCallback(() => {
    setCutoutResult(null);
    setCutoutTimingMs(null);
    setSelectionError(null);
  }, []);

  return {
    smartPoints,
    smartBoxes,
    smartScope,
    smartLoading,
    autoSubjectLoading,
    cutoutResult,
    cutoutTimingMs,
    cutoutRunning,
    cropToSubject,
    refineForeground,
    edgeOffsetPx,
    edgeFeatherPx,
    selectionError,
    setSmartScope,
    setCropToSubject,
    setRefineForeground,
    setEdgeOffsetPx,
    setEdgeFeatherPx,
    getCurrentSessionSnapshot,
    restoreSessionSnapshot,
    addPin,
    removePinAt,
    addBox,
    removeBox,
    applyAndBakePrompts,
    runAutoSubject,
    runCutoutExtract,
    resetAll,
    clearCutoutResult,
  };
}
