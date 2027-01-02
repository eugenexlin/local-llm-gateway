import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Box, Button, CircularProgress, useMediaQuery, useTheme } from "@mui/material";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useServerContext } from "../context/ServerContext";
import { useFlexJobStatus } from "../hooks/useFlexJobStatus";
import { useImageApi, type GalleryAsset, type ImageJobSnapshot } from "../hooks/useImageApi";
import { useImageCapabilities } from "../hooks/useImageCapabilities";
import { useMaskCanvas, type MaskToolMode } from "../hooks/useMaskCanvas";
import {
  usePhotoEditorSelection,
  type SmartSessionSnapshot,
} from "../hooks/usePhotoEditorSelection";
import { useServerImageJobs } from "../hooks/useServerImageJobs";
import { resolveSteps } from "../utils/imageModelPresets";
import {
  modelSupportsInpaint,
  pickEditCapableModel,
  type CapableImageModel,
} from "../utils/imageModelCapabilities";
import BeforeAfterCompare from "../components/images/BeforeAfterCompare";
import PhotoEditorCanvasStage, {
  EDITOR_ZOOM_MAX,
  EDITOR_ZOOM_MIN,
} from "../components/images/PhotoEditorCanvasStage";
import PhotoEditorCutoutResultView from "../components/images/PhotoEditorCutoutResultView";
import PhotoEditorSmartStrip, {
  type SelectionPolarity,
} from "../components/images/PhotoEditorSmartStrip";
import {
  PhotoEditorBrushToolbar,
  PhotoEditorFooterControls,
  PhotoEditorHeaderBar,
  type PhotoEditorTool,
} from "../components/images/PhotoEditorToolbar";

function pickPreferredEditorModel(models: CapableImageModel[]): string {
  return pickEditCapableModel(models, { needsInpaint: true })?.name || models[0]?.name || "";
}

