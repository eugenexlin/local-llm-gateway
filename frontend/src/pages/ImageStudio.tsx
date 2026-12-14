import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Snackbar,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { useServerContext } from "../context/ServerContext";
import { useImageApi, type GalleryAsset } from "../hooks/useImageApi";
import { useFlexJobStatus } from "../hooks/useFlexJobStatus";
import { useStudioDraft } from "../hooks/useStudioDraft";
import { readFileAsUploadItem, triggerAssetDownload } from "../utils/studioFileUtils";
import GalleryView from "../components/images/GalleryView";
import PhotoViewerOverlay from "../components/images/PhotoViewerOverlay";
import CreateFab from "../components/images/CreateFab";
import CreateStudioSheet from "../components/images/CreateStudioSheet";
import type { RefImageItem } from "../components/images/studioTools";
import MaskEditorDialog from "../components/images/MaskEditorDialog";
import StudioGuideDialog from "../components/images/StudioGuideDialog";
import type { ShimmerPlaceholder } from "../components/images/GalleryDateSection";

const PAGE_SIZE = 48;

const ImageStudio: React.FC = () => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));
  const isPhone = useMediaQuery(theme.breakpoints.down("sm"));

  const { serverConfig } = useServerContext();
  const imageModels = useMemo(
    () => serverConfig.flatMap((s) => s.models).filter((m) => m.type === "image"),
    [serverConfig],
  );
  const loras = useMemo(() => imageModels.flatMap((m) => m.loras || []), [imageModels]);

  const api = useImageApi();
  const {
    list: listImages,
    upload: uploadImages,
    remove: removeImage,
    removeMany: removeManyImages,
    emptyTrash: emptyTrashApi,
    restoreMany: restoreManyImages,
  } = api;
  const draft = useStudioDraft(imageModels);

  // Gallery state
  const [trashTab, setTrashTab] = useState(false);
  const [assets, setAssets] = useState<GalleryAsset[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [galleryError, setGalleryError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [selectionActive, setSelectionActive] = useState(false);

  // Overlays & modals
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const viewerIndexRef = useRef<number | null>(null);
  viewerIndexRef.current = viewerIndex;

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [maskEditorOpen, setMaskEditorOpen] = useState(false);
  const [maskSourceUrl, setMaskSourceUrl] = useState<string | null>(null);
  const [maskSourceDims, setMaskSourceDims] = useState({ width: 1024, height: 1024 });

  // Active generation & feedback
  const abortRef = useRef<AbortController | null>(null);
  const [liveRequestId, setLiveRequestId] = useState<string | null>(null);
  const [pendingDims, setPendingDims] = useState<{ w: number; h: number } | null>(null);
  const [snackbar, setSnackbar] = useState<{
    message: string;
    actionLabel?: string;
    onAction?: () => void;
  } | null>(null);
  const [confirmPurge, setConfirmPurge] = useState<
    { kind: "ids"; ids: string[] } | { kind: "empty-trash"; count: number } | null
  >(null);

  const flex = useFlexJobStatus({
    modelName: draft.model,
    requestId: liveRequestId,
    active: api.generating,
  });

  const fetchGallery = useCallback(
    async (offset: number, append: boolean, forTrash: boolean) => {
      if (append) setLoadingMore(true);
      else setLoading(true);
      try {
        const res = await listImages({
          limit: PAGE_SIZE,
          offset,
          onlyDeleted: forTrash || undefined,
        });
        setTotal(res.total);
        setAssets((prev) => {
          if (!append) return res.assets;
          const seen = new Set(prev.map((a) => a.assetId));
          const merged = [...prev];
          for (const item of res.assets) {
            if (!seen.has(item.assetId)) merged.push(item);
          }
          return merged;
        });
        setGalleryError(null);
        return res.assets;
      } catch (e) {
        setGalleryError(e instanceof Error ? e.message : String(e));
        return [];
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [listImages],
  );

  useEffect(() => {
    setViewerIndex(null);
    void fetchGallery(0, false, trashTab);
  }, [trashTab, fetchGallery]);

  const hasMore = assets.length < total;
  const handleLoadMore = useCallback(() => {
    if (!hasMore || loading || loadingMore) return;
    void fetchGallery(assets.length, true, trashTab);
  }, [assets.length, fetchGallery, hasMore, loading, loadingMore, trashTab]);

  const openMaskEditorFor = useCallback((url: string) => {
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

  const handleUploadToGallery = useCallback(
    async (files: FileList) => {
      setUploading(true);
      try {
        const items = await Promise.all(Array.from(files).slice(0, 20).map(readFileAsUploadItem));
        const uploaded = await uploadImages(items);
        if (trashTab) {
          setTrashTab(false);
        } else {
          setAssets((prev) => [...uploaded, ...prev]);
          setTotal((t) => t + uploaded.length);
        }
        setSnackbar({
          message: `Uploaded ${uploaded.length} image${uploaded.length === 1 ? "" : "s"} to gallery`,
        });
      } catch (e) {
        setSnackbar({ message: e instanceof Error ? e.message : "Upload failed" });
      } finally {
        setUploading(false);
      }
    },
    [uploadImages, trashTab],
  );

  const handleUploadRefs = useCallback(
    async (files: FileList) => {
      const items = await Promise.all(Array.from(files).slice(0, 4).map(readFileAsUploadItem));
      draft.setRefImages((prev) => {
        const next = [...prev];
        for (const item of items) {
          if (next.length >= 4) break;
          next.push({ previewUrl: item.dataUrl, dataUrl: item.dataUrl, name: item.name || "upload.png" });
        }
        return next;
      });
    },
    [draft],
  );

  const handleGenerate = async () => {
    const abortController = new AbortController();
    abortRef.current = abortController;

    const width = draft.width;
    const height = draft.height;
    setPendingDims({ w: width, h: height });

    try {
      const useRandomSeed = !draft.advanced || draft.randomize;
      const effectiveSeed = useRandomSeed ? Math.floor(Math.random() * 1e9) : draft.seed;
      if (!useRandomSeed) draft.setSeed(effectiveSeed);

      const hasRefs = draft.refImages.length > 0;
      const result = hasRefs
        ? await api.edit({
            model: draft.model,
            prompt: draft.prompt,
            images: draft.refImages.map((r) =>
              r.assetId ? { assetId: r.assetId } : { dataUrl: r.dataUrl! },
            ),
            ...(draft.paintedMaskDataUrl
              ? {
                  mask: draft.paintedMaskDataUrl,
                  mask_dilate_px: draft.maskDilate,
                  mask_feather_px: draft.maskFeather,
                }
              : {}),
            steps: draft.steps,
            guidance_scale: draft.guidance,
            seed: effectiveSeed,
            ...(draft.lora ? { lora: draft.lora, lora_scale: draft.loraScale } : {}),
            ...(draft.negativePrompt ? { negative_prompt: draft.negativePrompt } : {}),
          })
        : await api.generate({
            model: draft.model,
            prompt: draft.prompt,
            width,
            height,
            steps: draft.steps,
            guidance_scale: draft.guidance,
            seed: effectiveSeed,
            ...(draft.lora ? { lora: draft.lora, lora_scale: draft.loraScale } : {}),
            ...(draft.negativePrompt ? { negative_prompt: draft.negativePrompt } : {}),
          });

      if (abortController.signal.aborted) return;
      setLiveRequestId(result.gatewayRequestId || null);

      const targetAssetId = result.assets[0]?.assetId;
      if (trashTab) setTrashTab(false);
      const freshAssets = await fetchGallery(0, false, false);
      const newIdx = targetAssetId
        ? freshAssets.findIndex((a) => a.assetId === targetAssetId)
        : 0;

      if (viewerIndexRef.current !== null && newIdx >= 0) {
        setSnackbar({
          message: "Image ready",
          actionLabel: "View",
          onAction: () => {
            setDrawerOpen(false);
            setViewerIndex(newIdx);
          },
        });
      } else if (newIdx >= 0) {
        setDrawerOpen(false);
        setViewerIndex(newIdx);
      }
    } catch (e: unknown) {
      if ((e as Error)?.name !== "AbortError") console.error(e);
    } finally {
      abortRef.current = null;
      setPendingDims(null);
    }
  };

  const handleDeleteIds = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      const prevAssets = assets;
      const remaining = assets.filter((a) => !idSet.has(a.assetId));
      setAssets(remaining);
      setTotal((t) => Math.max(0, t - ids.length));
      if (viewerIndex !== null) {
        setViewerIndex(remaining.length === 0 ? null : Math.min(viewerIndex, remaining.length - 1));
      }
      try {
        if (ids.length === 1) await removeImage(ids[0]);
        else await removeManyImages(ids);
        setSnackbar({
          message: `Moved ${ids.length} image${ids.length === 1 ? "" : "s"} to Trash`,
          actionLabel: "Undo",
          onAction: () => void restoreManyImages(ids).then(() => fetchGallery(0, false, trashTab)),
        });
      } catch (e) {
        setAssets(prevAssets);
        setTotal((t) => t + ids.length);
        setSnackbar({ message: e instanceof Error ? e.message : "Delete failed" });
      }
    },
    [assets, fetchGallery, removeImage, removeManyImages, restoreManyImages, trashTab, viewerIndex],
  );

  const handleRestoreIds = useCallback(
    async (ids: string[]) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      const remaining = assets.filter((a) => !idSet.has(a.assetId));
      setAssets(remaining);
      setTotal((t) => Math.max(0, t - ids.length));
      if (viewerIndex !== null) {
        setViewerIndex(remaining.length === 0 ? null : Math.min(viewerIndex, remaining.length - 1));
      }
      await restoreManyImages(ids);
      setSnackbar({ message: `Restored ${ids.length} image${ids.length === 1 ? "" : "s"}` });
    },
    [assets, restoreManyImages, viewerIndex],
  );

  const executePurgeConfirm = useCallback(async () => {
    const req = confirmPurge;
    if (!req) return;
    setConfirmPurge(null);

    if (req.kind === "empty-trash") {
      try {
        const deleted = await emptyTrashApi();
        setAssets([]);
        setTotal(0);
        setViewerIndex(null);
        setSnackbar({
          message: `Permanently deleted ${deleted} image${deleted === 1 ? "" : "s"}`,
        });
      } catch (e) {
        setSnackbar({ message: e instanceof Error ? e.message : "Failed to empty trash" });
      }
      return;
    }

    const ids = req.ids;
    const idSet = new Set(ids);
    const prevAssets = assets;
    const remaining = assets.filter((a) => !idSet.has(a.assetId));
    setAssets(remaining);
    setTotal((t) => Math.max(0, t - ids.length));
    if (viewerIndex !== null) {
      setViewerIndex(remaining.length === 0 ? null : Math.min(viewerIndex, remaining.length - 1));
    }
    try {
      if (ids.length === 1) await removeImage(ids[0], true);
      else await removeManyImages(ids, true);
      setSnackbar({
        message: `Permanently deleted ${ids.length} image${ids.length === 1 ? "" : "s"}`,
      });
    } catch (e) {
      setAssets(prevAssets);
      setTotal((t) => t + ids.length);
      setSnackbar({ message: e instanceof Error ? e.message : "Permanent delete failed" });
    }
  }, [assets, confirmPurge, emptyTrashApi, removeImage, removeManyImages, viewerIndex]);

  const assetToRef = (a: GalleryAsset): RefImageItem => ({
    assetId: a.assetId,
    previewUrl: a.url,
    name: `gallery-${a.assetId.slice(0, 6)}`,
  });

  const progressLabel = api.generating
    ? flex.denoiseEtaSec && flex.denoiseEtaSec > 0
      ? `~${Math.ceil(flex.denoiseEtaSec)}s left`
      : "Generating..."
    : null;

  const shimmer: ShimmerPlaceholder | null = api.generating
    ? { width: pendingDims?.w ?? 1024, height: pendingDims?.h ?? 1024, label: progressLabel ?? "Generating..." }
    : null;

  const pickedAssetIds = useMemo(
    () => new Set(draft.refImages.map((r) => r.assetId).filter((id): id is string => Boolean(id))),
    [draft.refImages],
  );

  return (
    <Box sx={{ position: "relative", width: "100%", height: "100dvh", overflow: "hidden" }}>
      <GalleryView
        assets={assets}
        total={total}
        loading={loading}
        loadingMore={loadingMore}
        hasMore={hasMore}
        error={galleryError}
        trashTab={trashTab}
        pickerMode={pickerMode}
        pickedAssetIds={pickedAssetIds}
        shimmer={shimmer}
        uploading={uploading}
        onTabChange={(isTrash) => {
          setPickerMode(false);
          setTrashTab(isTrash);
        }}
        onLoadMore={handleLoadMore}
        onOpenViewer={(asset) => {
          const idx = assets.findIndex((a) => a.assetId === asset.assetId);
          if (idx >= 0) setViewerIndex(idx);
        }}
        onPickAsset={(asset) => {
          draft.setRefImages((prev) =>
            prev.some((r) => r.assetId === asset.assetId) || prev.length >= 4
              ? prev
              : [...prev, assetToRef(asset)],
          );
          setPickerMode(false);
          setDrawerOpen(true);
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
        }}
        onDownloadAssets={(list) =>
          list.forEach((a, idx) => window.setTimeout(() => triggerAssetDownload(a), idx * 140))
        }
        onBulkDelete={(ids) => void handleDeleteIds(ids)}
        onBulkPurge={(ids) => ids.length > 0 && setConfirmPurge({ kind: "ids", ids })}
        onBulkRestore={(ids) => void handleRestoreIds(ids)}
        onEmptyTrash={() => total > 0 && setConfirmPurge({ kind: "empty-trash", count: total })}
        onOpenGenerate={() => {
          draft.setRefImages([]);
          draft.setPaintedMaskDataUrl(null);
          setDrawerOpen(true);
        }}
        onStartEditFlow={() => {
          setTrashTab(false);
          setDrawerOpen(false);
          setPickerMode(true);
        }}
        onUploadFiles={(files) => void handleUploadToGallery(files)}
        onOpenGuide={() => setGuideOpen(true)}
      />

      <CreateFab
        visible={!trashTab && !selectionActive && !pickerMode && !drawerOpen && viewerIndex === null}
        isMobile={isPhone}
        generating={api.generating}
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
        quality={draft.quality}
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
        onSeedChange={draft.setSeed}
        onRandomizeChange={draft.setRandomize}
        onRollSeed={() => draft.setSeed(Math.floor(Math.random() * 1e9))}
        refImages={draft.refImages}
        onRemoveRef={(idx) => {
          draft.setRefImages((prev) => prev.filter((_, i) => i !== idx));
          if (idx === 0) draft.setPaintedMaskDataUrl(null);
        }}
        onUploadRefs={(files) => void handleUploadRefs(files)}
        onPickFromGallery={() => {
          setTrashTab(false);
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
        generating={api.generating}
        cancelling={flex.cancelling}
        isFlexBackend={flex.isFlexBackend}
        flexStatus={flex.status}
        needsHotSwap={flex.needsHotSwap}
        denoiseEtaSec={flex.denoiseEtaSec}
        denoiseSecPerStep={flex.denoiseSecPerStep}
        apiError={api.error}
        onGenerate={() => void handleGenerate()}
        onCancel={() => {
          abortRef.current?.abort();
          void flex.cancelJob();
          setPendingDims(null);
        }}
      />

      {viewerIndex !== null && assets[viewerIndex] && (
        <PhotoViewerOverlay
          assets={assets}
          currentIndex={viewerIndex}
          onChangeIndex={setViewerIndex}
          onClose={() => setViewerIndex(null)}
          onEditAsset={(asset) => {
            setViewerIndex(null);
            draft.setRefImages([assetToRef(asset)]);
            draft.setPaintedMaskDataUrl(null);
            setDrawerOpen(true);
          }}
          onPaintMaskAsset={(asset) => {
            setViewerIndex(null);
            draft.setRefImages([assetToRef(asset)]);
            draft.setPaintedMaskDataUrl(null);
            openMaskEditorFor(asset.url);
          }}
          onReuseParams={(asset) => {
            draft.applyAssetMetadata(asset);
            setViewerIndex(null);
            setDrawerOpen(true);
          }}
          onDownload={triggerAssetDownload}
          onDelete={(a) => void handleDeleteIds([a.assetId])}
          onPurge={(a) => setConfirmPurge({ kind: "ids", ids: [a.assetId] })}
          onRestore={(a) => void handleRestoreIds([a.assetId])}
        />
      )}

      {maskEditorOpen && maskSourceUrl && (
        <MaskEditorDialog
          open={maskEditorOpen}
          sourceUrl={maskSourceUrl}
          width={maskSourceDims.width}
          height={maskSourceDims.height}
          initialMaskDataUrl={draft.paintedMaskDataUrl}
          maskDilatePx={draft.maskDilate}
          maskFeatherPx={draft.maskFeather}
          onExport={handleMaskExport}
          onCancel={() => {
            setMaskEditorOpen(false);
            setDrawerOpen(true);
          }}
        />
      )}

      <StudioGuideDialog open={guideOpen} onClose={() => setGuideOpen(false)} />

      {/* Permanent Delete / Empty Trash Confirmation Dialog */}
      <Dialog
        open={Boolean(confirmPurge)}
        onClose={() => setConfirmPurge(null)}
        maxWidth="xs"
        fullWidth
        style={{ zIndex: 1620 }}
        sx={{ zIndex: 1620 }}
      >
        <DialogTitle>
          {confirmPurge?.kind === "empty-trash"
            ? "Empty trash?"
            : "Delete permanently?"}
        </DialogTitle>
        <DialogContent>
          <DialogContentText>
            {confirmPurge?.kind === "empty-trash"
              ? `Permanently delete all ${confirmPurge.count} item${confirmPurge.count === 1 ? "" : "s"} in Trash? Files will be removed from disk immediately and cannot be recovered.`
              : confirmPurge
                ? `Permanently delete ${confirmPurge.ids.length} image${confirmPurge.ids.length === 1 ? "" : "s"}? This removes the file${confirmPurge.ids.length === 1 ? "" : "s"} from disk immediately and cannot be undone.`
                : ""}
          </DialogContentText>
        </DialogContent>
        <DialogActions sx={{ px: 2.5, pb: 2 }}>
          <Button onClick={() => setConfirmPurge(null)}>Cancel</Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => void executePurgeConfirm()}
          >
            Delete permanently
          </Button>
        </DialogActions>
      </Dialog>

      <Snackbar
        open={Boolean(snackbar)}
        autoHideDuration={6000}
        onClose={() => setSnackbar(null)}
        message={snackbar?.message}
        sx={{ zIndex: 1650 }}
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
    </Box>
  );
};

export default ImageStudio;
