import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Portal,
  Snackbar,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { useServerContext } from "../context/ServerContext";
import {
  isVideoAsset,
  useImageApi,
  type GalleryAsset,
  type GalleryMediaFilter,
  type ImageJobSnapshot,
} from "../hooks/useImageApi";
import { useFlexJobStatus } from "../hooks/useFlexJobStatus";
import { useGalleryFeed, type GallerySnackbar } from "../hooks/useGalleryFeed";
import { useServerImageJobs } from "../hooks/useServerImageJobs";
import { useServerVideoJobs } from "../hooks/useServerVideoJobs";
import { useStudioDraft } from "../hooks/useStudioDraft";
import {
  captureVideoLastFrame,
  stitchVideosRequest,
  trimVideoRequest,
  type StitchTransitionMode,
  type VideoJobSnapshot,
} from "../hooks/useVideoApi";
import { resolveSteps } from "../utils/imageModelPresets";
import {
  getModelCapabilityValidationError,
  pickEditCapableModel,
} from "../utils/imageModelCapabilities";
import { readFileAsUploadItem, triggerAssetDownload } from "../utils/studioFileUtils";
import { useMediaRuntimeEstimate } from "../utils/runtimeEstimator";
import { computeMatchedVideoDimensions } from "../components/images/studioTools";
import GalleryView from "../components/images/GalleryView";
import PhotoViewerOverlay from "../components/images/PhotoViewerOverlay";
import type { HeroRect } from "../components/images/useHeroTransition";
import CreateFab from "../components/images/CreateFab";
import CreateStudioSheet, { type GenerateSheetTab } from "../components/images/CreateStudioSheet";
import { DEFAULT_VIDEO_DRAFT, type VideoDraftState } from "../components/images/VideoTabContent";
import type { RefImageItem } from "../components/images/studioTools";
import MaskEditorScreen from "../components/images/MaskEditorScreen";
import StudioGuideDialog from "../components/images/StudioGuideDialog";
import {
  StitchClipsDialog,
  TrimContinueDialog,
  type VideoPlaybackCapture,
} from "../components/images/VideoClipDialogs";
import type { ShimmerPlaceholder } from "../components/images/GalleryDateSection";

