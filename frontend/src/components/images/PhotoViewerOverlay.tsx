import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Box,
  Dialog,
  IconButton,
  Typography,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import type { GalleryAsset } from "../../hooks/useImageApi";
import { sharedGlassStyle } from "../../utils/styles";
import PhotoInfoPanel from "./PhotoInfoPanel";
import PhotoViewerTopBar from "./PhotoViewerTopBar";

import {
  usePhotoCarousel,
  resolveAdjacentDirection,
  SLIDE_GAP_PX,
} from "./usePhotoCarousel";
import { useImageStageGestures } from "./useImageStageGestures";
import { useOverlayCompositor, type OverlayLayer } from "./useOverlayCompositor";

const SLIDE_DURATION_MS = 250;

// ---------------------------------------------------------------------------
// Image stage (extracted for the overlay compositor's layers)
// ---------------------------------------------------------------------------

interface ImageSlideProps {
  asset: GalleryAsset;
  style: React.CSSProperties;
}

/** Static image element used by both the main slide and the overlay layers. */
const ImageSlide: React.FC<ImageSlideProps> = ({ asset, style }) => (
  <Box
    sx={{
      position: "absolute",
      inset: 0,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      pointerEvents: "none",
      willChange: "transform, opacity",
      ...style,
    }}
  >
    <img
      src={asset.url}
      alt=""
      draggable={false}
      decoding="async"
      loading="eager"
      style={{
        maxWidth: "100%",
        maxHeight: "100%",
        objectFit: "contain",
        display: "block",
      }}
    />
  </Box>
);

