import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Skeleton,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import FileUploadIcon from "@mui/icons-material/FileUpload";
import ImageIcon from "@mui/icons-material/Image";
import MovieIcon from "@mui/icons-material/Movie";
import RefreshIcon from "@mui/icons-material/Refresh";
import { isVideoAsset, type GalleryAsset, type GalleryMediaFilter } from "../../hooks/useImageApi";
import { groupAssetsByDate } from "../../utils/justifiedLayout";
import { useGallerySelection } from "../../hooks/useGallerySelection";
import { usePinchColumns } from "../../hooks/usePinchColumns";
import { usePullToRefresh } from "../../hooks/usePullToRefresh";
import { sharedFrostGlassStyle } from "../../utils/styles";
import GalleryDateSection, { type ShimmerPlaceholder } from "./GalleryDateSection";
import GalleryHeaderBar from "./GalleryHeaderBar";
import SelectionActionBar from "./SelectionActionBar";

export interface GalleryViewProps {
  assets: GalleryAsset[];
  total: number;
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  error: string | null;
  trashTab: boolean;
  mediaFilter: GalleryMediaFilter;
  onMediaFilterChange: (next: GalleryMediaFilter) => void;
  hasVideoModels: boolean;
  pickerMode: boolean;
  pickerPrompt?: string;
  pickedAssetIds: Set<string>;
  shimmer?: ShimmerPlaceholder | null;
  uploading?: boolean;
  pinnedAssetId?: string | null;
  hiddenHeroAssetId?: string | null;
  onTabChange: (trash: boolean) => void;
  onRefresh: () => Promise<void>;
  onLoadMore: () => void;
  onShimmerClick: () => void;
  onOpenViewer: (asset: GalleryAsset, flatIndex: number) => void;
  onPickAsset: (asset: GalleryAsset) => void;
  onCancelPicker: () => void;
  onSelectionModeChange: (active: boolean) => void;
  onUseSelectedAsRef: (assets: GalleryAsset[]) => void;
  onAnimateSelected?: (asset: GalleryAsset) => void;
  onTransitionSelected?: (startAsset: GalleryAsset, endAsset: GalleryAsset) => void;
  onStitchSelected?: (videoAssets: GalleryAsset[]) => void;
  stitching?: boolean;
  onDownloadAssets: (assets: GalleryAsset[]) => void;
  onBulkDelete: (assetIds: string[]) => void;
  onBulkPurge: (assetIds: string[]) => void;
  onBulkRestore: (assetIds: string[]) => void;
  onEmptyTrash: () => void;
  onOpenGenerate: () => void;
  onOpenGenerateVideo?: () => void;
  onStartEditFlow: () => void;
  onUploadFiles: (files: FileList) => void;
  onOpenGuide: () => void;
}