const ImageStudio: React.FC = () => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));
  const isPhone = useMediaQuery(theme.breakpoints.down("sm"));

  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams<{ assetId?: string }>();
  const isTrashRoute =
    location.pathname.startsWith("/gallery/trash") ||
    location.pathname.startsWith("/images/trash");
  const galleryBasePath = isTrashRoute ? "/gallery/trash" : "/gallery";
  const viewerBasePath = isTrashRoute ? "/gallery/trash/view" : "/gallery/view";
  const openedFromGallery = Boolean(
    (location.state as { fromGallery?: boolean } | null)?.fromGallery,
  );

  const { serverConfig } = useServerContext();
  const imageModels = useMemo(
    () => serverConfig.flatMap((s) => s.models).filter((m) => m.type === "image"),
    [serverConfig],
  );
  const videoModels = useMemo(
    () =>
      serverConfig
        .flatMap((s) => s.models)
        .filter((m) => (m.type || "").toLowerCase() === "video")
        .sort((a, b) => {
          const aDev = a.name.toLowerCase().includes("dev") ? 1 : 0;
          const bDev = b.name.toLowerCase().includes("dev") ? 1 : 0;
          return aDev - bDev;
        }),
    [serverConfig],
  );
  const loras = useMemo(() => imageModels.flatMap((m) => m.loras || []), [imageModels]);

  const api = useImageApi();
  const draft = useStudioDraft(imageModels);

  const [snackbar, setSnackbar] = useState<GallerySnackbar | null>(null);
  const [mediaFilter, setMediaFilter] = useState<GalleryMediaFilter>("all");
  const [sheetTab, setSheetTab] = useState<GenerateSheetTab>("image");
  const [videoForm, setVideoForm] = useState<VideoDraftState>(DEFAULT_VIDEO_DRAFT);
  const [stitchingVideos, setStitchingVideos] = useState(false);
  const [stitchDialogClips, setStitchDialogClips] = useState<GalleryAsset[] | null>(null);
  const [trimmingVideo, setTrimmingVideo] = useState(false);
  const [trimDialogState, setTrimDialogState] = useState<{
    mode: "continue" | "trim";
    asset: GalleryAsset;
    capture: VideoPlaybackCapture;
  } | null>(null);
  const [timingRefreshKey, setTimingRefreshKey] = useState(0);

  // Auto-select default video model (distilled LTX-2.5 preferred) when video models load
  useEffect(() => {
    if (videoModels.length === 0) return;
    setVideoForm((prev) => {
      if (prev.model && videoModels.some((m) => m.name === prev.model)) return prev;
      return { ...prev, model: videoModels[0].name };
    });
  }, [videoModels]);

  const [selectionActive, setSelectionActive] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pickerTarget, setPickerTarget] = useState<"image-ref" | "video-start" | "video-mid" | "video-end" | null>(null);
  const pickerMode = pickerTarget !== null;
  const [guideOpen, setGuideOpen] = useState(false);
  const [maskEditorOpen, setMaskEditorOpen] = useState(false);
  const [maskSourceUrl, setMaskSourceUrl] = useState<string | null>(null);
  const [maskSourceDims, setMaskSourceDims] = useState({ width: 1024, height: 1024 });
  const [viewerOriginRect, setViewerOriginRect] = useState<HeroRect | null>(null);
  const [hiddenHeroAssetId, setHiddenHeroAssetId] = useState<string | null>(null);

  const handleTrashRouteChange = useCallback(
    (isTrash: boolean) => {
      const target = isTrash ? "/gallery/trash" : "/gallery";
      if (location.pathname !== target) {
        navigate(target);
      }
    },
    [location.pathname, navigate],
  );

  const feed = useGalleryFeed({
    trashTab: isTrashRoute,
    mediaFilter,
    onTrashTabChange: handleTrashRouteChange,
    listImages: api.list,
    uploadImages: api.upload,
    removeImage: api.remove,
    removeManyImages: api.removeMany,
    emptyTrashApi: api.emptyTrash,
    restoreManyImages: api.restoreMany,
    onSnackbar: setSnackbar,
  });

  // ---- Router-driven viewer state ------------------------------------------
  // When route has :assetId param, sync feed.viewerIndex to match (or close).
  // Wait while the route's tab (gallery vs trash) is still loading so deep links
  // and browser Back/Forward never redirect prematurely against stale tab assets.
  const pendingViewerAssetRef = useRef<string | null>(null);
  useEffect(() => {
    if (!params.assetId) return;
    if (feed.loading || feed.loadedForTrash !== isTrashRoute) return;

    const idx = feed.assets.findIndex((a) => a.assetId === params.assetId);
    if (idx >= 0) {
      feed.setViewerIndex(idx);
      if (pendingViewerAssetRef.current === params.assetId) {
        pendingViewerAssetRef.current = null;
      }
    } else if (pendingViewerAssetRef.current) {
      // The old asset was removed for an animated delete, but its adjacent-asset
      // navigation has not committed yet. Keep the viewer mounted during that gap.
      return;
    } else {
      navigate(galleryBasePath, { replace: true });
    }
  }, [
    params.assetId,
    feed.assets,
    feed.loading,
    feed.loadedForTrash,
    isTrashRoute,
    galleryBasePath,
    navigate,
  ]);

  // Once we're back on /images or /images/trash without an assetId, close cleanly.
  useEffect(() => {
    if (!params.assetId) {
      pendingViewerAssetRef.current = null;
      setViewerOriginRect(null);
      setHiddenHeroAssetId(null);
      if (feed.viewerIndex !== null) feed.setViewerIndex(null);
    }
  }, [params.assetId, feed.viewerIndex]);
  // -------------------------------------------------------------------------

  const handleServerJobCompleted = useCallback(
    async (job: ImageJobSnapshot) => {
      const targetAsset = job.assets[job.assets.length - 1];
      const targetId = targetAsset?.assetId;
      setTimingRefreshKey((k) => k + 1);
      if (feed.trashTabRef.current) feed.setTrashTab(false);
      const fresh = await feed.fetchGallery(0, false, false, true);

      const targetIdx = targetId ? fresh.findIndex((a) => a.assetId === targetId) : 0;

      const openViewer = targetIdx >= 0 && targetId;
      if (job.count > 1) {
        setSnackbar({
          message: `${job.assets.length} images ready`,
          actionLabel: targetIdx >= 0 ? "View" : undefined,
          onAction: openViewer
            ? () => {
                setDrawerOpen(false);
                navigate(`/gallery/view/${targetId}`, { state: { fromGallery: true } });
              }
            : undefined,
        });
        return;
      }

      if (feed.viewerIndexRef.current !== null && targetIdx >= 0) {
        setSnackbar({
          message: "Image ready",
          actionLabel: "View",
          onAction: () => {
            setDrawerOpen(false);
            navigate(`/gallery/view/${targetId}`, { state: { fromGallery: true } });
          },
        });
      } else if (openViewer) {
        setDrawerOpen(false);
        navigate(`/gallery/view/${targetId}`, { state: { fromGallery: true } });
      }
    },
    [feed, navigate],
  );

  const handleVideoJobCompleted = useCallback(
    async (job: VideoJobSnapshot) => {
      const targetId = job.asset?.assetId;
      setTimingRefreshKey((k) => k + 1);
      if (feed.trashTabRef.current) feed.setTrashTab(false);
      if (mediaFilter === "image") setMediaFilter("all");
      const fresh = await feed.fetchGallery(0, false, false, true);
      const targetIdx = targetId ? fresh.findIndex((a) => a.assetId === targetId) : -1;

      if (feed.viewerIndexRef.current !== null && targetId && targetIdx >= 0) {
        setSnackbar({
          message: "Video ready",
          actionLabel: "Watch",
          onAction: () => {
            setDrawerOpen(false);
            navigate(`/gallery/view/${targetId}`, { state: { fromGallery: true } });
          },
        });
      } else if (targetId && targetIdx >= 0) {
        setDrawerOpen(false);
        navigate(`/gallery/view/${targetId}`, { state: { fromGallery: true } });
      } else {
        setSnackbar({ message: "Video ready" });
      }
    },
    [feed, mediaFilter, navigate],
  );

  const serverJobs = useServerImageJobs({
    listJobs: api.listJobs,
    startJobApi: api.startJob,
    cancelServerJobApi: api.cancelServerJob,
    onAssetsProduced: feed.prependAssets,
    onJobCompleted: (job) => void handleServerJobCompleted(job),
    onJobFailed: (msg) => setSnackbar({ message: msg }),
  });

  const videoJobs = useServerVideoJobs({
    onJobCompleted: (job) => void handleVideoJobCompleted(job),
    onJobFailed: (msg) => setSnackbar({ message: msg }),
  });

  const anyGenerating = serverJobs.generating || videoJobs.generating;
  const activeFlexModel = videoJobs.generating
    ? videoJobs.activeJob?.model || videoForm.model
    : serverJobs.generating
      ? serverJobs.activeJob?.model || draft.model
      : sheetTab === "video"
        ? videoForm.model
        : draft.model;
  const activeFlexRequestId = videoJobs.generating
    ? videoJobs.activeJob?.activeGatewayRequestId ?? null
    : serverJobs.activeJob?.activeGatewayRequestId ?? null;

  const flex = useFlexJobStatus({
    modelName: activeFlexModel || undefined,
    requestId: activeFlexRequestId,
    active: anyGenerating,
  });

  const handlePullRefresh = useCallback(async () => {
    await Promise.all([
      feed.fetchGallery(0, false, feed.trashTab, true),
      serverJobs.syncJobsNow(),
      videoJobs.syncJobsNow(),
    ]);
  }, [feed, serverJobs, videoJobs]);

  const openMaskEditorFor = useCallback((url: string) => {
    setDrawerOpen(false);
    setMaskSourceUrl(url);
    const img = new Image();
    img.onload = () => {
      setMaskSourceDims({ width: img.naturalWidth || 1024, height: img.naturalHeight || 1024 });
      setMaskEditorOpen(true);
    };
    img.onerror = () => {
      setMaskSourceDims({ width: 1024, height: 1024 });
      setMaskEditorOpen(true);
    };
    img.src = url;
  }, []);

  const handleMaskExport = useCallback(
    (blob: Blob, meta: { maskDilatePx: number; maskFeatherPx: number }) => {
      draft.setMaskDilate(meta.maskDilatePx);
      draft.setMaskFeather(meta.maskFeatherPx);
      const reader = new FileReader();
      reader.onloadend = () => {
        draft.setPaintedMaskDataUrl(String(reader.result || ""));
        setMaskEditorOpen(false);
        setDrawerOpen(true);
      };
      reader.readAsDataURL(blob);
    },
    [draft],
  );

  const handleMaskCancel = useCallback(() => {
    setMaskEditorOpen(false);
    setDrawerOpen(true);
  }, []);

  const notifyIfModelCannotEdit = useCallback(
    (hasMask: boolean) => {
      const selectedModelObj = imageModels.find((m) => m.name === draft.model) ?? null;
      const err = getModelCapabilityValidationError(selectedModelObj, {
        hasRefs: true,
        hasMask,
      });
      if (!err) return false;
      const suggested = pickEditCapableModel(imageModels, { needsInpaint: hasMask });
      setSnackbar({
        message: err,
        actionLabel: suggested
          ? `Switch to ${suggested.displayName || suggested.name}`
          : undefined,
        onAction: suggested ? () => draft.setModel(suggested.name) : undefined,
      });
      return true;
    },
    [imageModels, draft],
  );

  const handleUploadRefs = useCallback(
    async (files: FileList) => {
      const items = await Promise.all(Array.from(files).slice(0, 4).map(readFileAsUploadItem));
      if (items.length === 0) return;
      draft.setRefImages((prev) => {
        const next = [...prev];
        for (const item of items) {
          if (next.length >= 4) break;
          next.push({
            previewUrl: item.dataUrl,
            dataUrl: item.dataUrl,
            name: item.name || "upload.png",
            width: item.width,
            height: item.height,
          });
        }
        return next;
      });
      notifyIfModelCannotEdit(Boolean(draft.paintedMaskDataUrl));
    },
    [draft, notifyIfModelCannotEdit],
  );

  const handleGenerate = async () => {
    const hasRefs = draft.refImages.length > 0;
    if (hasRefs && notifyIfModelCannotEdit(Boolean(draft.paintedMaskDataUrl))) {
      return;
    }
    const useRandomSeed = !draft.advanced || draft.randomize;
    const effectiveCount = useRandomSeed ? draft.batchCount : 1;
    const effectiveSteps = draft.advanced
      ? draft.steps
      : resolveSteps(draft.model, "standard");

    const sendCustomSize =
      !hasRefs || (!draft.paintedMaskDataUrl && draft.editSizeMode === "custom");

    try {
      await serverJobs.startJob({
        kind: hasRefs ? "edit" : "generate",
        model: draft.model,
        prompt: draft.prompt,
        ...(draft.advanced && draft.negativePrompt ? { negative_prompt: draft.negativePrompt } : {}),
        ...(sendCustomSize ? { width: draft.width, height: draft.height } : {}),
        steps: effectiveSteps,
        guidance_scale: draft.advanced ? draft.guidance : undefined,
        seed: useRandomSeed ? undefined : draft.seed,
        randomize: useRandomSeed,
        count: effectiveCount,
        ...(draft.advanced && draft.lora ? { lora: draft.lora, lora_scale: draft.loraScale } : {}),
        ...(hasRefs
          ? {
              images: draft.refImages.map((r) =>
                r.assetId ? { assetId: r.assetId } : { dataUrl: r.dataUrl! },
              ),
              ...(draft.paintedMaskDataUrl
                ? {
                    mask: draft.paintedMaskDataUrl,
                    mask_dilate_px: draft.maskDilate,
                    mask_feather_px: draft.maskFeather,
                    inpaint_mode: "auto" as const,
                  }
                : {}),
            }
          : {}),
      });
      if (feed.trashTab) feed.setTrashTab(false);
      if (isMobile) setDrawerOpen(false);
    } catch (e) {
      console.error(e);
    }
  };

  const handleCancelJob = async () => {
    await flex.cancelJob();
    await serverJobs.cancelActiveJob();
    setSnackbar({ message: "Generation cancelled" });
  };

  const handleGenerateVideo = async () => {
    if (!videoForm.model) return;
    try {
      const stepsNum = videoForm.steps.trim() ? Number(videoForm.steps) : undefined;
      const guidanceNum = videoForm.guidanceScale.trim()
        ? Number(videoForm.guidanceScale)
        : undefined;
      const seedNum =
        !videoForm.randomize && videoForm.seed.trim() ? Number(videoForm.seed) : undefined;

      await videoJobs.startJob({
        model: videoForm.model,
        prompt: videoForm.prompt.trim(),
        negative_prompt: videoForm.negativePrompt.trim() || undefined,
        width: videoForm.width,
        height: videoForm.height,
        num_frames: videoForm.numFrames,
        fps: videoForm.fps,
        steps: stepsNum && Number.isFinite(stepsNum) ? stepsNum : undefined,
        guidance_scale:
          guidanceNum && Number.isFinite(guidanceNum) ? guidanceNum : undefined,
        seed: seedNum !== undefined && Number.isFinite(seedNum) ? seedNum : undefined,
        randomize: videoForm.randomize,
        audio: videoForm.enableAudio,
        two_stage: videoForm.twoStage,
        start_image:
          videoForm.mode !== "t2v" && videoForm.startKeyframe
            ? {
                assetId: videoForm.startKeyframe.assetId,
                dataUrl: videoForm.startKeyframe.dataUrl,
              }
            : undefined,
        mid_image:
          videoForm.mode !== "t2v" && videoForm.midKeyframe
            ? {
                assetId: videoForm.midKeyframe.assetId,
                dataUrl: videoForm.midKeyframe.dataUrl,
              }
            : undefined,
        end_image:
          videoForm.mode === "transition" && videoForm.endKeyframe
            ? {
                assetId: videoForm.endKeyframe.assetId,
                dataUrl: videoForm.endKeyframe.dataUrl,
              }
            : undefined,
        start_strength: videoForm.mode !== "t2v" ? videoForm.startStrength : undefined,
        mid_frame:
          videoForm.mode !== "t2v" && videoForm.midKeyframe
            ? Math.max(1, Math.round((videoForm.numFrames - 1) * (videoForm.midPosPercent / 100)))
            : undefined,
        mid_strength:
          videoForm.mode !== "t2v" && videoForm.midKeyframe ? videoForm.midStrength : undefined,
        end_strength: videoForm.mode === "transition" ? videoForm.endStrength : undefined,
      });
      if (feed.trashTab) feed.setTrashTab(false);
      if (mediaFilter === "image") setMediaFilter("all");
      if (isMobile) setDrawerOpen(false);
    } catch (e) {
      console.error(e);
    }
  };

  const handleCancelVideoJob = async () => {
    await flex.cancelJob();
    await videoJobs.cancelActiveJob();
    setSnackbar({ message: "Video generation cancelled" });
  };

  const assetToKeyframe = (a: GalleryAsset) => {
    const prompt = typeof a.metadata?.prompt === "string" ? a.metadata.prompt.trim() : "";
    return {
      assetId: a.assetId,
      previewUrl: a.thumbUrl || a.url,
      label: prompt ? prompt.slice(0, 42) : `Photo ${a.assetId.slice(0, 8)}`,
      width: a.width,
      height: a.height,
    };
  };

  const openAnimateForPhoto = useCallback((photo: GalleryAsset) => {
    setVideoForm((prev) => {
      const step = prev.twoStage ? 64 : 32;
      const area = prev.twoStage ? 1024 * 640 : 768 * 512;
      const maxD = prev.twoStage ? 1536 : 1280;
      const matched =
        photo.width && photo.height
          ? computeMatchedVideoDimensions(photo.width, photo.height, step, area, maxD)
          : { width: prev.width, height: prev.height };
      return {
        ...prev,
        mode: "i2v",
        sizeMode: "match_ref",
        width: matched.width,
        height: matched.height,
        startKeyframe: assetToKeyframe(photo),
      };
    });
    setSheetTab("video");
    setDrawerOpen(true);
  }, []);

  const openTransitionForPhotos = useCallback(
    (startPhoto: GalleryAsset, endPhoto: GalleryAsset) => {
      setVideoForm((prev) => {
        const step = prev.twoStage ? 64 : 32;
        const area = prev.twoStage ? 1024 * 640 : 768 * 512;
        const maxD = prev.twoStage ? 1536 : 1280;
        const matched =
          startPhoto.width && startPhoto.height
            ? computeMatchedVideoDimensions(startPhoto.width, startPhoto.height, step, area, maxD)
            : { width: prev.width, height: prev.height };
        return {
          ...prev,
          mode: "transition",
          sizeMode: "match_ref",
          width: matched.width,
          height: matched.height,
          startKeyframe: assetToKeyframe(startPhoto),
          endKeyframe: assetToKeyframe(endPhoto),
        };
      });
      setSheetTab("video");
      setDrawerOpen(true);
    },
    [],
  );

  const applyContinueFrameToForm = useCallback(
    (
      videoAsset: GalleryAsset,
      frame: { dataUrl: string; width: number; height: number },
      label: string,
    ) => {
      const m = videoAsset.metadata || {};
      setVideoForm((prev) => {
        const nextTwoStage =
          typeof m.two_stage === "boolean" ? m.two_stage : prev.twoStage;
        const step = nextTwoStage ? 64 : 32;
        const area = nextTwoStage ? 1024 * 640 : 768 * 512;
        const maxD = nextTwoStage ? 1536 : 1280;
        const matched = computeMatchedVideoDimensions(
          frame.width,
          frame.height,
          step,
          area,
          maxD,
          true,
        );
        return {
          ...prev,
          mode: "i2v",
          sizeMode: "match_ref",
          twoStage: nextTwoStage,
          width: matched.width,
          height: matched.height,
          prompt: typeof m.prompt === "string" ? m.prompt : prev.prompt,
          fps: typeof m.fps === "number" ? m.fps : prev.fps,
          enableAudio: typeof m.has_audio === "boolean" ? m.has_audio : prev.enableAudio,
          startKeyframe: {
            dataUrl: frame.dataUrl,
            previewUrl: frame.dataUrl,
            label,
            width: frame.width,
            height: frame.height,
            fromVideo: true,
          },
        };
      });
      setSheetTab("video");
      setDrawerOpen(true);
    },
    [],
  );

  const openExtendForVideo = useCallback(
    async (videoAsset: GalleryAsset, liveCapture?: VideoPlaybackCapture | null) => {
      try {
        // If paused mid-clip (away from start/end), offer Trim & Continue from that exact frame!
        if (
          liveCapture &&
          liveCapture.duration > 0.3 &&
          liveCapture.currentTime > 0.15 &&
          liveCapture.currentTime < liveCapture.duration - 0.15
        ) {
          setTrimDialogState({ mode: "continue", asset: videoAsset, capture: liveCapture });
          return;
        }
        const frame = await captureVideoLastFrame(videoAsset.url);
        applyContinueFrameToForm(
          videoAsset,
          frame,
          `Last frame (${videoAsset.assetId.slice(0, 8)})`,
        );
      } catch (err) {
        setSnackbar({
          message: err instanceof Error ? err.message : "Could not capture video frame.",
        });
      }
    },
    [applyContinueFrameToForm],
  );

  const openTrimForVideo = useCallback(
    async (videoAsset: GalleryAsset, liveCapture?: VideoPlaybackCapture | null) => {
      try {
        let cap = liveCapture ?? null;
        if (!cap) {
          const frame = await captureVideoLastFrame(videoAsset.url);
          const metaDur =
            typeof videoAsset.metadata?.duration_sec === "number"
              ? videoAsset.metadata.duration_sec
              : 2.0;
          cap = {
            currentTime: metaDur,
            duration: metaDur,
            dataUrl: frame.dataUrl,
            width: frame.width,
            height: frame.height,
          };
        }
        setTrimDialogState({ mode: "trim", asset: videoAsset, capture: cap });
      } catch (err) {
        setSnackbar({
          message: err instanceof Error ? err.message : "Could not load clip for trimming.",
        });
      }
    },
    [],
  );

  const handleConfirmTrimDialog = useCallback(
    async (opts: {
      startSec: number;
      endSec: number;
      excludeAudio: boolean;
      continueAfter: boolean;
      endFrameDataUrl: string;
    }) => {
      if (!trimDialogState || trimmingVideo) return;
      const { asset, capture } = trimDialogState;
      setTrimmingVideo(true);
      try {
        const trimmed = await trimVideoRequest(asset.assetId, {
          startSec: opts.startSec,
          endSec: opts.endSec,
          excludeAudio: opts.excludeAudio,
        });
        if (mediaFilter === "image") setMediaFilter("all");
        await feed.fetchGallery(0, false, false, true);
        setTrimDialogState(null);
        if (opts.continueAfter) {
          applyContinueFrameToForm(
            asset,
            {
              dataUrl: opts.endFrameDataUrl || capture.dataUrl,
              width: capture.width,
              height: capture.height,
            },
            `Frame @ ${opts.endSec.toFixed(2)}s (${trimmed.assetId.slice(0, 8)})`,
          );
          setSnackbar({ message: `Saved trimmed clip (${opts.startSec.toFixed(2)}-${opts.endSec.toFixed(2)}s) to Gallery` });
        } else {
          setSnackbar({
            message: `Saved trimmed clip (${opts.startSec.toFixed(1)}-${opts.endSec.toFixed(1)}s)`,
            actionLabel: "Watch",
            onAction: () => {
              navigate(`/gallery/view/${trimmed.assetId}`, { state: { fromGallery: true } });
            },
          });
        }
      } catch (err) {
        setSnackbar({
          message: err instanceof Error ? err.message : "Failed to trim video",
        });
      } finally {
        setTrimmingVideo(false);
      }
    },
    [applyContinueFrameToForm, feed, mediaFilter, navigate, trimDialogState, trimmingVideo],
  );

  const handleConfirmStitch = useCallback(
    async (opts: {
      transition: StitchTransitionMode;
      excludeAudio: boolean;
      trimDuplicateFrames: boolean;
    }) => {
      if (!stitchDialogClips || stitchDialogClips.length < 2 || stitchingVideos) return;
      const clips = stitchDialogClips;
      setStitchingVideos(true);
      try {
        const ordered = [...clips].sort((a, b) => a.createdAt - b.createdAt);
        const stitched = await stitchVideosRequest(
          ordered.map((c) => c.assetId),
          opts,
        );
        setStitchDialogClips(null);
        if (mediaFilter === "image") setMediaFilter("all");
        await feed.fetchGallery(0, false, false, true);
        setSnackbar({
          message: `Stitched ${ordered.length} clips`,
          actionLabel: "Watch",
          onAction: () => {
            navigate(`/gallery/view/${stitched.assetId}`, { state: { fromGallery: true } });
          },
        });
      } catch (err) {
        setSnackbar({
          message: err instanceof Error ? err.message : "Failed to stitch clips",
        });
      } finally {
        setStitchingVideos(false);
      }
    },
    [feed, mediaFilter, navigate, stitchDialogClips, stitchingVideos],
  );

  const applyVideoAssetMetadata = useCallback(
    (asset: GalleryAsset) => {
      const m = asset.metadata || {};
      const mode = m.mode === "i2v" || m.mode === "transition" ? m.mode : "t2v";
      setVideoForm((prev) => ({
        ...prev,
        mode,
        model:
          typeof m.model === "string" && videoModels.some((vm) => vm.name === m.model)
            ? m.model
            : prev.model,
        prompt: typeof m.prompt === "string" ? m.prompt : prev.prompt,
        negativePrompt:
          typeof m.negative_prompt === "string" ? m.negative_prompt : "",
        width: asset.width ?? prev.width,
        height: asset.height ?? prev.height,
        numFrames: typeof m.num_frames === "number" ? m.num_frames : prev.numFrames,
        fps: typeof m.fps === "number" ? m.fps : prev.fps,
        enableAudio: typeof m.has_audio === "boolean" ? m.has_audio : prev.enableAudio,
        twoStage: typeof m.two_stage === "boolean" ? m.two_stage : prev.twoStage,
        steps: typeof m.steps === "number" ? String(m.steps) : "",
        guidanceScale:
          typeof m.guidance_scale === "number" ? String(m.guidance_scale) : "",
        seed: typeof m.seed === "number" ? String(m.seed) : "",
        randomize: typeof m.seed !== "number",
        startKeyframe:
          typeof m.startAssetId === "string"
            ? {
                assetId: m.startAssetId,
                previewUrl: `/api/media/${m.startAssetId}?thumb=1`,
                label: `Photo ${m.startAssetId.slice(0, 8)}`,
              }
            : prev.startKeyframe,
        endKeyframe:
          typeof m.endAssetId === "string"
            ? {
                assetId: m.endAssetId,
                previewUrl: `/api/media/${m.endAssetId}?thumb=1`,
                label: `Photo ${m.endAssetId.slice(0, 8)}`,
              }
            : prev.endKeyframe,
      }));
    },
    [videoModels],
  );

  const assetToRef = (a: GalleryAsset): RefImageItem => {
    const toolName = typeof a.metadata?.tool === "string" ? a.metadata.tool : "";
    return {
      assetId: a.assetId,
      previewUrl: a.url,
      name: `gallery-${a.assetId.slice(0, 6)}`,
      width: a.width,
      height: a.height,
      isCutout: toolName === "cutout" || toolName === "smart_cutout",
    };
  };

  /** Measure a gallery tile by assetId, scrolling it into view synchronously if needed. */
  const getCloseTargetRect = useCallback((assetId: string): HeroRect | null => {
    const escapedId =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(assetId)
        : assetId.replace(/"/g, '\\"');
    const tileEl = document.querySelector<HTMLElement>(
      `[data-asset-id="${escapedId}"]`,
    );
    if (!tileEl) return null;

    const scrollEl = document.querySelector<HTMLElement>(
      "[data-gallery-scroll-container='true']",
    );
    let rect = tileEl.getBoundingClientRect();
    const scrollBox = scrollEl?.getBoundingClientRect();
    const topBound = (scrollBox?.top ?? 0) + 56;
    const bottomBound = (scrollBox?.bottom ?? window.innerHeight) - 12;

    if (rect.top < topBound || rect.bottom > bottomBound) {
      tileEl.scrollIntoView({
        block: "center",
        behavior: "instant" as ScrollBehavior,
      });
      rect = tileEl.getBoundingClientRect();
    }

    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
  }, []);

  /** Navigate to the viewer route for a given asset, capturing tile geometry for Hero zoom-in. */
  const openViewer = useCallback(
    (asset: GalleryAsset) => {
      const escapedId =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(asset.assetId)
          : asset.assetId.replace(/"/g, '\\"');
      const tileEl = document.querySelector<HTMLElement>(
        `[data-asset-id="${escapedId}"]`,
      );
      const rect = tileEl?.getBoundingClientRect();
      setViewerOriginRect(
        rect && rect.width > 0 && rect.height > 0
          ? {
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
            }
          : null,
      );
      navigate(`${viewerBasePath}/${asset.assetId}`, {
        state: { fromGallery: true },
      });
    },
    [navigate, viewerBasePath],
  );

  /** Close the viewer: pop history when opened from gallery so Back never re-opens closed photos. */
  const closeViewer = useCallback(() => {
    setViewerOriginRect(null);
    setHiddenHeroAssetId(null);
    if (params.assetId) {
      if (openedFromGallery) {
        navigate(-1);
      } else {
        navigate(galleryBasePath, { replace: true });
      }
    } else {
      feed.setViewerIndex(null);
    }
  }, [navigate, params.assetId, openedFromGallery, galleryBasePath, feed]);

  const activeJob = serverJobs.activeJob;
  const activeVideoJob = videoJobs.activeJob;
  const batchPrefix =
    activeJob && activeJob.count > 1
      ? `${Math.min(activeJob.count, activeJob.completedCount + 1)}/${activeJob.count}`
      : null;

  const videoPct =
    typeof flex.status?.imageGeneration?.progress_percent === "number"
      ? `${Math.round(flex.status.imageGeneration.progress_percent)}%`
      : null;

  const progressLabel = videoJobs.generating
    ? [
        "Video",
        videoPct,
        flex.denoiseEtaSec && flex.denoiseEtaSec > 0
          ? `~${Math.ceil(flex.denoiseEtaSec)}s`
          : null,
      ]
        .filter(Boolean)
        .join(" · ") || "Generating video..."
    : serverJobs.generating
      ? [
          batchPrefix,
          flex.denoiseEtaSec && flex.denoiseEtaSec > 0
            ? `~${Math.ceil(flex.denoiseEtaSec)}s`
            : null,
        ]
          .filter(Boolean)
          .join(" · ") || "Generating..."
      : null;

  const shimmer: ShimmerPlaceholder | null = videoJobs.generating
    ? {
        width: activeVideoJob?.width ?? videoForm.width,
        height: activeVideoJob?.height ?? videoForm.height,
        label: progressLabel ?? "Generating video...",
      }
    : serverJobs.generating
      ? {
          width: activeJob?.width ?? draft.width,
          height: activeJob?.height ?? draft.height,
          label: progressLabel ?? "Generating...",
        }
      : null;

  const pickedAssetIds = useMemo(() => {
    if (pickerTarget === "video-start") {
      return new Set(videoForm.startKeyframe?.assetId ? [videoForm.startKeyframe.assetId] : []);
    }
    if (pickerTarget === "video-mid") {
      return new Set(videoForm.midKeyframe?.assetId ? [videoForm.midKeyframe.assetId] : []);
    }
    if (pickerTarget === "video-end") {
      return new Set(videoForm.endKeyframe?.assetId ? [videoForm.endKeyframe.assetId] : []);
    }
    return new Set(draft.refImages.map((r) => r.assetId).filter((id): id is string => Boolean(id)));
  }, [draft.refImages, pickerTarget, videoForm.endKeyframe, videoForm.midKeyframe, videoForm.startKeyframe]);

  const pickerPrompt =
    pickerTarget === "video-start"
      ? "Tap a photo for Start Frame"
      : pickerTarget === "video-mid"
        ? "Tap a photo for Middle Anchor Frame"
        : pickerTarget === "video-end"
          ? "Tap a photo for End Frame"
        : "Tap a photo to add as reference";

  /** Navigate to a viewer index by asset ID (replace mode for swipe, preserving tab & history state). */
  const navigateToIndex = useCallback(
    (idx: number, _animate?: boolean) => {
      const a = feed.assets[idx];
      if (a) {
        navigate(`${viewerBasePath}/${a.assetId}`, {
          replace: true,
          state: location.state,
        });
      }
    },
    [navigate, feed.assets, viewerBasePath, location.state],
  );

  const handleViewerDelete = useCallback(
    (assetToDelete: GalleryAsset, targetAsset?: GalleryAsset) => {
      pendingViewerAssetRef.current = targetAsset?.assetId ?? null;
      if (targetAsset) {
        navigate(`${viewerBasePath}/${targetAsset.assetId}`, {
          replace: true,
          state: location.state,
        });
      }

      void feed.deleteIds([assetToDelete.assetId]);

      if (targetAsset) {
        // deleteIds clamps the old numeric index. Restore the selected adjacent
        // asset immediately so the base slide cannot briefly show the wrong photo.
        const remaining = feed.assets.filter(
          (asset) => asset.assetId !== assetToDelete.assetId,
        );
        const targetIndex = remaining.findIndex(
          (asset) => asset.assetId === targetAsset.assetId,
        );
        if (targetIndex >= 0) feed.setViewerIndex(targetIndex);
      }
    },
    [feed, navigate],
  );

  const activeViewerAsset =
    feed.viewerIndex !== null ? feed.assets[feed.viewerIndex] ?? null : null;
  const isViewing = activeViewerAsset != null;

  const imageEstimate = useMediaRuntimeEstimate({
    enabled: drawerOpen && sheetTab === "image" && Boolean(draft.model),
    kind: "image",
    model: draft.model,
    width:
      draft.refImages.length > 0 && draft.editSizeMode === "match_ref"
        ? draft.refImages[0]?.width || draft.width
        : draft.width,
    height:
      draft.refImages.length > 0 && draft.editSizeMode === "match_ref"
        ? draft.refImages[0]?.height || draft.height
        : draft.height,
    steps: draft.advanced ? draft.steps : resolveSteps(draft.model, "standard"),
    batchCount: !draft.advanced || draft.randomize ? draft.batchCount : 1,
    refreshKey: timingRefreshKey,
  });

  const videoEstimate = useMediaRuntimeEstimate({
    enabled: drawerOpen && sheetTab === "video" && Boolean(videoForm.model),
    kind: "video",
    model: videoForm.model,
    width: videoForm.width,
    height: videoForm.height,
    numFrames: videoForm.numFrames,
    steps: videoForm.steps.trim() ? Number(videoForm.steps) : undefined,
    twoStage: videoForm.twoStage,
    hasAudio: videoForm.enableAudio,
    refreshKey: timingRefreshKey,
  });

  // Render Reference Mask Editor in-flow inside MainLayout (matching PhotoEditorPage)
  // so it honors the left sidebar and unmounts the heavy gallery DOM/listeners while painting.
  if (maskEditorOpen && maskSourceUrl) {
    return (
      <>
        <MaskEditorScreen
          open={maskEditorOpen}
          sourceUrl={maskSourceUrl}
          sourceAssetId={draft.refImages[0]?.assetId}
          sourceDataUrl={draft.refImages[0]?.dataUrl}
          width={maskSourceDims.width}
          height={maskSourceDims.height}
          initialMaskDataUrl={draft.paintedMaskDataUrl}
          maskDilatePx={draft.maskDilate}
          maskFeatherPx={draft.maskFeather}
          onExport={handleMaskExport}
          onCancel={handleMaskCancel}
        />
        <Portal>
          <Snackbar
            open={Boolean(snackbar)}
            autoHideDuration={6000}
            onClose={() => setSnackbar(null)}
            message={snackbar?.message}
            anchorOrigin={{ horizontal: "center", vertical: "bottom" }}
            sx={{ zIndex: 2300, pb: `calc(88px + env(safe-area-inset-bottom))` }}
          />
        </Portal>
      </>
    );
  }

  return (
    <Box sx={{ position: "relative", width: "100%", height: "100dvh", overflow: "hidden" }}>
      <GalleryView
        assets={feed.assets}
        total={feed.total}
        loading={feed.loading}
        loadingMore={feed.loadingMore}
        hasMore={feed.hasMore}
        error={feed.error}
        trashTab={feed.trashTab}
        mediaFilter={mediaFilter}
        onMediaFilterChange={setMediaFilter}
        hasVideoModels={videoModels.length > 0}
        pickerMode={pickerMode}
        pickerPrompt={pickerPrompt}
        pickedAssetIds={pickedAssetIds}
        shimmer={shimmer}
        uploading={feed.uploading}
        pinnedAssetId={activeViewerAsset?.assetId ?? null}
        hiddenHeroAssetId={hiddenHeroAssetId}
        onTabChange={(isTrash) => {
          setPickerTarget(null);
          feed.setTrashTab(isTrash);
        }}
        onRefresh={handlePullRefresh}
        onLoadMore={feed.loadMore}
        onShimmerClick={() => {
          if (videoJobs.generating) setSheetTab("video");
          else if (serverJobs.generating) setSheetTab("image");
          setDrawerOpen(true);
        }}
        onOpenViewer={openViewer}
        onPickAsset={(asset) => {
          if (pickerTarget === "video-start") {
            setVideoForm((prev) => {
              const step = prev.twoStage ? 64 : 32;
              const area = prev.twoStage ? 1024 * 640 : 768 * 512;
              const maxD = prev.twoStage ? 1536 : 1280;
              const matched =
                prev.sizeMode === "match_ref" && asset.width && asset.height
                  ? computeMatchedVideoDimensions(asset.width, asset.height, step, area, maxD)
                  : { width: prev.width, height: prev.height };
              return {
                ...prev,
                width: matched.width,
                height: matched.height,
                startKeyframe: assetToKeyframe(asset),
              };
            });
            setSheetTab("video");
            setPickerTarget(null);
            setDrawerOpen(true);
            return;
          }
          if (pickerTarget === "video-mid") {
            setVideoForm((prev) => ({ ...prev, midKeyframe: assetToKeyframe(asset) }));
            setSheetTab("video");
            setPickerTarget(null);
            setDrawerOpen(true);
            return;
          }
          if (pickerTarget === "video-end") {
            setVideoForm((prev) => ({ ...prev, endKeyframe: assetToKeyframe(asset) }));
            setSheetTab("video");
            setPickerTarget(null);
            setDrawerOpen(true);
            return;
          }
          draft.setRefImages((prev) =>
            prev.some((r) => r.assetId === asset.assetId) || prev.length >= 4
              ? prev
              : [...prev, assetToRef(asset)],
          );
          setSheetTab("image");
          setPickerTarget(null);
          setDrawerOpen(true);
          notifyIfModelCannotEdit(Boolean(draft.paintedMaskDataUrl));
        }}
        onCancelPicker={() => {
          setPickerTarget(null);
          setDrawerOpen(true);
        }}
        onSelectionModeChange={setSelectionActive}
        onUseSelectedAsRef={(selectedAssets) => {
          draft.setRefImages(selectedAssets.slice(0, 4).map(assetToRef));
          draft.setPaintedMaskDataUrl(null);
          setSheetTab("image");
          setDrawerOpen(true);
          notifyIfModelCannotEdit(false);
        }}
        onAnimateSelected={videoModels.length > 0 ? openAnimateForPhoto : undefined}
        onTransitionSelected={videoModels.length > 0 ? openTransitionForPhotos : undefined}
        onStitchSelected={(clips) => setStitchDialogClips(clips)}
        stitching={stitchingVideos}
        onDownloadAssets={(list) =>
          list.forEach((a, idx) => window.setTimeout(() => triggerAssetDownload(a), idx * 140))
        }
        onBulkDelete={(ids) => void feed.deleteIds(ids)}
        onBulkPurge={(ids) => ids.length > 0 && feed.setConfirmPurge({ kind: "ids", ids })}
        onBulkRestore={(ids) => void feed.restoreIds(ids)}
        onEmptyTrash={() =>
          feed.total > 0 && feed.setConfirmPurge({ kind: "empty-trash", count: feed.total })
        }
        onOpenGenerate={() => {
          draft.setRefImages([]);
          draft.setPaintedMaskDataUrl(null);
          setSheetTab("image");
          setDrawerOpen(true);
        }}
        onOpenGenerateVideo={
          videoModels.length > 0
            ? () => {
                setSheetTab("video");
                setDrawerOpen(true);
              }
            : undefined
        }
        onStartEditFlow={() => {
          feed.setTrashTab(false);
          setDrawerOpen(false);
          setPickerTarget("image-ref");
        }}
        onUploadFiles={(files) => void feed.uploadToGallery(files)}
        onOpenGuide={() => setGuideOpen(true)}
      />

      <CreateFab
        visible={
          !feed.trashTab &&
          !selectionActive &&
          !pickerMode &&
          !drawerOpen &&
          !isViewing
        }
        isMobile={isPhone}
        generating={anyGenerating}
        progressLabel={progressLabel}
        onClick={() => {
          if (videoJobs.generating) setSheetTab("video");
          else if (serverJobs.generating) setSheetTab("image");
          setDrawerOpen(true);
        }}
      />

      <CreateStudioSheet
        open={drawerOpen}
        isMobile={isMobile}
        onClose={() => setDrawerOpen(false)}
        activeTab={sheetTab}
        onTabChange={setSheetTab}
        videoModels={videoModels}
        videoForm={videoForm}
        onVideoFormChange={(patch) => setVideoForm((prev) => ({ ...prev, ...patch }))}
        videoGenerating={videoJobs.generating}
        videoError={videoJobs.jobError}
        onPickVideoKeyframeFromGallery={(target) => {
          feed.setTrashTab(false);
          setDrawerOpen(false);
          setPickerTarget(
            target === "end" ? "video-end" : target === "mid" ? "video-mid" : "video-start",
          );
        }}
        onGenerateVideo={() => void handleGenerateVideo()}
        onCancelVideo={() => void handleCancelVideoJob()}
        imageEstimate={imageEstimate}
        videoEstimate={videoEstimate}
        imageModels={imageModels}
        loras={loras}
        model={draft.model}
        onModelChange={draft.setModel}
        matchedQuality={draft.matchedQuality}
        onQualityChange={draft.applyQuality}
        lora={draft.lora}
        onLoraChange={draft.setLora}
        loraScale={draft.loraScale}
        onLoraScaleChange={draft.setLoraScale}
        advanced={draft.advanced}
        onAdvancedChange={draft.setAdvanced}
        prompt={draft.prompt}
        onPromptChange={draft.setPrompt}
        negativePrompt={draft.negativePrompt}
        onNegativePromptChange={draft.setNegativePrompt}
        width={draft.width}
        height={draft.height}
        onDimensionsChange={(w, h) => {
          draft.setWidth(w);
          draft.setHeight(h);
        }}
        steps={draft.steps}
        onStepsChange={draft.setSteps}
        guidance={draft.guidance}
        onGuidanceChange={draft.setGuidance}
        seed={draft.seed}
        randomize={draft.randomize}
        reusedSeed={draft.reusedSeed}
        onSeedChange={draft.setSeed}
        onRandomizeChange={draft.setRandomize}
        onRollSeed={() => draft.setSeed(Math.floor(Math.random() * 1e9))}
        onLockReusedSeed={draft.lockExactSeed}
        batchCount={draft.batchCount}
        onBatchCountChange={draft.setBatchCount}
        refImages={draft.refImages}
        editSizeMode={draft.editSizeMode}
        onEditSizeModeChange={draft.setEditSizeMode}
        onRemoveRef={(idx) => {
          draft.setRefImages((prev) => prev.filter((_, i) => i !== idx));
          if (idx === 0) draft.setPaintedMaskDataUrl(null);
        }}
        onClearRefs={() => {
          draft.setRefImages([]);
          draft.setPaintedMaskDataUrl(null);
        }}
        onUploadRefs={(files) => void handleUploadRefs(files)}
        onPickFromGallery={() => {
          feed.setTrashTab(false);
          setDrawerOpen(false);
          setPickerTarget("image-ref");
        }}
        paintedMaskDataUrl={draft.paintedMaskDataUrl}
        maskDilate={draft.maskDilate}
        maskFeather={draft.maskFeather}
        onMaskDilateChange={draft.setMaskDilate}
        onMaskFeatherChange={draft.setMaskFeather}
        onOpenMaskEditor={() => {
          if (draft.refImages[0]) openMaskEditorFor(draft.refImages[0].previewUrl);
        }}
        onClearMask={() => draft.setPaintedMaskDataUrl(null)}
        generating={serverJobs.generating}
        activeBatchProgress={batchPrefix ? `Generating ${batchPrefix}...` : undefined}
        cancelling={flex.cancelling}
        isFlexBackend={flex.isFlexBackend}
        flexStatus={flex.status}
        needsHotSwap={flex.needsHotSwap}
        denoiseEtaSec={flex.denoiseEtaSec}
        denoiseSecPerStep={flex.denoiseSecPerStep}
        apiError={serverJobs.jobError || api.error}
        onGenerate={() => void handleGenerate()}
        onCancel={() => void handleCancelJob()}
      />

      {isViewing && (
        <PhotoViewerOverlay
          assets={feed.assets}
          currentIndex={feed.viewerIndex!}
          originRect={viewerOriginRect}
          getCloseTargetRect={getCloseTargetRect}
          onHiddenTileChange={setHiddenHeroAssetId}
          onChangeIndex={navigateToIndex}
          onClose={closeViewer}
          onPhotoToolsAsset={(asset) => {
            navigate(`/gallery/edit/${asset.assetId}`, { state: { asset } });
          }}
          onEditAsset={(asset) => {
            closeViewer();
            draft.setRefImages([assetToRef(asset)]);
            draft.setPaintedMaskDataUrl(null);
            setSheetTab("image");
            setDrawerOpen(true);
            notifyIfModelCannotEdit(false);
          }}
          onAnimateAsset={
            videoModels.length > 0
              ? (asset) => {
                  closeViewer();
                  openAnimateForPhoto(asset);
                }
              : undefined
          }
          onExtendVideoAsset={
            videoModels.length > 0
              ? (asset, capture) => {
                  closeViewer();
                  void openExtendForVideo(asset, capture);
                }
              : undefined
          }
          onTrimVideoAsset={(asset, capture) => {
            closeViewer();
            void openTrimForVideo(asset, capture);
          }}
          onReuseParams={(asset) => {
            if (isVideoAsset(asset)) {
              applyVideoAssetMetadata(asset);
              setSheetTab("video");
            } else {
              draft.applyAssetMetadata(asset);
              setSheetTab("image");
            }
            closeViewer();
            setDrawerOpen(true);
          }}
          onUseSeed={(seedVal) => {
            if (activeViewerAsset && isVideoAsset(activeViewerAsset)) {
              setVideoForm((prev) => ({ ...prev, seed: String(seedVal), randomize: false }));
              draft.setAdvanced(true);
              setSheetTab("video");
            } else {
              draft.lockExactSeed(seedVal);
              setSheetTab("image");
            }
            closeViewer();
            setDrawerOpen(true);
          }}
          onDownload={triggerAssetDownload}
          onDelete={handleViewerDelete}
          onPurge={(a) => feed.setConfirmPurge({ kind: "ids", ids: [a.assetId] })}
          onRestore={(a) => void feed.restoreIds([a.assetId])}
        />
      )}

      <StudioGuideDialog open={guideOpen} onClose={() => setGuideOpen(false)} />

      <TrimContinueDialog
        open={Boolean(trimDialogState)}
        mode={trimDialogState?.mode ?? "trim"}
        videoUrl={trimDialogState?.asset.url ?? null}
        capture={trimDialogState?.capture ?? null}
        busy={trimmingVideo}
        onClose={() => setTrimDialogState(null)}
        onConfirmTrim={(opts) => void handleConfirmTrimDialog(opts)}
        onContinueWithoutTrim={(endFrameDataUrl, endSec) => {
          if (!trimDialogState) return;
          const { asset, capture } = trimDialogState;
          setTrimDialogState(null);
          applyContinueFrameToForm(
            asset,
            {
              dataUrl: endFrameDataUrl || capture.dataUrl,
              width: capture.width,
              height: capture.height,
            },
            `Frame @ ${endSec.toFixed(2)}s (${asset.assetId.slice(0, 8)})`,
          );
        }}
      />

      <StitchClipsDialog
        open={Boolean(stitchDialogClips && stitchDialogClips.length >= 2)}
        clipCount={stitchDialogClips?.length ?? 0}
        clipSizes={
          stitchDialogClips
            ? [...stitchDialogClips]
                .sort((a, b) => a.createdAt - b.createdAt)
                .map((c) => ({ width: c.width, height: c.height }))
            : undefined
        }
        busy={stitchingVideos}
        onClose={() => setStitchDialogClips(null)}
        onConfirm={(opts) => void handleConfirmStitch(opts)}
      />

      <Dialog
        open={Boolean(feed.confirmPurge)}
        onClose={() => feed.setConfirmPurge(null)}
        maxWidth="xs"
        fullWidth
        style={{ zIndex: 1620 }}
        sx={{ zIndex: 1620 }}
      >
        <DialogTitle>
          {feed.confirmPurge?.kind === "empty-trash" ? "Empty trash?" : "Delete permanently?"}
        </DialogTitle>
        <DialogContent>
          <DialogContentText>
            {feed.confirmPurge?.kind === "empty-trash"
              ? `Permanently delete all ${feed.confirmPurge.count} item${feed.confirmPurge.count === 1 ? "" : "s"} in Trash? Files will be removed from disk immediately and cannot be recovered.`
              : feed.confirmPurge
                ? `Permanently delete ${feed.confirmPurge.ids.length} image${feed.confirmPurge.ids.length === 1 ? "" : "s"}? This removes the file${feed.confirmPurge.ids.length === 1 ? "" : "s"} from disk immediately and cannot be undone.`
                : ""}
          </DialogContentText>
        </DialogContent>
        <DialogActions sx={{ px: 2.5, pb: 2 }}>
          <Button onClick={() => feed.setConfirmPurge(null)}>Cancel</Button>
          <Button color="error" variant="contained" onClick={() => void feed.executePurgeConfirm()}>
            Delete permanently
          </Button>
        </DialogActions>
      </Dialog>

      <Portal>
      <Snackbar
        open={Boolean(snackbar)}
        autoHideDuration={6000}
        onClose={() => setSnackbar(null)}
        message={snackbar?.message}
        anchorOrigin={{ horizontal: "center", vertical: "bottom" }}
        sx={{ zIndex: 2300, pb: `calc(88px + env(safe-area-inset-bottom))` }}
        action={
          snackbar?.actionLabel && snackbar.onAction ? (
            <Button
              color="secondary"
              size="small"
              onClick={() => {
                const fn = snackbar.onAction;
                setSnackbar(null);
                fn?.();
              }}
            >
              {snackbar.actionLabel}
            </Button>
          ) : undefined
        }
      />
      </Portal>
    </Box>
  );
};

export default ImageStudio;