/** A single overlay layer that animates to `toX` and self-reaps. */
const OverlayLayerItem: React.FC<{
  layer: OverlayLayer;
  onReap: (id: string) => void;
}> = ({ layer, onReap }) => {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      el.style.transform = `translate3d(${layer.toX}px, 0, 0)`;
      el.style.opacity = String(layer.fade ? 0 : 1);
    }));
  }, [layer.id]);

  return (
    <Box
      ref={ref}
      sx={{
        position: "absolute",
        inset: 0,
        zIndex: 5,
        pointerEvents: "none",
        transform: `translate3d(${layer.fromX}px, 0, 0)`,
        transition: `transform ${SLIDE_DURATION_MS}ms cubic-bezier(0.2, 0.85, 0.2, 1), opacity ${SLIDE_DURATION_MS}ms ease`,
      }}
      onTransitionEnd={() => onReap(layer.id)}
    >
      <ImageSlide
        asset={layer.asset}
        style={{ transform: layer.fade ? undefined : undefined }}
      />
    </Box>
  );
};

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface PhotoViewerOverlayProps {
  assets: GalleryAsset[];
  currentIndex: number;
  onChangeIndex: (index: number, animate?: boolean) => void;
  onClose: () => void;
  onEditAsset: (asset: GalleryAsset) => void;
  onPaintMaskAsset: (asset: GalleryAsset) => void;
  onReuseParams: (asset: GalleryAsset) => void;
  onUseSeed: (seed: number) => void;
  onDownload: (asset: GalleryAsset) => void;
  onDelete: (asset: GalleryAsset) => void;
  onPurge: (asset: GalleryAsset) => void;
  onRestore: (asset: GalleryAsset) => void;
  onNavigateToId?: (assetId: string) => void;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

const PhotoViewerOverlay: React.FC<PhotoViewerOverlayProps> = ({
  assets,
  currentIndex,
  onChangeIndex,
  onClose,
  onEditAsset,
  onPaintMaskAsset,
  onReuseParams,
  onUseSeed,
  onDownload,
  onDelete,
  onPurge,
  onRestore,
  onNavigateToId,
}) => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));
  const isNarrow = useMediaQuery(theme.breakpoints.down("sm"));

  const stageRef = useRef<HTMLDivElement | null>(null);
  const carousel = usePhotoCarousel({
    count: assets.length,
    activeIndex: currentIndex,
    onChangeIndex,
  });

  // Decoupled animation overlay compositor. The source of truth updates
  // synchronously; layers snapshot what is leaving/entering and clean up.
  const compositor = useOverlayCompositor({ durationMs: SLIDE_DURATION_MS });

  const currentIndexRef = useRef(currentIndex);
  currentIndexRef.current = currentIndex;

  const displayIndex = carousel.displayIndex;
  const asset = assets[displayIndex];
  const prevAsset = carousel.prevAssetExists ? assets[displayIndex - 1] : null;
  const nextAsset = carousel.nextAssetExists ? assets[displayIndex + 1] : null;

  // -----------------------------------------------------------------------
  // Delete handler (synchronous source-of-truth + decoupled overlay snapshot)
  // -----------------------------------------------------------------------
  const handleAnimatedDelete = useCallback(
    (delAsset: GalleryAsset) => {
      if (!delAsset || assets.length <= 1) {
        onDelete(delAsset);
        return;
      }

      const curIdx = currentIndexRef.current;
      const dir = resolveAdjacentDirection(
        curIdx,
        assets.length,
        carousel.lastDirection.current,
      );

      if (dir === null) {
        onDelete(delAsset);
        return;
      }

      const targetAsset = assets[curIdx + dir];
      if (!targetAsset) {
        onDelete(delAsset);
        return;
      }

      // Lock direction BEFORE mutating source of truth so the layer knows where
      // to slide and the router doesn't fight.
      const stageW =
        typeof window !== "undefined" ? (stageRef.current?.clientWidth ?? window.innerWidth) : 0;

      // The deleted asset fades out; the next asset slides in from `dir`'s side.
      compositor.pushGhost(delAsset, -dir * (stageW + SLIDE_GAP_PX), false);
      compositor.pushEnter(targetAsset, dir * (stageW + SLIDE_GAP_PX), false);

      // Update source of truth immediately.
      onDelete(delAsset);
      if (onNavigateToId) onNavigateToId(targetAsset.assetId);
    },
    [assets, carousel, compositor, onDelete, onNavigateToId],
  );

  // -----------------------------------------------------------------------
  // Viewer state
  // -----------------------------------------------------------------------
  const [chromeVisible, setChromeVisible] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dismissY, setDismissY] = useState(0);
  const didDragRef = useRef(false);

  useEffect(() => {
    if (!asset) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "Escape") {
        if (infoOpen) setInfoOpen(false);
        else onClose();
      } else if (e.key === "ArrowLeft") {
        carousel.goPrev();
      } else if (e.key === "ArrowRight") {
        carousel.goNext();
      } else if (e.key.toLowerCase() === "i") {
        setInfoOpen((v) => !v);
      } else if (e.key.toLowerCase() === "d") {
        onDownload(asset);
      } else if (
        (e.key === "Delete" || e.key === "Backspace") &&
        !asset.deletedAt
      ) {
        handleAnimatedDelete(asset);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [asset, infoOpen, onClose, handleAnimatedDelete, onDownload, carousel.goPrev, carousel.goNext]);

  // -----------------------------------------------------------------------
  // Gestures
  // -----------------------------------------------------------------------
  const toggleDoubleZoom = useCallback(() => {
    if (zoom > 1.05) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
    } else {
      setZoom(2.2);
      setPan({ x: 0, y: 0 });
    }
  }, [zoom]);

  const handleCommitNav = useCallback(
    (dir: -1 | 1) => {
      // Push an enter-layer for the arriving asset, then commit navigation.
      const stageW =
        typeof window !== "undefined" ? (stageRef.current?.clientWidth ?? window.innerWidth) : 0;
      const targetAsset = assets[currentIndex + dir];
      if (!targetAsset) return;
      compositor.pushEnter(targetAsset, dir * (stageW + SLIDE_GAP_PX), false);
      carousel.go(dir, true);
    },
    [assets, currentIndex, carousel, compositor],
  );

  const gestures = useImageStageGestures({
    getZoom: () => zoom,
    getPan: () => pan,
    getTrackX: () => carousel.trackX,
    getDismissY: () => dismissY,
    hasPrev: prevAsset !== null,
    hasNext: nextAsset !== null,
    setZoom,
    setPan,
    setTrackX: carousel.setTrackX,
    setDismissY,
    setChromeVisible,
    getStageWidth: () => stageRef.current?.clientWidth || window.innerWidth,
    goTo: handleCommitNav,
    onDismiss: onClose,
    onToggleZoom: toggleDoubleZoom,
  });

  // Reset transforms when the displayed asset changes.
  useEffect(() => {
    carousel.resetTransforms();
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setDismissY(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayIndex]);

  const handleImageMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (zoom > 1.05 && e.button === 0) {
        didDragRef.current = false;
        const startX = e.clientX - pan.x;
        const startY = e.clientY - pan.y;
        const handleMouseMove = (ev: MouseEvent) => {
          didDragRef.current = true;
          setPan({ x: ev.clientX - startX, y: ev.clientY - startY });
        };
        const handleMouseUp = () => {
          window.removeEventListener("mousemove", handleMouseMove);
          window.removeEventListener("mouseup", handleMouseUp);
        };
        window.addEventListener("mousemove", handleMouseMove);
        window.addEventListener("mouseup", handleMouseUp);
      }
    },
    [zoom, pan.x, pan.y],
  );

  // -----------------------------------------------------------------------
  // Render
  // -----------------------------------------------------------------------
  if (!asset) return null;

  const dismissOpacity = Math.max(0.32, 1 - dismissY / 340);
  const promptText =
    typeof asset?.metadata?.prompt === "string" &&
    asset.metadata.prompt.trim()
      ? asset.metadata.prompt.trim()
      : null;

  return (
    <Dialog
      open
      fullScreen
      hideBackdrop
      onClose={(_e, reason) => {
        if (reason === "escapeKeyDown" && infoOpen) {
          setInfoOpen(false);
          return;
        }
        onClose();
      }}
      aria-label="Photo viewer"
      style={{ zIndex: 1500 }}
      sx={{
        zIndex: 1500,
        "& .MuiDialog-container": { height: "100%" },
      }}
      slotProps={{
        paper: {
          elevation: 0,
          sx: {
            m: 0,
            width: "100vw",
            height: "100dvh",
            maxWidth: "100vw",
            maxHeight: "100dvh",
            borderRadius: 0,
            backgroundImage: "none",
            bgcolor: `rgba(0, 0, 0, ${(0.96 * dismissOpacity).toFixed(3)})`,
            color: "#ffffff",
            display: "flex",
            flexDirection: "row",
            overflow: "hidden",
            userSelect: "none",
            WebkitUserSelect: "none",
          },
        },
      }}
    >
      <Box
        ref={stageRef}
        sx={{
          position: "relative",
          flex: 1,
          minWidth: 0,
          height: "100%",
          overflow: "hidden",
          touchAction: "none",
        }}
        onTouchStart={gestures.onTouchStart}
        onTouchMove={gestures.onTouchMove}
        onTouchEnd={gestures.onTouchEnd}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {/* =============================================================== */}
        {/* Main carousel track — source of truth, always at translateX(0)  */}
        {/* =============================================================== */}
        <Box
          sx={{
            position: "relative",
            width: "100%",
            height: "100%",
            transform: `translate3d(${carousel.trackX}px, 0, 0)`,
            transition: carousel.animating
              ? "transform 220ms cubic-bezier(0.2, 0.85, 0.2, 1)"
              : "none",
          }}
        >
          {prevAsset && (
            <ImageSlide
              asset={prevAsset}
              style={{ transform: `translate3d(calc(-100% - 24px), 0, 0)` }}
            />
          )}

          {/* Active slide */}
          <Box
            sx={{
              position: "absolute",
              inset: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <img
              src={asset.url}
              alt={promptText ?? "Image preview"}
              draggable={false}
              onDoubleClick={toggleDoubleZoom}
              onMouseDown={handleImageMouseDown}
              onClick={(e) => {
                e.stopPropagation();
                if (!isMobile && !didDragRef.current)
                  setChromeVisible((v) => !v);
              }}
              style={{
                maxWidth: "100%",
                maxHeight: "100%",
                objectFit: "contain",
                display: "block",
                cursor: zoom > 1.05 ? "grab" : "zoom-in",
                transform: `translate3d(${pan.x}px, ${pan.y + dismissY}px, 0) scale(${zoom})`,
                transition: carousel.animating
                  ? "transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)"
                  : "none",
              }}
            />
          </Box>

          {nextAsset && (
            <ImageSlide
              asset={nextAsset}
              style={{ transform: `translate3d(calc(100% + 24px), 0, 0)` }}
            />
          )}
        </Box>

        {/* =============================================================== */}
        {/* Overlay compositor layers — self-cleaning animations on top.    */}
        {/* =============================================================== */}
        {compositor.layers.map((layer) => (
          <OverlayLayerItem
            key={layer.id}
            layer={layer}
            onReap={compositor.reap}
          />
        ))}

        {/* Top Bar with Gradient Shadow Scrim */}
        <PhotoViewerTopBar
          asset={asset}
          currentIndex={displayIndex}
          totalCount={assets.length}
          isNarrow={isNarrow}
          chromeVisible={chromeVisible}
          infoOpen={infoOpen}
          hasPrompt={Boolean(promptText)}
          onClose={onClose}
          onEditAsset={onEditAsset}
          onPaintMaskAsset={onPaintMaskAsset}
          onReuseParams={onReuseParams}
          onDownload={onDownload}
          onToggleInfo={() => setInfoOpen((v) => !v)}
          onDelete={handleAnimatedDelete}
          onPurge={onPurge}
          onRestore={onRestore}
        />

        {/* Desktop Frosted Glass Prev / Next Chevrons */}
        {!isMobile && prevAsset && (
          <IconButton
            onClick={(e) => {
              e.stopPropagation();
              carousel.goPrev();
            }}
            aria-label="Previous image"
            sx={{
              ...sharedGlassStyle,
              position: "absolute",
              zIndex: 10,
              left: 16,
              top: "50%",
              transform: "translateY(-50%)",
              color: "#fff",
              backgroundColor: "rgba(255, 255, 255, 0.12)",
              opacity: chromeVisible ? 1 : 0,
              "&:hover": { backgroundColor: "rgba(255, 255, 255, 0.24)" },
              transition: "opacity 160ms ease, background-color 140ms ease",
            }}
          >
            <ChevronLeftIcon fontSize="large" />
          </IconButton>
        )}

        {!isMobile && nextAsset && (
          <IconButton
            onClick={(e) => {
              e.stopPropagation();
              carousel.goNext();
            }}
            aria-label="Next image"
            sx={{
              ...sharedGlassStyle,
              position: "absolute",
              zIndex: 10,
              right: 16,
              top: "50%",
              transform: "translateY(-50%)",
              color: "#fff",
              backgroundColor: "rgba(255, 255, 255, 0.12)",
              opacity: chromeVisible ? 1 : 0,
              "&:hover": { backgroundColor: "rgba(255, 255, 255, 0.24)" },
              transition: "opacity 160ms ease, background-color 140ms ease",
            }}
          >
            <ChevronRightIcon fontSize="large" />
          </IconButton>
        )}

        {/* Bottom Prompt Scrim */}
        {promptText && (
          <Box
            data-viewer-chrome="true"
            onClick={(e) => {
              e.stopPropagation();
              setInfoOpen(true);
            }}
            onTouchStart={(e) => e.stopPropagation()}
            onTouchMove={(e) => e.stopPropagation()}
            onTouchEnd={(e) => e.stopPropagation()}
            sx={{
              position: "absolute",
              zIndex: 10,
              bottom: 0,
              left: 0,
              right: 0,
              pt: 4,
              pb: "calc(16px + env(safe-area-inset-bottom))",
              px: isNarrow ? 2 : 3,
              background:
                "linear-gradient(to top, rgba(0, 0, 0, 0.72) 0%, rgba(0, 0, 0, 0.25) 65%, rgba(0, 0, 0, 0) 100%)",
              cursor: "pointer",
              opacity: chromeVisible ? 1 : 0,
              pointerEvents: chromeVisible ? "auto" : "none",
              transition: "opacity 180ms ease",
            }}
          >
            <Typography
              variant="body2"
              sx={{
                color: "rgba(255, 255, 255, 0.92)",
                maxWidth: 760,
                mx: "auto",
                textAlign: "center",
                display: "-webkit-box",
                WebkitLineClamp: 2,
                WebkitBoxOrient: "vertical",
                overflow: "hidden",
                textShadow: "0 1px 3px rgba(0,0,0,0.65)",
              }}
            >
              {promptText}
            </Typography>
          </Box>
        )}
      </Box>

      <PhotoInfoPanel
        open={infoOpen}
        asset={asset}
        isMobile={isMobile}
        onClose={() => setInfoOpen(false)}
        onReuseParams={onReuseParams}
        onUseSeed={onUseSeed}
      />
    </Dialog>
  );
};

export default PhotoViewerOverlay;