const GalleryView: React.FC<GalleryViewProps> = ({
  assets,
  total,
  loading,
  loadingMore,
  hasMore,
  error,
  trashTab,
  mediaFilter,
  onMediaFilterChange,
  hasVideoModels,
  pickerMode,
  pickerPrompt,
  pickedAssetIds,
  shimmer,
  uploading = false,
  pinnedAssetId = null,
  hiddenHeroAssetId = null,
  onTabChange,
  onRefresh,
  onLoadMore,
  onShimmerClick,
  onOpenViewer,
  onPickAsset,
  onCancelPicker,
  onSelectionModeChange,
  onUseSelectedAsRef,
  onAnimateSelected,
  onTransitionSelected,
  onStitchSelected,
  stitching = false,
  onDownloadAssets,
  onBulkDelete,
  onBulkPurge,
  onBulkRestore,
  onEmptyTrash,
  onOpenGenerate,
  onOpenGenerateVideo,
  onStartEditFlow,
  onUploadFiles,
  onOpenGuide,
}) => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const canHover = useMediaQuery("(hover: hover) and (pointer: fine)");

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const [containerWidth, setContainerWidth] = useState(0);
  const [scrollState, setScrollState] = useState({ top: 0, height: 900 });
  const [searchQuery, setSearchQuery] = useState("");
  const [dimensionOverrides, setDimensionOverrides] = useState<
    Record<string, { width: number; height: number }>
  >({});

  useEffect(() => {
    const el = gridContainerRef.current;
    if (!el) return;
    const update = () => setContainerWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const sc = scrollContainerRef.current;
    if (!sc) return;
    let rafId: number | null = null;
    const sync = () => {
      rafId = null;
      const top = sc.scrollTop;
      const height = sc.clientHeight || window.innerHeight || 900;
      setScrollState((prev) =>
        Math.abs(prev.top - top) < 24 && Math.abs(prev.height - height) < 4
          ? prev
          : { top, height },
      );
    };
    const onScroll = () => {
      if (rafId === null) rafId = requestAnimationFrame(sync);
    };
    sync();
    sc.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(sync);
    ro.observe(sc);
    return () => {
      sc.removeEventListener("scroll", onScroll);
      ro.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  const visibleAssets = useMemo(() => {
    const base = pickerMode ? assets.filter((a) => !isVideoAsset(a)) : assets;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter((a) => {
      const prompt = typeof a.metadata?.prompt === "string" ? a.metadata.prompt.toLowerCase() : "";
      const model = typeof a.metadata?.model === "string" ? a.metadata.model.toLowerCase() : "";
      const name =
        typeof a.metadata?.originalName === "string"
          ? a.metadata.originalName.toLowerCase()
          : "";
      return prompt.includes(q) || model.includes(q) || name.includes(q);
    });
  }, [assets, pickerMode, searchQuery]);

  const dateGroups = useMemo(() => {
    const grouped = groupAssetsByDate(visibleAssets, trashTab);
    if (shimmer && !trashTab && (grouped.length === 0 || grouped[0].label !== "Today")) {
      grouped.unshift({ dateKey: "today-pending", label: "Today", assets: [] });
    }
    return grouped;
  }, [visibleAssets, trashTab, shimmer]);

  const orderedAssets = useMemo(
    () => dateGroups.flatMap((g) => g.assets),
    [dateGroups],
  );

  const selection = useGallerySelection({
    assets: orderedAssets,
    pickerMode,
    scrollContainerRef,
    gridContainerRef,
    onOpenViewer,
    onPickAsset,
  });

  useEffect(() => {
    onSelectionModeChange(selection.selectionMode);
  }, [selection.selectionMode, onSelectionModeChange]);

  const { cols: mobileCols, pinchScale, showIndicator } = usePinchColumns({
    enabled: isMobile && !selection.isDragSelecting,
    gridContainerRef,
    scrollContainerRef,
  });

  const pull = usePullToRefresh({
    enabled: !selection.isDragSelecting && !pickerMode,
    scrollContainerRef,
    onRefresh,
  });

  useEffect(() => {
    const sentinel = sentinelRef.current;
    const root = scrollContainerRef.current;
    if (!sentinel || !root || !hasMore || loading || loadingMore) return;

    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) onLoadMore();
      },
      { root, rootMargin: "320px 0px" },
    );
    io.observe(sentinel);
    return () => io.disconnect();
  }, [hasMore, loading, loadingMore, onLoadMore]);

  const selectedAssets = useMemo(
    () => orderedAssets.filter((a) => selection.selected.has(a.assetId)),
    [orderedAssets, selection.selected],
  );

  const selectedPhotos = useMemo(
    () => selectedAssets.filter((a) => !isVideoAsset(a)),
    [selectedAssets],
  );
  const selectedVideos = useMemo(
    () => selectedAssets.filter((a) => isVideoAsset(a)),
    [selectedAssets],
  );
  const allSelectedArePhotos =
    selectedAssets.length > 0 && selectedPhotos.length === selectedAssets.length;
  const allSelectedAreVideos =
    selectedAssets.length > 0 && selectedVideos.length === selectedAssets.length;
  const canUseAsRef = !trashTab && allSelectedArePhotos && selectedPhotos.length <= 4;
  const canAnimate = !trashTab && hasVideoModels && allSelectedArePhotos && selectedPhotos.length === 1;
  const canTransition = !trashTab && hasVideoModels && allSelectedArePhotos && selectedPhotos.length === 2;
  const canStitch = !trashTab && allSelectedAreVideos && selectedVideos.length >= 2 && selectedVideos.length <= 8;

  const allSelected =
    orderedAssets.length > 0 && selection.selected.size === orderedAssets.length;

  const handleNaturalDimensions = (assetId: string, width: number, height: number) => {
    setDimensionOverrides((prev) => {
      const existing = prev[assetId];
      if (existing && existing.width === width && existing.height === height) return prev;
      return { ...prev, [assetId]: { width, height } };
    });
  };

  let runningIndex = 0;

  return (
    <Box
      ref={scrollContainerRef}
      data-gallery-scroll-container="true"
      sx={{
        position: "relative",
        height: "100dvh",
        width: "100%",
        overflowY: "auto",
        overflowX: "hidden",
        overscrollBehavior: "contain",
        pb: selection.selectionMode && isMobile ? "96px" : "92px",
      }}
    >
      <input
        ref={uploadInputRef}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/webp,image/gif"
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onUploadFiles(e.target.files);
            e.target.value = "";
          }
        }}
      />

      <SelectionActionBar
        selectedCount={selection.selected.size}
        allSelected={allSelected}
        isTrash={trashTab}
        isMobile={isMobile}
        canUseAsRef={canUseAsRef}
        canAnimate={canAnimate}
        canTransition={canTransition}
        canStitch={canStitch}
        stitching={stitching}
        onClear={selection.clearSelection}
        onSelectAllToggle={() => (allSelected ? selection.clearSelection() : selection.selectAll())}
        onUseAsRef={() => {
          onUseSelectedAsRef(selectedPhotos);
          selection.clearSelection();
        }}
        onAnimate={
          onAnimateSelected
            ? () => {
                if (selectedPhotos[0]) onAnimateSelected(selectedPhotos[0]);
                selection.clearSelection();
              }
            : undefined
        }
        onTransition={
          onTransitionSelected
            ? () => {
                if (selectedPhotos[0] && selectedPhotos[1]) {
                  onTransitionSelected(selectedPhotos[0], selectedPhotos[1]);
                }
                selection.clearSelection();
              }
            : undefined
        }
        onStitch={
          onStitchSelected
            ? () => {
                if (selectedVideos.length >= 2) {
                  onStitchSelected(selectedVideos);
                }
                selection.clearSelection();
              }
            : undefined
        }
        onDownload={() => onDownloadAssets(selectedAssets)}
        onDelete={() => {
          onBulkDelete(selectedAssets.map((a) => a.assetId));
          selection.clearSelection();
        }}
        onPurge={() => {
          onBulkPurge(selectedAssets.map((a) => a.assetId));
          selection.clearSelection();
        }}
        onRestore={() => {
          onBulkRestore(selectedAssets.map((a) => a.assetId));
          selection.clearSelection();
        }}
      />

      <GalleryHeaderBar
        isMobile={isMobile}
        trashTab={trashTab}
        total={total}
        hasAssets={orderedAssets.length > 0}
        uploading={uploading}
        pickerMode={pickerMode}
        pickerPrompt={pickerPrompt}
        mediaFilter={mediaFilter}
        onMediaFilterChange={onMediaFilterChange}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onTabChange={onTabChange}
        onEmptyTrash={onEmptyTrash}
        onCancelPicker={onCancelPicker}
        onOpenGenerate={onOpenGenerate}
        onTriggerUpload={() => uploadInputRef.current?.click()}
        onStartEditFlow={onStartEditFlow}
        onOpenGuide={onOpenGuide}
      />

      {/* Floating mobile pinch-to-zoom density pill */}
      {isMobile && showIndicator && (
        <Box
          sx={{
            position: "fixed",
            top: 68,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 1130,
            px: 1.5,
            py: 0.5,
            borderRadius: "9999px",
            bgcolor: "rgba(0, 0, 0, 0.72)",
            color: "#fff",
            backdropFilter: "blur(8px)",
            pointerEvents: "none",
          }}
        >
          <Typography variant="caption" sx={{ fontWeight: 600 }}>
            {mobileCols} columns
          </Typography>
        </Box>
      )}

      {/* Pull-to-refresh indicator */}
      {(pull.pullDistance > 0 || pull.refreshing) && (
        <Box
          sx={{
            position: "fixed",
            top: 60,
            left: "50%",
            transform: `translate(-50%, ${Math.max(0, pull.pullDistance - 24)}px)`,
            zIndex: 1140,
            width: 38,
            height: 38,
            borderRadius: "50%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            ...sharedFrostGlassStyle,
            backgroundColor:
              "color-mix(in oklab, var(--mui-palette-background-paper) 84%, transparent)",
            border: "1px solid",
            borderColor: "divider",
            pointerEvents: "none",
          }}
        >
          {pull.refreshing ? (
            <CircularProgress size={20} color="primary" />
          ) : (
            <RefreshIcon
              fontSize="small"
              color={pull.readyToRelease ? "primary" : "action"}
              sx={{
                transform: `rotate(${Math.min(360, pull.pullDistance * 4.5)}deg)`,
                transition: "color 120ms ease",
              }}
            />
          )}
        </Box>
      )}

      {/* Main Gallery Body */}
      <Box
        ref={gridContainerRef}
        sx={{
          px: isMobile ? 0 : 2.5,
          pt: isMobile ? 0.5 : 1.5,
          transform: pinchScale !== 1 ? `scale(${pinchScale})` : undefined,
          transformOrigin: "center top",
          transition: pinchScale === 1 ? "transform 160ms ease" : "none",
        }}
      >
        {error && (
          <Alert severity="error" sx={{ mx: isMobile ? 1.5 : 0, my: 1.5 }}>
            {error}
          </Alert>
        )}

        {loading && (
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: isMobile
                ? `repeat(${mobileCols}, 1fr)`
                : "repeat(auto-fill, minmax(210px, 1fr))",
              gap: isMobile ? "2px" : "6px",
              pt: 2,
            }}
          >
            {Array.from({ length: 12 }).map((_, i) => (
              <Skeleton
                key={i}
                variant="rectangular"
                sx={{ width: "100%", aspectRatio: "1 / 1", height: "auto" }}
              />
            ))}
          </Box>
        )}

        {!loading && dateGroups.length === 0 && (
          <Box
            sx={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              textAlign: "center",
              py: 10,
              px: 3,
              gap: 1.5,
            }}
          >
            {mediaFilter === "video" ? (
              <MovieIcon sx={{ fontSize: 48, opacity: 0.25 }} />
            ) : (
              <ImageIcon sx={{ fontSize: 48, opacity: 0.25 }} />
            )}
            <Typography variant="subtitle1" color="text.secondary" sx={{ fontWeight: 500 }}>
              {searchQuery
                ? mediaFilter === "video"
                  ? "No matching videos found"
                  : mediaFilter === "image"
                    ? "No matching photos found"
                    : "No matching items found"
                : trashTab
                  ? "Trash is empty"
                  : mediaFilter === "video"
                    ? "No videos yet"
                    : mediaFilter === "image"
                      ? "No photos yet"
                      : "No media yet"}
            </Typography>
            {!trashTab && !searchQuery && (
              <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", justifyContent: "center" }}>
                {mediaFilter === "video" ? (
                  hasVideoModels && onOpenGenerateVideo && (
                    <Button
                      variant="contained"
                      color="info"
                      startIcon={<MovieIcon />}
                      onClick={onOpenGenerateVideo}
                    >
                      Generate video
                    </Button>
                  )
                ) : (
                  <>
                    <Button
                      variant="contained"
                      color="primary"
                      startIcon={<AutoAwesomeIcon />}
                      onClick={onOpenGenerate}
                    >
                      Generate image
                    </Button>
                    {mediaFilter === "all" && hasVideoModels && onOpenGenerateVideo && (
                      <Button
                        variant="outlined"
                        color="info"
                        startIcon={<MovieIcon />}
                        onClick={onOpenGenerateVideo}
                      >
                        Generate video
                      </Button>
                    )}
                    <Button
                      variant="outlined"
                      startIcon={<FileUploadIcon />}
                      onClick={() => uploadInputRef.current?.click()}
                    >
                      Upload photo
                    </Button>
                  </>
                )}
              </Box>
            )}
          </Box>
        )}

        {!loading &&
          dateGroups.map((group, idx) => {
            const startIdx = runningIndex;
            runningIndex += group.assets.length;
            return (
              <GalleryDateSection
                key={group.dateKey}
                label={group.label}
                assets={group.assets}
                startIndex={startIdx}
                containerWidth={containerWidth - (isMobile ? 0 : 40)}
                isMobile={isMobile}
                mobileCols={mobileCols}
                canHover={canHover}
                selected={selection.selected}
                selectionMode={selection.selectionMode}
                pickerMode={pickerMode}
                pickedAssetIds={pickedAssetIds}
                dimensionOverrides={dimensionOverrides}
                shimmer={idx === 0 && !trashTab ? shimmer : null}
                scrollTop={scrollState.top}
                viewportHeight={scrollState.height}
                pinnedAssetId={pinnedAssetId}
                hiddenHeroAssetId={hiddenHeroAssetId}
                onShimmerClick={onShimmerClick}
                onToggleGroup={selection.toggleGroup}
                onTileClick={selection.handleTileClick}
                onCheckClick={selection.handleCheckClick}
                onTileMouseDown={selection.handleTileMouseDown}
                onTileTouchStart={selection.handleTileTouchStart}
                onNaturalDimensions={handleNaturalDimensions}
              />
            );
          })}

        <Box
          ref={sentinelRef}
          sx={{ display: "flex", justifyContent: "center", py: 3, minHeight: 24 }}
        >
          {loadingMore && <CircularProgress size={24} />}
        </Box>
      </Box>
    </Box>
  );
};

export default GalleryView;
