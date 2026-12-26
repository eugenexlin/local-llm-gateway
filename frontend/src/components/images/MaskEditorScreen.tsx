import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Button,
  IconButton,
  Portal,
  Slider,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import BrushIcon from "@mui/icons-material/Brush";
import CheckIcon from "@mui/icons-material/Check";
import { useImageApi } from "../../hooks/useImageApi";
import { useImageCapabilities } from "../../hooks/useImageCapabilities";
import { useMaskCanvas, type MaskToolMode } from "../../hooks/useMaskCanvas";
import {
  usePhotoEditorSelection,
  type SmartSessionSnapshot,
} from "../../hooks/usePhotoEditorSelection";
import PhotoEditorCanvasStage, {
  EDITOR_ZOOM_MAX,
  EDITOR_ZOOM_MIN,
} from "./PhotoEditorCanvasStage";
import PhotoEditorSmartStrip, {
  type SelectionPolarity,
} from "./PhotoEditorSmartStrip";
import { PhotoEditorBrushToolbar } from "./PhotoEditorToolbar";

export interface MaskEditorScreenProps {
  open: boolean;
  /** When true (e.g. opened from ChatInput), renders in a top-level Portal overlay. Default false renders in-flow inside MainLayout alongside the left sidebar, matching PhotoEditorPage. */
  overlay?: boolean;
  sourceUrl: string;
  sourceAssetId?: string;
  sourceDataUrl?: string;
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

const MaskEditorScreen: React.FC<MaskEditorScreenProps> = ({
  open,
  overlay = false,
  sourceUrl,
  sourceAssetId,
  sourceDataUrl,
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
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const api = useImageApi();
  const { capabilities } = useImageCapabilities(api.getCapabilities, open);

  const [brushMode, setBrushMode] = useState<MaskToolMode>("brush");
  const [polarity, setPolarity] = useState<SelectionPolarity>("add");
  const [brushRadius, setBrushRadius] = useState(0.06);
  const [dilatePx, setDilatePx] = useState(dilateInit);
  const [featherPx, setFeatherPx] = useState(featherInit);
  const [previewMaskOnly, setPreviewMaskOnly] = useState(false);
  const [hasStrokes, setHasStrokes] = useState(Boolean(initialMaskDataUrl));
  const [fitDims, setFitDims] = useState({ w: 400, h: 400 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  const getHistoryMetaRef = useRef<() => SmartSessionSnapshot | null>(() => null);
  const restoreHistoryMetaRef = useRef<
    (snap: SmartSessionSnapshot | null, hasMaskPixels: boolean) => void
  >(() => {});
  const noopReadyDims = useCallback(() => {}, []);

  const canvas = useMaskCanvas<SmartSessionSnapshot>({
    open,
    sourceUrl,
    width,
    height,
    initialMaskDataUrl,
    brushRadius,
    tool: brushMode,
    displayCanvasRef,
    onReadyDims: noopReadyDims,
    getHistoryMeta: () => getHistoryMetaRef.current(),
    onRestoreHistoryMeta: (snap, hasPixels) => restoreHistoryMetaRef.current(snap, hasPixels),
  });

  const selectionSource = useMemo(
    () =>
      sourceAssetId || sourceDataUrl
        ? { assetId: sourceAssetId, imageDataUrl: sourceDataUrl }
        : null,
    [sourceAssetId, sourceDataUrl],
  );

  const selection = usePhotoEditorSelection({
    source: selectionSource,
    cutoutApi: api.cutout,
    segmentApi: api.segment,
    captureCurrentMask: canvas.captureCurrentMask,
    pushUndoSnapshot: canvas.pushUndoSnapshot,
    applyMaskDataUrl: canvas.applyMaskFromDataUrl,
    compositeSmartSession: canvas.compositeSmartSession,
    restoreMaskImageData: canvas.restoreMaskImageData,
    exportMaskBlob: canvas.exportMaskBlob,
    onMaskChanged: setHasStrokes,
  });
  getHistoryMetaRef.current = selection.getCurrentSessionSnapshot;
  restoreHistoryMetaRef.current = selection.restoreSessionSnapshot;
  const { resetAll: resetSelectionAll } = selection;

  useEffect(() => {
    if (!open) return;
    setDilatePx(dilateInit);
    setFeatherPx(featherInit);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setPreviewMaskOnly(false);
    setHasStrokes(Boolean(initialMaskDataUrl));
    resetSelectionAll();
  }, [open, dilateInit, featherInit, initialMaskDataUrl, resetSelectionAll]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onCancel]);

  const handleComputeFitDims = useCallback((w: number, h: number) => {
    setFitDims({ w, h });
  }, []);

  const handleBrushModeChange = (mode: MaskToolMode) => {
    if (mode === "brush" || mode === "eraser" || mode === "lasso") {
      selection.applyAndBakePrompts(true);
    }
    setBrushMode(mode);
    if (mode === "lasso") {
      setPolarity(hasStrokes ? "subtract" : "add");
    } else if (mode === "smart_select") {
      setPolarity("add");
    }
  };

  const handleExport = async () => {
    const blob = await canvas.exportMaskBlob();
    if (blob) onExport(blob, { maskDilatePx: dilatePx, maskFeatherPx: featherPx });
  };

  if (!open) return null;

  const busy = selection.smartLoading || selection.autoSubjectLoading;

  const content = (
    <Box
      role="region"
      aria-label="Reference Mask Editor"
      sx={{
        ...(overlay
          ? {
              position: "fixed",
              inset: 0,
              zIndex: 1350,
              width: "100vw",
            }
          : {
              width: "100%",
            }),
        height: "100dvh",
        display: "flex",
        flexDirection: "column",
        bgcolor: "background.paper",
        overflow: "hidden",
      }}
    >
      {/* Top header matching PhotoEditorHeaderBar */}
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          px: 2,
          py: 1,
          borderBottom: "1px solid",
          borderColor: "divider",
          flexShrink: 0,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
          <Tooltip title="Back to reference settings (Esc)">
            <IconButton size="small" onClick={onCancel} aria-label="Back">
              <ArrowBackIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <BrushIcon color="primary" fontSize="small" />
          <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
            Reference Mask
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {width}x{height}
          </Typography>
        </Box>

        <Typography variant="caption" color="text.secondary" sx={{ display: { xs: "none", md: "block" } }}>
          Blue = regenerate · Unpainted = preserve original
        </Typography>

        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Button size="small" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            size="small"
            variant="contained"
            color="primary"
            startIcon={<CheckIcon fontSize="small" />}
            disabled={!canvas.ready || busy}
            onClick={() => void handleExport()}
            sx={{ fontWeight: 600 }}
          >
            Apply Mask
          </Button>
        </Box>
      </Box>

      {/* Identical unified toolbar + Smart Select / Lasso strip */}
      <PhotoEditorBrushToolbar
        isMobile={isMobile}
        brushMode={brushMode}
        brushRadius={brushRadius}
        zoom={zoom}
        canUndo={canvas.canUndo}
        canRedo={canvas.canRedo}
        autoSubjectLoading={selection.autoSubjectLoading}
        previewMaskOnly={previewMaskOnly}
        capabilities={capabilities}
        onBrushModeChange={handleBrushModeChange}
        onBrushRadiusChange={setBrushRadius}
        onAutoSelectSubject={() => void selection.runAutoSubject()}
        onInvert={() => {
          selection.applyAndBakePrompts(false);
          canvas.invert();
          setHasStrokes(true);
        }}
        onTogglePreviewMask={() => setPreviewMaskOnly((v) => !v)}
        onUndo={() => canvas.undo()}
        onRedo={canvas.redo}
        onClear={() => {
          canvas.clear(true);
          selection.applyAndBakePrompts(false);
          setHasStrokes(false);
        }}
        onZoomOut={() => setZoom((z) => Math.max(EDITOR_ZOOM_MIN, z - 0.35))}
        onZoomIn={() => setZoom((z) => Math.min(EDITOR_ZOOM_MAX, z + 0.35))}
        onFitToView={() => {
          setZoom(1);
          setPan({ x: 0, y: 0 });
        }}
      />

      <PhotoEditorSmartStrip
        brushMode={brushMode}
        polarity={polarity}
        smartScope={selection.smartScope}
        promptCount={selection.smartPoints.length + selection.smartBoxes.length}
        smartLoading={selection.smartLoading}
        onPolarityChange={setPolarity}
        onSmartScopeChange={selection.setSmartScope}
        onApplyPrompts={() => selection.applyAndBakePrompts(true)}
      />

      <PhotoEditorCanvasStage
        sourceUrl={sourceUrl}
        assetWidth={width}
        assetHeight={height}
        brushMode={brushMode}
        brushRadius={brushRadius}
        polarity={polarity}
        previewMaskOnly={previewMaskOnly}
        zoom={zoom}
        pan={pan}
        disabled={busy}
        displayCanvasRef={displayCanvasRef}
        canvas={canvas}
        fitDims={fitDims}
        onComputeFitDims={handleComputeFitDims}
        onZoomChange={setZoom}
        onPanChange={setPan}
        onBrushRadiusChange={setBrushRadius}
        onStrokePainted={() => setHasStrokes(true)}
        smartPoints={selection.smartPoints}
        smartBoxes={selection.smartBoxes}
        onSmartPinAdd={(x, y, label) => void selection.addPin(x, y, label)}
        onSmartPinRemove={(idx) => void selection.removePinAt(idx)}
        onSmartBoxAdd={(box) => void selection.addBox(box)}
        onSmartBoxRemove={(id) => void selection.removeBox(id)}
      />

      {/* Footer with generation-time Dilate & Feather post-process settings */}
      <Box
        sx={{
          px: 2,
          py: 1,
          borderTop: "1px solid",
          borderColor: "divider",
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 1.5,
          flexShrink: 0,
        }}
      >
        {selection.selectionError && (
          <Typography variant="caption" color="error.main" sx={{ width: "100%" }}>
            {selection.selectionError}
          </Typography>
        )}
        <Tooltip title="Applied on generation: expands the mask outward by N px before inpainting to avoid hard edges.">
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
            <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
              Generate expand {dilatePx}px
            </Typography>
            <Slider
              size="small"
              value={dilatePx}
              min={0}
              max={32}
              step={1}
              onChange={(_, v) => setDilatePx(v as number)}
              sx={{ width: isMobile ? 70 : 88 }}
            />
          </Box>
        </Tooltip>
        <Tooltip title="Applied on generation: softens the mask boundary by N px when blending the AI edit back onto the original.">
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
            <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
              Blend feather {featherPx}px
            </Typography>
            <Slider
              size="small"
              value={featherPx}
              min={0}
              max={64}
              step={1}
              onChange={(_, v) => setFeatherPx(v as number)}
              sx={{ width: isMobile ? 70 : 88 }}
            />
          </Box>
        </Tooltip>
        <Typography variant="caption" color="text.secondary" sx={{ ml: "auto", display: { xs: "none", sm: "block" } }}>
          Scroll to zoom · Space + drag to pan · [ ] brush size
        </Typography>
      </Box>
    </Box>
  );

  return overlay ? <Portal>{content}</Portal> : content;
};

export default MaskEditorScreen;
