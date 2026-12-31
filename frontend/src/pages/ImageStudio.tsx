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
import { useImageApi, type GalleryAsset, type ImageJobSnapshot } from "../hooks/useImageApi";
import { useFlexJobStatus } from "../hooks/useFlexJobStatus";
import { useGalleryFeed, type GallerySnackbar } from "../hooks/useGalleryFeed";
import { useServerImageJobs } from "../hooks/useServerImageJobs";
import { useStudioDraft } from "../hooks/useStudioDraft";
import { resolveSteps } from "../utils/imageModelPresets";
import {
  getModelCapabilityValidationError,
  pickEditCapableModel,
} from "../utils/imageModelCapabilities";
import { readFileAsUploadItem, triggerAssetDownload } from "../utils/studioFileUtils";
import GalleryView from "../components/images/GalleryView";
import PhotoViewerOverlay from "../components/images/PhotoViewerOverlay";
import type { HeroRect } from "../components/images/useHeroTransition";
import CreateFab from "../components/images/CreateFab";
import CreateStudioSheet from "../components/images/CreateStudioSheet";
import type { RefImageItem } from "../components/images/studioTools";
import MaskEditorScreen from "../components/images/MaskEditorScreen";
import StudioGuideDialog from "../components/images/StudioGuideDialog";
import type { ShimmerPlaceholder } from "../components/images/GalleryDateSection";