const PhotoEditorPage: React.FC = () => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const navigate = useNavigate();
  const location = useLocation();
  const { assetId } = useParams<{ assetId: string }>();

  const stateAsset = (location.state as { asset?: GalleryAsset } | null)?.asset ?? null;
  const { serverConfig } = useServerContext();
  const imageModels = useMemo(
    () => serverConfig.flatMap((s) => s.models).filter((m) => m.type === "image"),
    [serverConfig],
  );
  const api = useImageApi();
  const { getAsset } = api;
  const { capabilities } = useImageCapabilities(api.getCapabilities, true);

  const [asset, setAsset] = useState<GalleryAsset | null>(
    stateAsset && stateAsset.assetId === assetId ? stateAsset : null,
  );
  const [loadingAsset, setLoadingAsset] = useState(!asset);
  const [assetError, setAssetError] = useState<string | null>(null);
  const [resultAsset, setResultAsset] = useState<GalleryAsset | null>(null);
  const [cutoutResultOpen, setCutoutResultOpen] = useState(false);
  const [savedMaskDataUrl, setSavedMaskDataUrl] = useState<string | null>(null);
  const activeEditorJobIdRef = useRef<string | null>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [activeTool, setActiveTool] = useState<PhotoEditorTool>("erase");
  const [brushMode, setBrushMode] = useState<MaskToolMode>("brush");
  const [polarity, setPolarity] = useState<SelectionPolarity>("add");
  const [brushRadius, setBrushRadius] = useState(0.06);
  const [includeShadows, setIncludeShadows] = useState(true);
  const [showOptionalHint, setShowOptionalHint] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState(() => pickPreferredEditorModel(imageModels));
  const [hasStrokes, setHasStrokes] = useState(false);
  const [fitDims, setFitDims] = useState({ w: 400, h: 400 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  const handleJobCompleted = useCallback((job: ImageJobSnapshot) => {
    if (!activeEditorJobIdRef.current || job.jobId !== activeEditorJobIdRef.current) return;
    activeEditorJobIdRef.current = null;
    const produced = job.assets[job.assets.length - 1];
    if (produced) setResultAsset(produced);
  }, []);

  // Only track jobs explicitly started from this editor session so an unrelated
  // background generation in Image Studio never locks out the editor canvas.
  const serverJobs = useServerImageJobs({
    autoAttach: false,
    listJobs: api.listJobs,
    startJobApi: api.startJob,
    cancelServerJobApi: api.cancelServerJob,
    onJobCompleted: handleJobCompleted,
  });

  const flex = useFlexJobStatus({
    modelName: serverJobs.activeJob?.model || model,
    requestId: serverJobs.activeJob?.activeGatewayRequestId ?? null,
    active: serverJobs.generating,
  });

  const showingCanvas = Boolean(asset) && !resultAsset && !(activeTool === "cutout" && cutoutResultOpen);
  const noopReadyDims = useCallback(() => {}, []);
  const getHistoryMetaRef = useRef<() => SmartSessionSnapshot | null>(() => null);
  const restoreHistoryMetaRef = useRef<(snap: SmartSessionSnapshot | null, hasMaskPixels: boolean) => void>(() => {});

  const canvas = useMaskCanvas<SmartSessionSnapshot>({
    open: showingCanvas,
    sourceUrl: asset?.url ?? "",
    width: asset?.width ?? 1024,
    height: asset?.height ?? 1024,
    initialMaskDataUrl: savedMaskDataUrl,
    brushRadius,
    tool: brushMode,
    displayCanvasRef,
    onReadyDims: noopReadyDims,
    getHistoryMeta: () => getHistoryMetaRef.current(),
    onRestoreHistoryMeta: (snap, hasPixels) => restoreHistoryMetaRef.current(snap, hasPixels),
  });

  const selectionSource = useMemo(
    () => (asset ? { assetId: asset.assetId } : null),
    [asset],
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

  const showingCutoutResult = activeTool === "cutout" && cutoutResultOpen && Boolean(selection.cutoutResult);
  const showingEditResult = activeTool !== "cutout" && Boolean(resultAsset);

  useEffect(() => {
    let cancelled = false;
    setResultAsset(null);
    setCutoutResultOpen(false);
    resetSelectionAll();
    setSavedMaskDataUrl(null);
    setHasStrokes(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });

    if (!assetId) {
      setAsset(null);
      setLoadingAsset(false);
      setAssetError("No image specified.");
      return;
    }
    if (stateAsset && stateAsset.assetId === assetId) {
      setAsset(stateAsset);
      setLoadingAsset(false);
      setAssetError(null);
      return;
    }
    setLoadingAsset(true);
    setAssetError(null);
    getAsset(assetId)
      .then((loaded) => {
        if (!cancelled) {
          setAsset(loaded);
          setLoadingAsset(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setAssetError(err instanceof Error ? err.message : "Failed to load image.");
          setLoadingAsset(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [assetId, stateAsset, getAsset, resetSelectionAll]);

  useEffect(() => {
    if (imageModels.length === 0) return;
    if (!model || !imageModels.some((m) => m.name === model)) {
      setModel(pickPreferredEditorModel(imageModels));
    }
  }, [imageModels, model]);

  useEffect(() => {
    if (showingCanvas && savedMaskDataUrl) {
      setHasStrokes(true);
    }
  }, [showingCanvas, savedMaskDataUrl]);

  const handleComputeFitDims = useCallback((w: number, h: number) => {
    setFitDims({ w, h });
  }, []);

  const handleToolChange = (next: PhotoEditorTool) => {
    setActiveTool(next);
    if (next === "cutout") {
      setResultAsset(null);
      if (capabilities.segment.available) {
        setBrushMode("smart_select");
        selection.setSmartScope("whole");
        setPolarity("add");
      }
    } else {
      setCutoutResultOpen(false);
      selection.clearCutoutResult();
    }
  };

  const handleBrushModeChange = (mode: MaskToolMode) => {
    // Switching to any manual mask-editing tool bakes active SAM pins into raw selection;
    // Pan keeps active SAM pins intact so users can pan/zoom while refining pins.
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

  const handleSubmitEdit = async () => {
    if (!asset) return;
    const chosenModel = model || pickPreferredEditorModel(imageModels);
    const chosenModelObj = imageModels.find((m) => m.name === chosenModel) ?? null;
    if (!modelSupportsInpaint(chosenModelObj)) return;
    const blob = await canvas.exportMaskBlob();
    if (!blob) return;
    const maskDataUrl = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ""));
      reader.readAsDataURL(blob);
    });
    if (!maskDataUrl) return;

    setSavedMaskDataUrl(maskDataUrl);
    setResultAsset(null);

    const isErase = activeTool === "erase";
    const job = await serverJobs.startJob({
      kind: "edit",
      model: chosenModel,
      prompt: prompt.trim(),
      steps: resolveSteps(chosenModel, "standard"),
      randomize: true,
      count: 1,
      images: [{ assetId: asset.assetId }],
      mask: maskDataUrl,
      mask_dilate_px: isErase ? 10 : 8,
      mask_feather_px: 16,
      inpaint_mode: isErase ? "erase" : "crop_stitch",
      expand_mask_for_shadows: includeShadows,
    });
    activeEditorJobIdRef.current = job.jobId;
  };

  const handleRunCutout = async () => {
    const exported = await selection.runCutoutExtract(hasStrokes);
    if (exported) setSavedMaskDataUrl(exported);
    setCutoutResultOpen(true);
  };

  const handleCancel = async () => {
    activeEditorJobIdRef.current = null;
    await flex.cancelJob();
    await serverJobs.cancelActiveJob();
  };

  if (loadingAsset) {
    return (
      <Box sx={{ height: "100dvh", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <CircularProgress />
      </Box>
    );
  }

  if (!asset || assetError) {
    return (
      <Box sx={{ height: "100dvh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, p: 3 }}>
        <Alert severity="error">{assetError || "Image not found."}</Alert>
        <Button variant="outlined" onClick={() => navigate("/gallery")}>
          Back to Gallery
        </Button>
      </Box>
    );
  }

  const busy = serverJobs.generating || selection.cutoutRunning || selection.autoSubjectLoading;
  const selectedModelObj = imageModels.find((m) => m.name === model) ?? null;
  const modelInpaintError =
    selectedModelObj && !modelSupportsInpaint(selectedModelObj)
      ? `"${selectedModelObj.displayName || selectedModelObj.name}" is text-to-image only and does not support inpainting. Select an edit-capable model.`
      : null;
  const submitDisabledReason =
    activeTool === "cutout"
      ? busy
        ? "Processing cutout..."
        : !hasStrokes && !capabilities.cutout.available
          ? capabilities.segment.available
            ? "Select subjects with Smart Select, Lasso, or Brush first."
            : capabilities.cutout.reason || "No cutout or segmentation model available on connected servers."
          : null
      : serverJobs.generating
        ? "Edit is currently running..."
        : imageModels.length === 0
          ? "No image model is configured on any connected server."
          : modelInpaintError
            ? modelInpaintError
            : activeTool === "erase" && !capabilities.magicEraser.available
              ? capabilities.magicEraser.reason || "Magic Eraser is not available on connected servers."
              : !hasStrokes
                ? "Select or paint the target area on the photo first."
                : activeTool === "replace" && !prompt.trim()
                  ? "Describe what should replace the selected area."
                  : null;

  const cropStitchWarning =
    capabilities.hasImageModel && !capabilities.inpaintCropStitch.available
      ? capabilities.inpaintCropStitch.reason ||
        "Connected inference server needs a rebuild/restart for native 4K Crop-and-Stitch."
      : null;

  return (
    <Box
      sx={{
        height: "100dvh",
        width: "100%",
        display: "flex",
        flexDirection: "column",
        bgcolor: "background.paper",
        overflow: "hidden",
      }}
    >
      <PhotoEditorHeaderBar
        asset={asset}
        activeTool={activeTool}
        capabilities={capabilities}
        running={busy}
        onToolChange={handleToolChange}
        onBack={() => navigate(`/gallery/view/${asset.assetId}`)}
        onBackToGallery={() => navigate("/gallery")}
      />

      {showingCanvas && (
        <>
          <PhotoEditorBrushToolbar
            isMobile={isMobile}
            brushMode={brushMode}
            brushRadius={brushRadius}
            zoom={zoom}
            canUndo={canvas.canUndo}
            canRedo={canvas.canRedo}
            autoSubjectLoading={selection.autoSubjectLoading}
            capabilities={capabilities}
            onBrushModeChange={handleBrushModeChange}
            onBrushRadiusChange={setBrushRadius}
            onAutoSelectSubject={() => void selection.runAutoSubject()}
            onInvert={() => {
              selection.applyAndBakePrompts(false);
              canvas.invert();
              setHasStrokes(true);
            }}
            onUndo={() => canvas.undo()}
            onRedo={canvas.redo}
            onClear={() => {
              canvas.clear(true);
              selection.applyAndBakePrompts(false);
              setSavedMaskDataUrl(null);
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
        </>
      )}

      {showingCutoutResult && selection.cutoutResult ? (
        <PhotoEditorCutoutResultView
          cutoutResult={selection.cutoutResult}
          cutoutTimingMs={selection.cutoutTimingMs}
          onRetry={() => {
            setCutoutResultOpen(false);
            selection.clearCutoutResult();
          }}
          onEditFurther={(nextAsset) => {
            setActiveTool("erase");
            navigate(`/gallery/edit/${nextAsset.assetId}`, { state: { asset: nextAsset } });
          }}
          onDone={(finalAsset) => navigate(`/gallery/view/${finalAsset.assetId}`)}
        />
      ) : (
        <>
          {showingEditResult && resultAsset ? (
            <BeforeAfterCompare
              beforeUrl={asset.url}
              afterUrl={resultAsset.url}
              beforeLabel="Original"
              afterLabel={
                resultAsset.width && resultAsset.height
                  ? `Edited (${resultAsset.width}x${resultAsset.height})`
                  : "Edited"
              }
            />
          ) : (
            <PhotoEditorCanvasStage
              sourceUrl={asset.url}
              assetWidth={asset.width ?? 1024}
              assetHeight={asset.height ?? 1024}
              brushMode={brushMode}
              brushRadius={brushRadius}
              polarity={polarity}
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
          )}

          <PhotoEditorFooterControls
            isMobile={isMobile}
            activeTool={activeTool}
            resultAsset={showingEditResult ? resultAsset : null}
            imageModels={imageModels}
            model={model}
            prompt={prompt}
            includeShadows={includeShadows}
            cropToSubject={selection.cropToSubject}
            refineForeground={selection.refineForeground}
            edgeOffsetPx={selection.edgeOffsetPx}
            edgeFeatherPx={selection.edgeFeatherPx}
            hasMask={hasStrokes}
            showOptionalHint={showOptionalHint}
            canSubmit={submitDisabledReason === null}
            submitDisabledReason={submitDisabledReason}
            cropStitchWarning={cropStitchWarning}
            running={busy}
            cancelling={flex.cancelling}
            flexStatus={flex.status}
            needsHotSwap={flex.needsHotSwap}
            denoiseEtaSec={flex.denoiseEtaSec}
            denoiseSecPerStep={flex.denoiseSecPerStep}
            error={(activeTool !== "cutout" ? modelInpaintError : null) || selection.selectionError || serverJobs.jobError || api.error}
            onModelChange={setModel}
            onPromptChange={setPrompt}
            onIncludeShadowsChange={setIncludeShadows}
            onCropToSubjectChange={selection.setCropToSubject}
            onRefineForegroundChange={selection.setRefineForeground}
            onEdgeOffsetChange={selection.setEdgeOffsetPx}
            onEdgeFeatherChange={selection.setEdgeFeatherPx}
            onToggleOptionalHint={() => setShowOptionalHint((v) => !v)}
            onSubmit={() => void handleSubmitEdit()}
            onRunCutout={() => void handleRunCutout()}
            onCancelRun={() => void handleCancel()}
            onRetryEdit={() => setResultAsset(null)}
            onAcceptAndContinue={(nextAsset) => {
              navigate(`/gallery/edit/${nextAsset.assetId}`, { state: { asset: nextAsset } });
            }}
            onDone={(finalAsset) => {
              navigate(`/gallery/view/${finalAsset ? finalAsset.assetId : asset.assetId}`);
            }}
            onClose={() => navigate(`/gallery/view/${asset.assetId}`)}
          />
        </>
      )}
    </Box>
  );
};

export default PhotoEditorPage;
