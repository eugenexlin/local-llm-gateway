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
import { isVideoAsset, type GalleryAsset } from "../../hooks/useImageApi";
import { sharedGlassStyle } from "../../utils/styles";
import PhotoInfoPanel from "./PhotoInfoPanel";
import {
  getFittedImageBottom,
  getMobileInfoMetrics,
  getMobilePanelVisibility,
  ImageSlide,
  MobilePhotoSlide,
  MOBILE_INFO_CLOSE_DURATION_MS,
  MOBILE_INFO_CLOSE_RATIO,
  ProgressivePhotoImg,
} from "./PhotoSlide";
import PhotoViewerTopBar from "./PhotoViewerTopBar";
import type { VideoPlaybackCapture } from "./VideoClipDialogs";
import {
  DEFAULT_DOUBLE_TAP_ZOOM,
  getFittedImageSize,
  type Point,
} from "./imageTransformUtils";

import {
  usePhotoCarousel,
  resolveAdjacentDirection,
  SLIDE_GAP_PX,
} from "./usePhotoCarousel";
import { useImageStageGestures } from "./useImageStageGestures";
import { useMouseImageGestures } from "./useMouseImageGestures";
import { useOverlayCompositor, type OverlayLayer } from "./useOverlayCompositor";
import {
  HERO_EASING,
  useHeroTransition,
  type HeroRect,
} from "./useHeroTransition";

const SLIDE_DURATION_MS = 250;

