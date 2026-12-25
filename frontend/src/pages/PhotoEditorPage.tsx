import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Box, Button, CircularProgress, Typography, useMediaQuery, useTheme } from "@mui/material";
import ContentCutIcon from "@mui/icons-material/ContentCut";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useServerContext } from "../context/ServerContext";
import { useFlexJobStatus } from "../hooks/useFlexJobStatus";
import { useImageApi, type GalleryAsset, type ImageJobSnapshot } from "../hooks/useImageApi";
import { useImageCapabilities } from "../hooks/useImageCapabilities";
import { useMaskCanvas, type MaskToolMode } from "../hooks/useMaskCanvas";
import { useServerImageJobs } from "../hooks/useServerImageJobs";
import { resolveSteps } from "../utils/imageModelPresets";
import BeforeAfterCompare from "../components/images/BeforeAfterCompare";
import PhotoEditorCanvasStage, {
  EDITOR_ZOOM_MAX,
  EDITOR_ZOOM_MIN,
} from "../components/images/PhotoEditorCanvasStage";
import {
  PhotoEditorBrushToolbar,
  PhotoEditorFooterControls,
  PhotoEditorHeaderBar,
  type PhotoEditorTool,
} from "../components/images/PhotoEditorToolbar";

function pickPreferredEditorModel(models: Array<{ name: string }>): string {
  const klein4b = models.find((m) => /flux\.?2.*klein.*4b/i.test(m.name));
  if (klein4b) return klein4b.name;
  const anyKlein = models.find((m) => /flux\.?2.*klein|klein/i.test(m.name));
  if (anyKlein) return anyKlein.name;
  return models[0]?.name || "";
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
  const [savedMaskDataUrl, setSavedMaskDataUrl] = useState<string | null>(null);
  const activeEditorJobIdRef = useRef<string | null>(null);
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [activeTool, setActiveTool] = useState<PhotoEditorTool>("erase");
  const [brushMode, setBrushMode] = useState<MaskToolMode>("brush");
  const [brushRadius, setBrushRadius] = useState(0.06);
  const [includeShadows, setIncludeShadows] = useState(true);
  const [showOptionalHint, setShowOptionalHint] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState(() => pickPreferredEditorModel(imageModels));
  const [hasStrokes, setHasStrokes] = useState(false);
  const [fitDims, setFitDims] = useState({ w: 400, h: 400 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  useEffect(() => {
    let cancelled = false;
    setResultAsset(null);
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
  }, [assetId, stateAsset, getAsset]);

  useEffect(() => {
    if (imageModels.length === 0) return;
    if (!model || !imageModels.some((m) => m.name === model)) {
      setModel(pickPreferredEditorModel(imageModels));
    }
  }, [imageModels, model]);

  const handleJobCompleted = useCallback((job: ImageJobSnapshot) => {
    if (activeEditorJobIdRef.current && job.jobId !== activeEditorJobIdRef.current) return;
    activeEditorJobIdRef.current = null;
    const produced = job.assets[job.assets.length - 1];
    if (produced) setResultAsset(produced);
  }, []);

  const serverJobs = useServerImageJobs({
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

  const noopReadyDims = useCallback(() => {}, []);
  const showingCanvas = Boolean(asset) && !resultAsset && activeTool !== "cutout";
  const canvas = useMaskCanvas({
    open: showingCanvas,
    sourceUrl: asset?.url ?? "",
    width: asset?.width ?? 1024,
    height: asset?.height ?? 1024,
    initialMaskDataUrl: savedMaskDataUrl,
    brushRadius,
    tool: brushMode,
    displayCanvasRef,
    onReadyDims: noopReadyDims,
  });

  useEffect(() => {
    if (showingCanvas && savedMaskDataUrl) {
      setHasStrokes(true);
    }
  }, [showingCanvas, savedMaskDataUrl]);

  const handleComputeFitDims = useCallback((w: number, h: number) => {
    setFitDims({ w, h });
  }, []);

  const handleSubmit = async () => {
    if (!asset) return;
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
    const chosenModel = model || pickPreferredEditorModel(imageModels);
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
        <Button variant="outlined" onClick={() => navigate("/images")}>
          Back to Gallery
        </Button>
      </Box>
    );
  }

  const submitDisabledReason = serverJobs.generating
    ? "Edit is currently running..."
    : imageModels.length === 0
      ? "No image model is configured on any connected server."
      : activeTool === "erase" && !capabilities.magicEraser.available
        ? capabilities.magicEraser.reason || "Magic Eraser is not available on connected servers."
        : !hasStrokes
          ? "Paint over the object or area on the photo first."
          : activeTool === "replace" && !prompt.trim()
            ? "Describe what should replace the painted area."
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
        running={serverJobs.generating}
        onToolChange={setActiveTool}
        onBack={() => navigate(`/images/view/${asset.assetId}`)}
        onBackToGallery={() => navigate("/images")}
      />

      {showingCanvas && (
        <PhotoEditorBrushToolbar
          isMobile={isMobile}
          brushMode={brushMode}
          brushRadius={brushRadius}
          zoom={zoom}
          canUndo={canvas.canUndo}
          canRedo={canvas.canRedo}
          capabilities={capabilities}
          onBrushModeChange={setBrushMode}
          onBrushRadiusChange={setBrushRadius}
          onUndo={() => canvas.undo()}
          onRedo={canvas.redo}
          onClear={() => {
            canvas.clear();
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
      )}

      {resultAsset ? (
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
      ) : activeTool === "cutout" ? (
        <Box
          sx={{
            flex: 1,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 1.5,
            p: 3,
            bgcolor: "#14141c",
            textAlign: "center",
          }}
        >
          <ContentCutIcon sx={{ fontSize: 44, color: "text.secondary", opacity: 0.6 }} />
          <Typography variant="subtitle1" sx={{ color: "#fff", fontWeight: 600 }}>
            Subject Cutout
          </Typography>
          <Alert severity={capabilities.cutout.available ? "info" : "warning"} sx={{ maxWidth: 460 }}>
            {capabilities.cutout.available
              ? `Connected cutout engine: ${capabilities.cutout.model || "BiRefNet"}.`
              : capabilities.cutout.reason ||
                "Subject Cutout is not available because no connected server provides a cutout model (BiRefNet)."}
          </Alert>
        </Box>
      ) : (
        <PhotoEditorCanvasStage
          sourceUrl={asset.url}
          assetWidth={asset.width ?? 1024}
          assetHeight={asset.height ?? 1024}
          brushMode={brushMode}
          brushRadius={brushRadius}
          zoom={zoom}
          pan={pan}
          disabled={serverJobs.generating}
          displayCanvasRef={displayCanvasRef}
          canvas={canvas}
          fitDims={fitDims}
          onComputeFitDims={handleComputeFitDims}
          onZoomChange={setZoom}
          onPanChange={setPan}
          onBrushRadiusChange={setBrushRadius}
          onStrokePainted={() => setHasStrokes(true)}
        />
      )}

      <PhotoEditorFooterControls
        isMobile={isMobile}
        activeTool={activeTool}
        resultAsset={resultAsset}
        imageModels={imageModels}
        model={model}
        prompt={prompt}
        includeShadows={includeShadows}
        showOptionalHint={showOptionalHint}
        canSubmit={submitDisabledReason === null}
        submitDisabledReason={submitDisabledReason}
        cropStitchWarning={cropStitchWarning}
        running={serverJobs.generating}
        cancelling={flex.cancelling}
        flexStatus={flex.status}
        needsHotSwap={flex.needsHotSwap}
        denoiseEtaSec={flex.denoiseEtaSec}
        denoiseSecPerStep={flex.denoiseSecPerStep}
        error={serverJobs.jobError || api.error}
        onModelChange={setModel}
        onPromptChange={setPrompt}
        onIncludeShadowsChange={setIncludeShadows}
        onToggleOptionalHint={() => setShowOptionalHint((v) => !v)}
        onSubmit={() => void handleSubmit()}
        onCancelRun={() => void handleCancel()}
        onRetryEdit={() => setResultAsset(null)}
        onAcceptAndContinue={(nextAsset) => {
          navigate(`/images/edit/${nextAsset.assetId}`, { state: { asset: nextAsset } });
        }}
        onDone={(finalAsset) => {
          navigate(`/images/view/${finalAsset ? finalAsset.assetId : asset.assetId}`);
        }}
        onClose={() => navigate(`/images/view/${asset.assetId}`)}
      />
    </Box>
  );
};

export default PhotoEditorPage;