const ImageStudio: React.FC = () => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));
  const isPhone = useMediaQuery(theme.breakpoints.down("sm"));

  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams<{ assetId?: string }>();
  const isTrashRoute = location.pathname.startsWith("/images/trash");
  const galleryBasePath = isTrashRoute ? "/images/trash" : "/images";
  const viewerBasePath = isTrashRoute ? "/images/trash/view" : "/images/view";
  const openedFromGallery = Boolean(
    (location.state as { fromGallery?: boolean } | null)?.fromGallery,
  );

  const { serverConfig } = useServerContext();
  const imageModels = useMemo(
    () => serverConfig.flatMap((s) => s.models).filter((m) => m.type === "image"),
    [serverConfig],
  );
  const loras = useMemo(() => imageModels.flatMap((m) => m.loras || []), [imageModels]);

  const api = useImageApi();
  const draft = useStudioDraft(imageModels);

  const [snackbar, setSnackbar] = useState<GallerySnackbar | null>(null);


  const [selectionActive, setSelectionActive] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [maskEditorOpen, setMaskEditorOpen] = useState(false);
  const [maskSourceUrl, setMaskSourceUrl] = useState<string | null>(null);
  const [maskSourceDims, setMaskSourceDims] = useState({ width: 1024, height: 1024 });
  const [viewerOriginRect, setViewerOriginRect] = useState<HeroRect | null>(null);
  const [hiddenHeroAssetId, setHiddenHeroAssetId] = useState<string | null>(null);

  const handleTrashRouteChange = useCallback(
    (isTrash: boolean) => {
      const target = isTrash ? "/images/trash" : "/images";
      if (location.pathname !== target) {
        navigate(target);
      }
    },
    [location.pathname, navigate],
  );

  const feed = useGalleryFeed({
    trashTab: isTrashRoute,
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
                navigate(`/images/view/${targetId}`, { state: { fromGallery: true } });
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
            navigate(`/images/view/${targetId}`, { state: { fromGallery: true } });
          },
        });
      } else if (openViewer) {
        setDrawerOpen(false);
        navigate(`/images/view/${targetId}`, { state: { fromGallery: true } });
      }
    },
    [feed, navigate],
  );

  const serverJobs = useServerImageJobs({
    listJobs: api.listJobs,
    startJobApi: api.startJob,
    cancelServerJobApi: api.cancelServerJob,
    onAssetsProduced: feed.prependAssets,
    onJobCompleted: (job) => void handleServerJobCompleted(job),
    onJobFailed: (msg) => setSnackbar({ message: msg }),
  });

  const flex = useFlexJobStatus({
    modelName: serverJobs.activeJob?.model || draft.model,
    requestId: serverJobs.activeJob?.activeGatewayRequestId ?? null,
    active: serverJobs.generating,
  });

  const handlePullRefresh = useCallback(async () => {
    await Promise.all([
      feed.fetchGallery(0, false, feed.trashTab, true),
      serverJobs.syncJobsNow(),
    ]);
  }, [feed, serverJobs]);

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
  const batchPrefix =
    activeJob && activeJob.count > 1
      ? `${Math.min(activeJob.count, activeJob.completedCount + 1)}/${activeJob.count}`
      : null;

  const progressLabel = serverJobs.generating
    ? [
        batchPrefix,
        flex.denoiseEtaSec && flex.denoiseEtaSec > 0
          ? `~${Math.ceil(flex.denoiseEtaSec)}s`
          : null,
      ]
        .filter(Boolean)
        .join(" · ") || "Generating..."
    : null;

  const shimmer: ShimmerPlaceholder | null = serverJobs.generating
    ? {
        width: activeJob?.width ?? draft.width,
        height: activeJob?.height ?? draft.height,
        label: progressLabel ?? "Generating...",
      }
    : null;

  const pickedAssetIds = useMemo(
    () => new Set(draft.refImages.map((r) => r.assetId).filter((id): id is string => Boolean(id))),
    [draft.refImages],
  );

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
        pickerMode={pickerMode}
        pickedAssetIds={pickedAssetIds}
        shimmer={shimmer}
        uploading={feed.uploading}
        pinnedAssetId={activeViewerAsset?.assetId ?? null}
        hiddenHeroAssetId={hiddenHeroAssetId}
        onTabChange={(isTrash) => {
          setPickerMode(false);
          feed.setTrashTab(isTrash);
        }}
        onRefresh={handlePullRefresh}
        onLoadMore={feed.loadMore}
        onShimmerClick={() => setDrawerOpen(true)}
        onOpenViewer={openViewer}
        onPickAsset={(asset) => {
          draft.setRefImages((prev) =>
            prev.some((r) => r.assetId === asset.assetId) || prev.length >= 4
              ? prev
              : [...prev, assetToRef(asset)],
          );
          setPickerMode(false);
          setDrawerOpen(true);
          notifyIfModelCannotEdit(Boolean(draft.paintedMaskDataUrl));
        }}
        onCancelPicker={() => {
          setPickerMode(false);
          setDrawerOpen(true);
        }}
        onSelectionModeChange={setSelectionActive}
        onUseSelectedAsRef={(selectedAssets) => {
          draft.setRefImages(selectedAssets.slice(0, 4).map(assetToRef));
          draft.setPaintedMaskDataUrl(null);
          setDrawerOpen(true);
          notifyIfModelCannotEdit(false);
        }}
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
          setDrawerOpen(true);
        }}
        onStartEditFlow={() => {
          feed.setTrashTab(false);
          setDrawerOpen(false);
          setPickerMode(true);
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
        generating={serverJobs.generating}
        progressLabel={progressLabel}
        onClick={() => setDrawerOpen(true)}
      />

      <CreateStudioSheet
        open={drawerOpen}
        isMobile={isMobile}
        onClose={() => setDrawerOpen(false)}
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
          setPickerMode(true);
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
            navigate(`/images/edit/${asset.assetId}`, { state: { asset } });
          }}
          onEditAsset={(asset) => {
            closeViewer();
            draft.setRefImages([assetToRef(asset)]);
            draft.setPaintedMaskDataUrl(null);
            setDrawerOpen(true);
            notifyIfModelCannotEdit(false);
          }}
          onReuseParams={(asset) => {
            draft.applyAssetMetadata(asset);
            closeViewer();
            setDrawerOpen(true);
          }}
          onUseSeed={(seedVal) => {
            draft.lockExactSeed(seedVal);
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