/** A single overlay layer that animates to `toX` and self-reaps. */
const OverlayLayerItem: React.FC<{
  layer: OverlayLayer;
  onReap: (id: string) => void;
  children: React.ReactNode;
}> = ({ layer, onReap, children }) => {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let cancelled = false;
    let raf2: number | null = null;
    const raf1 = requestAnimationFrame(() => {
      if (cancelled) return;
      raf2 = requestAnimationFrame(() => {
        if (cancelled) return;
        const endScale = layer.scaleOut ? 0.92 : 1;
        el.style.transform = `translate3d(${layer.toX}px, 0, 0) scale(${endScale})`;
        el.style.opacity = String(layer.fade ? 0 : 1);
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf1);
      if (raf2 !== null) cancelAnimationFrame(raf2);
    };
  }, [layer.id, layer.toX, layer.fade, layer.scaleOut]);

  return (
    <Box
      ref={ref}
      sx={{
        position: "absolute",
        inset: 0,
        zIndex: layer.kind === "enter" ? 6 : 5,
        pointerEvents: "none",
        willChange: "transform, opacity",
        transform: `translate3d(${layer.fromX}px, 0, 0) scale(1)`,
        opacity: 1,
        transition: `transform ${SLIDE_DURATION_MS}ms cubic-bezier(0.2, 0.85, 0.2, 1), opacity ${SLIDE_DURATION_MS}ms ease`,
      }}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget && e.propertyName === "transform") {
          onReap(layer.id);
        }
      }}
    >
      {children}
    </Box>
  );
};

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface PhotoViewerOverlayProps {
  assets: GalleryAsset[];
  currentIndex: number;
  originRect?: HeroRect | null;
  getCloseTargetRect?: (assetId: string) => HeroRect | null;
  onHiddenTileChange?: (assetId: string | null) => void;
  onChangeIndex: (index: number, animate?: boolean) => void;
  onClose: () => void;
  onPhotoToolsAsset?: (asset: GalleryAsset) => void;
  onEditAsset: (asset: GalleryAsset) => void;
  onAnimateAsset?: (asset: GalleryAsset) => void;
  onExtendVideoAsset?: (asset: GalleryAsset, capture?: VideoPlaybackCapture | null) => void;
  onTrimVideoAsset?: (asset: GalleryAsset, capture?: VideoPlaybackCapture | null) => void;
  onReuseParams: (asset: GalleryAsset) => void;
  onUseSeed: (seed: number) => void;
  onDownload: (asset: GalleryAsset) => void;
  onDelete: (asset: GalleryAsset, targetAsset?: GalleryAsset) => void;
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
  originRect,
  getCloseTargetRect,
  onHiddenTileChange,
  onChangeIndex,
  onClose,
  onPhotoToolsAsset,
  onEditAsset,
  onAnimateAsset,
  onExtendVideoAsset,
  onTrimVideoAsset,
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
  const imageRef = useRef<HTMLImageElement | null>(null);
  const activeTransformRef = useRef<HTMLDivElement | null>(null);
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

  const hero = useHeroTransition({
    initialAsset: asset,
    originRect,
    isMobile,
    stageRef,
    getCloseTargetRect,
    onHiddenTileChange,
    onFinishClose: onClose,
  });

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

      // The deleted asset gently shrinks & fades out while the next asset
      // slides cleanly into place from `dir`'s side (base track stays hidden
      // while the `enter` layer is active so there is zero double-image snap).
      const ghostDrift = -dir * Math.round(Math.min(220, stageW * 0.28));
      compositor.pushGhost(delAsset, ghostDrift, {
        fade: true,
        scaleOut: true,
        infoScroll: infoScrollRef.current,
      });
      compositor.pushEnter(targetAsset, dir * (stageW + SLIDE_GAP_PX));

      // Navigate to the adjacent asset before removing the current one. The
      // optional target also lets the parent keep its route/viewer index in sync.
      if (onNavigateToId) onNavigateToId(targetAsset.assetId);
      onDelete(delAsset, targetAsset);
    },
    [assets, carousel, compositor, onDelete, onNavigateToId],
  );

  // -----------------------------------------------------------------------
  // Viewer state
  // -----------------------------------------------------------------------
  const [chromeVisible, setChromeVisible] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);
  const [infoClosing, setInfoClosing] = useState(false);
  const [infoScroll, setInfoScroll] = useState(0);
  const infoScrollRef = useRef(0);
  infoScrollRef.current = infoScroll;
  const [infoScrollAnimating, setInfoScrollAnimating] = useState(false);
  const [infoPanelHeight, setInfoPanelHeight] = useState(0);
  const infoRevealOnAssetRef = useRef(false);
  const infoCloseTimerRef = useRef<number | null>(null);
  const infoOpenRef = useRef(infoOpen);
  infoOpenRef.current = infoOpen;
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const panRef = useRef<Point>({ x: 0, y: 0 });
  const [dismissY, setDismissY] = useState(0);
  const dismissYRef = useRef(0);
  dismissYRef.current = dismissY;
  const didDragRef = useRef(false);
  const lastTouchEndAtRef = useRef(0);
  const [panAnimating, setPanAnimating] = useState(false);
  const [panAnimationDuration, setPanAnimationDuration] = useState(220);
  const panAnimationTimerRef = useRef<number | null>(null);

  const updateZoom = useCallback((next: number) => {
    zoomRef.current = next;
    setZoom(next);
  }, []);

  const updatePan = useCallback((next: Point) => {
    panRef.current = next;
    setPan(next);
  }, []);

  const syncPanToVisual = useCallback(() => {
    const transformEl = activeTransformRef.current ?? imageRef.current;
    if (panAnimationTimerRef.current === null || !transformEl) return;
    if (typeof DOMMatrixReadOnly === "undefined") return;
    const transform = window.getComputedStyle(transformEl).transform;
    if (!transform || transform === "none") return;
    const matrix = new DOMMatrixReadOnly(transform);
    if (!Number.isFinite(matrix.e) || !Number.isFinite(matrix.f)) return;
    updatePan({ x: matrix.e, y: matrix.f - dismissYRef.current });
  }, [updatePan]);

  const cancelPanAnimation = useCallback(() => {
    if (panAnimationTimerRef.current !== null) {
      window.clearTimeout(panAnimationTimerRef.current);
      panAnimationTimerRef.current = null;
    }
    setPanAnimating(false);
  }, []);

  const animatePan = useCallback(
    (target: Point, duration: number) => {
      cancelPanAnimation();
      const durationMs = Math.max(0, Math.round(duration));
      if (durationMs <= 0) {
        updatePan(target);
        return;
      }
      setPanAnimationDuration(durationMs);
      setPanAnimating(true);
      updatePan(target);
      panAnimationTimerRef.current = window.setTimeout(() => {
        panAnimationTimerRef.current = null;
        setPanAnimating(false);
      }, durationMs);
    },
    [cancelPanAnimation, updatePan],
  );

  useEffect(
    () => () => {
      if (panAnimationTimerRef.current !== null) {
        window.clearTimeout(panAnimationTimerRef.current);
      }
    },
    [],
  );

  const getStageHeight = useCallback(
    () => stageRef.current?.clientHeight || (typeof window !== "undefined" ? window.innerHeight : 0),
    [],
  );
  const getStageWidth = useCallback(
    () => stageRef.current?.clientWidth || (typeof window !== "undefined" ? window.innerWidth : 0),
    [],
  );
  const getImageSize = useCallback(() => {
    const stageWidth = getStageWidth();
    const stageHeight = getStageHeight();
    if (asset?.width && asset?.height) {
      const fitted = getFittedImageSize(
        asset.width,
        asset.height,
        stageWidth,
        stageHeight,
      );
      if (fitted) return fitted;
    }

    const img = imageRef.current;
    if (img?.naturalWidth && img.naturalHeight) {
      return getFittedImageSize(
        img.naturalWidth,
        img.naturalHeight,
        stageWidth,
        stageHeight,
      );
    }
    // Layout dimensions are unaffected by the CSS zoom/pan transform.
    if (img && img.offsetWidth > 0 && img.offsetHeight > 0) {
      return { width: img.offsetWidth, height: img.offsetHeight };
    }
    return null;
  }, [asset, getStageHeight, getStageWidth]);
  const getInfoMetrics = useCallback(() => {
    const stageHeight = getStageHeight();
    const imageBottom = asset
      ? getFittedImageBottom(asset, getStageWidth(), stageHeight)
      : stageHeight;
    return getMobileInfoMetrics(stageHeight, imageBottom, infoPanelHeight);
  }, [getStageHeight, getStageWidth, asset, infoPanelHeight]);
  const getInfoMaxScroll = useCallback(
    () => getInfoMetrics().maxScroll,
    [getInfoMetrics],
  );
  const getInfoReveal = useCallback(
    () => getInfoMetrics().reveal,
    [getInfoMetrics],
  );
  const getInfoCloseThreshold = useCallback(
    () => getInfoMetrics().targetPanelHeight * MOBILE_INFO_CLOSE_RATIO,
    [getInfoMetrics],
  );
  const getInfoPanelVisibility = useCallback(
    (scroll: number) => {
      const stageHeight = getStageHeight();
      const metrics = getInfoMetrics();
      return getMobilePanelVisibility(
        stageHeight,
        metrics.imageBottom,
        infoPanelHeight,
        scroll,
      );
    },
    [getStageHeight, getInfoMetrics, infoPanelHeight],
  );
  const clearInfoCloseTimer = useCallback(() => {
    if (infoCloseTimerRef.current !== null) {
      window.clearTimeout(infoCloseTimerRef.current);
      infoCloseTimerRef.current = null;
    }
  }, []);
  const openInfo = useCallback(() => {
    cancelPanAnimation();
    clearInfoCloseTimer();
    setInfoScrollAnimating(true);
    setInfoClosing(false);
    setInfoOpen(true);
    setInfoScroll(getInfoReveal());
  }, [cancelPanAnimation, clearInfoCloseTimer, getInfoReveal]);
  const closeInfo = useCallback(() => {
    setInfoScrollAnimating(false);
    setDismissY(0);
    if (!isMobile || !infoOpenRef.current) {
      clearInfoCloseTimer();
      setInfoClosing(false);
      setInfoOpen(false);
      setInfoScroll(0);
      return;
    }
    if (infoCloseTimerRef.current !== null) return;

    // Keep the panel mounted while it fades and the shared surface eases
    // back to the centered photo. The timer only completes the visual close.
    setInfoClosing(true);
    setInfoScroll(0);
    infoCloseTimerRef.current = window.setTimeout(() => {
      setInfoOpen(false);
      setInfoClosing(false);
      infoCloseTimerRef.current = null;
    }, MOBILE_INFO_CLOSE_DURATION_MS);
  }, [clearInfoCloseTimer, isMobile]);

  useEffect(() => {
    return () => clearInfoCloseTimer();
  }, [clearInfoCloseTimer]);
  const handlePanelHeightChange = useCallback((height: number) => {
    setInfoPanelHeight(height);
  }, []);

  const handleRequestClose = useCallback(() => {
    if (!asset) {
      onClose();
      return;
    }
    cancelPanAnimation();
    compositor.clearAll();
    hero.triggerClose(asset, {
      panX: panRef.current.x,
      panY: panRef.current.y,
      dismissY: dismissYRef.current,
      zoom: zoomRef.current,
      infoScroll: isMobile && infoOpenRef.current ? infoScrollRef.current : 0,
      isMobile,
      imageSize: getImageSize(),
    });
  }, [asset, cancelPanAnimation, compositor, getImageSize, hero, isMobile, onClose]);

  const handleGoPrev = useCallback(() => {
    compositor.clearAll();
    carousel.goPrev();
  }, [carousel, compositor]);

  const handleGoNext = useCallback(() => {
    compositor.clearAll();
    carousel.goNext();
  }, [carousel, compositor]);

  useEffect(() => {
    if (!asset) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "Escape") {
        if (infoOpen) closeInfo();
        else handleRequestClose();
      } else if (e.key === "ArrowLeft") {
        handleGoPrev();
      } else if (e.key === "ArrowRight") {
        handleGoNext();
      } else if (e.key.toLowerCase() === "i") {
        if (infoOpen) closeInfo();
        else openInfo();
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
  }, [
    asset,
    infoOpen,
    handleRequestClose,
    handleAnimatedDelete,
    onDownload,
    handleGoPrev,
    handleGoNext,
    closeInfo,
    openInfo,
  ]);

  // -----------------------------------------------------------------------
  // Gestures
  // -----------------------------------------------------------------------
  const toggleDoubleZoom = useCallback(() => {
    cancelPanAnimation();
    if (zoom > 1.05) {
      updateZoom(1);
      updatePan({ x: 0, y: 0 });
    } else {
      updateZoom(DEFAULT_DOUBLE_TAP_ZOOM);
      updatePan({ x: 0, y: 0 });
    }
  }, [cancelPanAnimation, updatePan, updateZoom, zoom]);

  const handleDoubleClick = useCallback(() => {
    if (Date.now() - lastTouchEndAtRef.current < 500) return;
    toggleDoubleZoom();
  }, [toggleDoubleZoom]);

  const handleCommitNav = useCallback(
    (dir: -1 | 1, dragX = 0) => {
      cancelPanAnimation();
      // Continue a swipe from its released frame. The outgoing and incoming
      // snapshots start where the drag left them; the index still commits now.
      const stageW =
        typeof window !== "undefined" ? (stageRef.current?.clientWidth ?? window.innerWidth) : 0;
      const currentAsset = assets[currentIndex];
      const targetAsset = assets[currentIndex + dir];
      if (!currentAsset || !targetAsset) return;
      const distance = stageW + SLIDE_GAP_PX;
      if (dragX !== 0) {
        compositor.pushGhost(currentAsset, -dir * distance, {
          fromX: dragX,
          swipe: true,
          infoScroll,
        });
        compositor.pushEnter(targetAsset, dragX + dir * distance, true);
      } else {
        compositor.pushEnter(targetAsset, dir * distance);
      }
      carousel.go(dir, true);
    },
    [assets, cancelPanAnimation, currentIndex, carousel, compositor, infoScroll],
  );

  const gestures = useImageStageGestures({
    getZoom: () => zoomRef.current,
    getPan: () => panRef.current,
    getTrackX: () => carousel.trackX,
    getDismissY: () => dismissY,
    getInfoOpen: () => infoOpen,
    getInfoScroll: () => infoScroll,
    setInfoScroll,
    onInfoScrollSnap: () => setInfoScrollAnimating(true),
    getInfoMaxScroll,
    getInfoReveal,
    getInfoCloseThreshold,
    getInfoPanelVisibility,
    isMobile,
    infoClosing,
    hasPrev: prevAsset !== null,
    hasNext: nextAsset !== null,
    setZoom: updateZoom,
    setPan: updatePan,
    onPanRelease: animatePan,
    setTrackX: carousel.setTrackX,
    onSnapBack: carousel.snapBack,
    setDismissY,
    setChromeVisible,
    getStageWidth,
    getStageHeight,
    getImageSize,
    goTo: handleCommitNav,
    onDismiss: handleRequestClose,
    onOpenInfo: openInfo,
    onCloseInfo: closeInfo,
    onToggleZoom: toggleDoubleZoom,
  });

  const mouseGestures = useMouseImageGestures({
    stageRef,
    assetId: asset?.assetId ?? null,
    didDragRef,
    lastTouchEndAtRef,
    isMobileLayout: isMobile,
    getInfoOpen: () => infoOpen,
    isTouchActive: () => gestures.touchRef.current.mode !== "none",
    getZoom: () => zoomRef.current,
    getPan: () => panRef.current,
    getImageSize,
    getStageWidth,
    getStageHeight,
    setZoom: updateZoom,
    setPan: updatePan,
    onPanRelease: animatePan,
    cancelPanAnimation,
    syncPanToVisual,
  });

  // Reset transforms when the displayed asset changes.
  useEffect(() => {
    cancelPanAnimation();
    setInfoScrollAnimating(false);
    carousel.resetTransforms();
    updateZoom(1);
    updatePan({ x: 0, y: 0 });
    setDismissY(0);

    if (infoCloseTimerRef.current !== null) {
      clearInfoCloseTimer();
      setInfoClosing(false);
    }

    if (infoOpenRef.current) {
      const reveal = getInfoReveal();
      infoRevealOnAssetRef.current = true;
      setInfoScroll(reveal);
    } else {
      infoRevealOnAssetRef.current = false;
      setInfoScroll(0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayIndex, cancelPanAnimation, updatePan, updateZoom]);

  // Keep the shared surface within its measured scroll range. A newly mounted
  // asset starts at a fresh reveal position rather than inheriting old scroll.
  useEffect(() => {
    if (!infoOpen) return;
    if (infoRevealOnAssetRef.current && infoPanelHeight > 0) {
      setInfoScroll(getInfoReveal());
      infoRevealOnAssetRef.current = false;
      return;
    }
    const maxScroll = getInfoMaxScroll();
    setInfoScroll((current) => Math.min(current, maxScroll));
  }, [getInfoReveal, getInfoMaxScroll, infoOpen, infoPanelHeight]);

  const captureActiveVideoFrame = useCallback((): VideoPlaybackCapture | null => {
    const vid =
      activeTransformRef.current?.querySelector("video") ??
      stageRef.current?.querySelector<HTMLVideoElement>('video[data-active-video="true"]');
    if (!vid || vid.readyState < 2 || !vid.videoWidth || !vid.videoHeight) return null;
    try {
      vid.pause();
      const canvas = document.createElement("canvas");
      canvas.width = vid.videoWidth;
      canvas.height = vid.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/png");
      return {
        currentTime: Number.isFinite(vid.currentTime) ? vid.currentTime : 0,
        duration: Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 2.0,
        dataUrl,
        width: canvas.width,
        height: canvas.height,
      };
    } catch {
      return null;
    }
  }, []);

  // -----------------------------------------------------------------------
  // Render
  // -----------------------------------------------------------------------
  if (!asset) return null;

  const activeIsVideo = isVideoAsset(asset);
  const dismissOpacity = Math.max(0.32, 1 - dismissY / 340);
  const backdropAlpha = 0.96 * dismissOpacity * hero.backdropFactor;
  const effectiveChromeVisible = chromeVisible && hero.phase === "idle";
  const hideBaseTrack = compositor.hasActiveTransition || hero.hideBaseTrack;
  const promptText =
    typeof asset?.metadata?.prompt === "string" &&
    asset.metadata.prompt.trim()
      ? asset.metadata.prompt.trim()
      : null;
  const viewportHeight =
    stageRef.current?.clientHeight || (typeof window !== "undefined" ? window.innerHeight : 0);
  const viewportWidth = getStageWidth();

  return (
    <Dialog
      open
      fullScreen
      hideBackdrop
      onClose={(_e, reason) => {
        if (reason === "escapeKeyDown" && infoOpen) {
          closeInfo();
          return;
        }
        handleRequestClose();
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
            bgcolor: `rgba(0, 0, 0, ${backdropAlpha.toFixed(3)})`,
            transition:
              hero.backdropTransitionMs > 0
                ? `background-color ${hero.backdropTransitionMs}ms ease`
                : "none",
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
          minHeight: 0,
          height: "100%",
          overflow: "hidden",
          touchAction: "none",
        }}
        onTouchStart={(e) => {
          syncPanToVisual();
          cancelPanAnimation();
          carousel.setAnimating(false);
          setInfoScrollAnimating(false);
          // A new gesture takes over immediately instead of waiting for old
          // swipe snapshots to finish and hide the base track.
          compositor.clearSwipe();
          gestures.onTouchStart(e);
        }}
        onTouchMove={(e) => {
          gestures.onTouchMove(e);
          // Finger tracking must remain direct; only release snaps ease.
          setInfoScrollAnimating(false);
        }}
        onTouchEnd={(e) => {
          lastTouchEndAtRef.current = Date.now();
          gestures.onTouchEnd(e);
        }}
        onTouchCancel={() => {
          syncPanToVisual();
          cancelPanAnimation();
          carousel.setAnimating(false);
          gestures.onTouchCancel();
        }}
        onClick={(e) => {
          if (didDragRef.current) {
            didDragRef.current = false;
            return;
          }
          // Touch taps are handled by the gesture hook; suppress their
          // compatibility click so the chrome is not toggled twice.
          if (Date.now() - lastTouchEndAtRef.current < 500) return;
          const target = e.target as HTMLElement | null;
          if (target?.closest("button, a, [role='button'], [data-viewer-chrome], [data-viewer-info-panel]")) return;
          setChromeVisible((v) => !v);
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
            visibility: hideBaseTrack ? "hidden" : "visible",
            transition: carousel.animating
              ? "transform 220ms cubic-bezier(0.2, 0.85, 0.2, 1)"
              : "none",
          }}
        >
          {prevAsset &&
            (isMobile ? (
              <MobilePhotoSlide
                key={prevAsset.assetId}
                asset={prevAsset}
                infoOpen={infoOpen}
                infoClosing={infoClosing}
                animateInfoScroll={infoScrollAnimating}
                viewportHeight={viewportHeight}
                viewportWidth={viewportWidth}
                onCloseInfo={closeInfo}
                onReuseParams={onReuseParams}
                onUseSeed={onUseSeed}
                style={{ transform: `translate3d(calc(-100% - 24px), 0, 0)` }}
              />
            ) : (
              <ImageSlide
                asset={prevAsset}
                viewportWidth={viewportWidth}
                viewportHeight={viewportHeight}
                style={{ transform: `translate3d(calc(-100% - 24px), 0, 0)` }}
              />
            ))}

          {/* Active slide */}
          {isMobile ? (
            <MobilePhotoSlide
              key={asset.assetId}
              asset={asset}
              infoOpen={infoOpen}
              infoClosing={infoClosing}
              animateInfoScroll={infoScrollAnimating}
              controlledScroll={infoScroll}
              viewportHeight={viewportHeight}
              viewportWidth={viewportWidth}
              onPanelHeightChange={handlePanelHeightChange}
              onCloseInfo={closeInfo}
              onReuseParams={onReuseParams}
              onUseSeed={onUseSeed}
              imageContent={
                <ProgressivePhotoImg
                  key={asset.assetId}
                  asset={asset}
                  interactiveVideo={activeIsVideo}
                  viewportWidth={viewportWidth}
                  viewportHeight={viewportHeight}
                  alt={promptText ?? "Media preview"}
                  imgRef={imageRef}
                  wrapperRef={activeTransformRef}
                  onDoubleClick={activeIsVideo ? undefined : handleDoubleClick}
                  onMouseDown={activeIsVideo ? undefined : mouseGestures.onMouseDown}
                  style={{
                    cursor: activeIsVideo ? "default" : zoom > 1.05 ? "grab" : "zoom-in",
                    transform: activeIsVideo
                      ? `translate3d(0, ${dismissY}px, 0)`
                      : `translate3d(${pan.x}px, ${pan.y + dismissY}px, 0) scale(${zoom})`,
                    willChange: "transform",
                    transition: panAnimating
                      ? `transform ${panAnimationDuration}ms cubic-bezier(0.2, 0.8, 0.2, 1)`
                      : carousel.animating
                        ? "transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)"
                        : "none",
                  }}
                />
              }
            />
          ) : (
            <Box
              sx={{
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <ProgressivePhotoImg
                key={asset.assetId}
                asset={asset}
                interactiveVideo={activeIsVideo}
                viewportWidth={viewportWidth}
                viewportHeight={viewportHeight}
                alt={promptText ?? "Media preview"}
                imgRef={imageRef}
                wrapperRef={activeTransformRef}
                onDoubleClick={activeIsVideo ? undefined : handleDoubleClick}
                onMouseDown={activeIsVideo ? undefined : mouseGestures.onMouseDown}
                style={{
                  cursor: activeIsVideo ? "default" : zoom > 1.05 ? "grab" : "zoom-in",
                  transform: activeIsVideo
                    ? `translate3d(0, ${dismissY}px, 0)`
                    : `translate3d(${pan.x}px, ${pan.y + dismissY}px, 0) scale(${zoom})`,
                  willChange: "transform",
                  transition: panAnimating
                    ? `transform ${panAnimationDuration}ms cubic-bezier(0.2, 0.8, 0.2, 1)`
                    : carousel.animating
                      ? "transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)"
                      : "none",
                }}
              />
            </Box>
          )}

          {nextAsset &&
            (isMobile ? (
              <MobilePhotoSlide
                key={nextAsset.assetId}
                asset={nextAsset}
                infoOpen={infoOpen}
                infoClosing={infoClosing}
                animateInfoScroll={infoScrollAnimating}
                viewportHeight={viewportHeight}
                viewportWidth={viewportWidth}
                onCloseInfo={closeInfo}
                onReuseParams={onReuseParams}
                onUseSeed={onUseSeed}
                style={{ transform: `translate3d(calc(100% + 24px), 0, 0)` }}
              />
            ) : (
              <ImageSlide
                asset={nextAsset}
                viewportWidth={viewportWidth}
                viewportHeight={viewportHeight}
                style={{ transform: `translate3d(calc(100% + 24px), 0, 0)` }}
              />
            ))}
        </Box>

        {/* =============================================================== */}
        {/* Overlay compositor layers — self-cleaning animations on top.    */}
        {/* =============================================================== */}
        {compositor.layers.map((layer) => (
          <OverlayLayerItem
            key={layer.id}
            layer={layer}
            onReap={compositor.reap}
          >
            {isMobile ? (
              <MobilePhotoSlide
                asset={layer.asset}
                interactive={false}
                infoOpen={infoOpen}
                infoClosing={infoClosing}
                animateInfoScroll={infoScrollAnimating}
                controlledScroll={layer.kind === "ghost" ? layer.infoScroll ?? infoScroll : undefined}
                viewportHeight={viewportHeight}
                viewportWidth={viewportWidth}
                onCloseInfo={closeInfo}
                onReuseParams={onReuseParams}
                onUseSeed={onUseSeed}
              />
            ) : (
              <ImageSlide
                asset={layer.asset}
                viewportWidth={viewportWidth}
                viewportHeight={viewportHeight}
              />
            )}
          </OverlayLayerItem>
        ))}

        {/* Shared-element Hero flight layer (gallery tile <-> viewer) */}
        {hero.flight && (
          <Box
            onTransitionEnd={hero.handleFlightTransitionEnd}
            sx={{
              position: "fixed",
              left: hero.flight.viewerRect.left,
              top: hero.flight.viewerRect.top,
              width: hero.flight.viewerRect.width,
              height: hero.flight.viewerRect.height,
              zIndex: 20,
              pointerEvents: "none",
              overflow: "hidden",
              willChange: "transform, clip-path, opacity",
              transformOrigin: "center center",
              transform: hero.flight.active
                ? hero.flight.endTransform
                : hero.flight.startTransform,
              clipPath: hero.flight.active
                ? hero.flight.endClipPath
                : hero.flight.startClipPath,
              opacity: hero.flight.fadeOut && hero.flight.active ? 0 : 1,
              transition: hero.flight.active
                ? `transform ${hero.flight.durationMs}ms ${HERO_EASING}, clip-path ${hero.flight.durationMs}ms ${HERO_EASING}, opacity ${hero.flight.durationMs}ms ease`
                : "none",
            }}
          >
            <ProgressivePhotoImg asset={hero.flight.asset} fillContainer />
          </Box>
        )}

        {/* Top Bar with Gradient Shadow Scrim */}
        <PhotoViewerTopBar
          asset={asset}
          currentIndex={displayIndex}
          totalCount={assets.length}
          isNarrow={isNarrow}
          chromeVisible={effectiveChromeVisible}
          hasPrompt={Boolean(promptText)}
          onClose={handleRequestClose}
          onPhotoToolsAsset={onPhotoToolsAsset}
          onEditAsset={onEditAsset}
          onAnimateAsset={onAnimateAsset}
          onExtendVideoAsset={
            onExtendVideoAsset
              ? (a) => onExtendVideoAsset(a, captureActiveVideoFrame())
              : undefined
          }
          onTrimVideoAsset={
            onTrimVideoAsset
              ? (a) => onTrimVideoAsset(a, captureActiveVideoFrame())
              : undefined
          }
          onReuseParams={onReuseParams}
          onDownload={onDownload}
          onToggleInfo={() => (infoOpen ? closeInfo() : openInfo())}
          onDelete={handleAnimatedDelete}
          onPurge={onPurge}
          onRestore={onRestore}
        />

        {/* Frosted Glass Prev / Next Chevrons */}
        {prevAsset && (
          <IconButton
            onClick={(e) => {
              e.stopPropagation();
              handleGoPrev();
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
              background: "rgba(0, 0, 0, 0.5)",
              opacity: effectiveChromeVisible ? 1 : 0,
              visibility: effectiveChromeVisible ? "visible" : "hidden",
              pointerEvents: effectiveChromeVisible ? "auto" : "none",
              "&:hover": { background: "rgba(0, 0, 0, 0.65)" },
              transition: "opacity 160ms ease, background-color 140ms ease",
            }}
          >
            <ChevronLeftIcon fontSize="large" />
          </IconButton>
        )}

        {nextAsset && (
          <IconButton
            onClick={(e) => {
              e.stopPropagation();
              handleGoNext();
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
              background: "rgba(0, 0, 0, 0.5)",
              opacity: effectiveChromeVisible ? 1 : 0,
              visibility: effectiveChromeVisible ? "visible" : "hidden",
              pointerEvents: effectiveChromeVisible ? "auto" : "none",
              "&:hover": { background: "rgba(0, 0, 0, 0.65)" },
              transition: "opacity 160ms ease, background-color 140ms ease",
            }}
          >
            <ChevronRightIcon fontSize="large" />
          </IconButton>
        )}

        {/* Bottom Prompt Scrim (omitted for videos so native controls stay unobstructed) */}
        {promptText && !activeIsVideo && (!isMobile || !infoOpen) && (
          <Box
            data-viewer-chrome="true"
            onClick={(e) => {
              e.stopPropagation();
              openInfo();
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
              opacity: effectiveChromeVisible ? 1 : 0,
              visibility: effectiveChromeVisible ? "visible" : "hidden",
              pointerEvents: effectiveChromeVisible ? "auto" : "none",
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

      {!isMobile && (
        <PhotoInfoPanel
          open={infoOpen && hero.phase === "idle"}
          asset={asset}
          isMobile={false}
          onClose={closeInfo}
          onReuseParams={onReuseParams}
          onUseSeed={onUseSeed}
        />
      )}
    </Dialog>
  );
};

export default PhotoViewerOverlay;
