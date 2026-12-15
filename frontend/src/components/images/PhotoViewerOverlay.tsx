import React, { useCallback, useEffect, useRef, useState } from "react";
import { Box, Dialog, IconButton, Typography, useMediaQuery, useTheme } from "@mui/material";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import type { GalleryAsset } from "../../hooks/useImageApi";
import { sharedGlassStyle } from "../../utils/styles";
import PhotoInfoPanel from "./PhotoInfoPanel";
import PhotoViewerTopBar from "./PhotoViewerTopBar";

export interface PhotoViewerOverlayProps {
  assets: GalleryAsset[];
  currentIndex: number;
  onChangeIndex: (index: number) => void;
  onClose: () => void;
  onEditAsset: (asset: GalleryAsset) => void;
  onPaintMaskAsset: (asset: GalleryAsset) => void;
  onReuseParams: (asset: GalleryAsset) => void;
  onUseSeed: (seed: number) => void;
  onDownload: (asset: GalleryAsset) => void;
  onDelete: (asset: GalleryAsset) => void;
  onPurge: (asset: GalleryAsset) => void;
  onRestore: (asset: GalleryAsset) => void;
}

const SLIDE_GAP_PX = 24;
const SLIDE_ANIM_MS = 220;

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
}) => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));
  const isNarrow = useMediaQuery(theme.breakpoints.down("sm"));

  const stageRef = useRef<HTMLDivElement | null>(null);
  const commitTimerRef = useRef<number | null>(null);

  const asset = assets[currentIndex];
  const prevAsset = currentIndex > 0 ? assets[currentIndex - 1] : null;
  const nextAsset = currentIndex < assets.length - 1 ? assets[currentIndex + 1] : null;

  const [chromeVisible, setChromeVisible] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  // Carousel / dismiss motion state
  const [trackX, setTrackX] = useState(0);
  const [dismissY, setDismissY] = useState(0);
  const [animating, setAnimating] = useState(false);

  const touchRef = useRef<{
    mode: "none" | "pending" | "horizontal" | "vertical" | "pan" | "pinch";
    startX: number;
    startY: number;
    startTime: number;
    startPanX: number;
    startPanY: number;
    pinchStartDist: number;
    pinchStartZoom: number;
    lastTapAt: number;
    moved: boolean;
  }>({
    mode: "none",
    startX: 0,
    startY: 0,
    startTime: 0,
    startPanX: 0,
    startPanY: 0,
    pinchStartDist: 0,
    pinchStartZoom: 1,
    lastTapAt: 0,
    moved: false,
  });

  const cancelPendingCommit = useCallback(() => {
    if (commitTimerRef.current !== null) {
      window.clearTimeout(commitTimerRef.current);
      commitTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => cancelPendingCommit();
  }, [cancelPendingCommit]);

  // Reset transforms whenever the active index changes
  useEffect(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setTrackX(0);
    setDismissY(0);
    setAnimating(false);
  }, [currentIndex]);

  const animateSlideTo = useCallback(
    (direction: -1 | 1) => {
      const targetIndex = currentIndex + direction;
      if (targetIndex < 0 || targetIndex >= assets.length) {
        setAnimating(true);
        setTrackX(0);
        return;
      }
      cancelPendingCommit();
      const stageW = stageRef.current?.clientWidth || window.innerWidth;
      const targetX = direction === 1 ? -(stageW + SLIDE_GAP_PX) : stageW + SLIDE_GAP_PX;
      setAnimating(true);
      setTrackX(targetX);
      commitTimerRef.current = window.setTimeout(() => {
        commitTimerRef.current = null;
        setAnimating(false);
        setTrackX(0);
        onChangeIndex(targetIndex);
      }, SLIDE_ANIM_MS);
    },
    [assets.length, cancelPendingCommit, currentIndex, onChangeIndex],
  );

  const goPrev = useCallback(() => {
    if (currentIndex > 0) animateSlideTo(-1);
  }, [animateSlideTo, currentIndex]);

  const goNext = useCallback(() => {
    if (currentIndex < assets.length - 1) animateSlideTo(1);
  }, [animateSlideTo, assets.length, currentIndex]);

  useEffect(() => {
    if (!asset) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "Escape") {
        if (infoOpen) setInfoOpen(false);
        else onClose();
      } else if (e.key === "ArrowLeft") {
        goPrev();
      } else if (e.key === "ArrowRight") {
        goNext();
      } else if (e.key.toLowerCase() === "i") {
        setInfoOpen((v) => !v);
      } else if (e.key.toLowerCase() === "d") {
        onDownload(asset);
      } else if ((e.key === "Delete" || e.key === "Backspace") && !asset.deletedAt) {
        onDelete(asset);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [asset, goNext, goPrev, infoOpen, onClose, onDelete, onDownload]);

  if (!asset) return null;

  const promptText =
    typeof asset.metadata?.prompt === "string" && asset.metadata.prompt.trim()
      ? asset.metadata.prompt.trim()
      : null;

  const toggleDoubleZoom = () => {
    if (zoom > 1.05) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
    } else {
      setZoom(2.2);
      setPan({ x: 0, y: 0 });
    }
  };

  const onStageTouchStart = (e: React.TouchEvent) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, a, [role='button'], [data-viewer-chrome]")) {
      touchRef.current.mode = "none";
      return;
    }
    cancelPendingCommit();
    setAnimating(false);
    const st = touchRef.current;
    st.moved = false;

    if (e.touches.length === 2) {
      st.mode = "pinch";
      st.pinchStartDist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY,
      );
      st.pinchStartZoom = zoom;
      return;
    }

    if (e.touches.length === 1) {
      st.startX = e.touches[0].clientX;
      st.startY = e.touches[0].clientY;
      st.startTime = Date.now();
      st.startPanX = pan.x;
      st.startPanY = pan.y;
      st.mode = zoom > 1.05 ? "pan" : "pending";
    }
  };

  const onStageTouchMove = (e: React.TouchEvent) => {
    const st = touchRef.current;
    if (st.mode === "pinch" && e.touches.length === 2 && st.pinchStartDist > 0) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY,
      );
      const nextZoom = Math.max(1, Math.min(4, st.pinchStartZoom * (dist / st.pinchStartDist)));
      setZoom(nextZoom);
      if (nextZoom <= 1.02) setPan({ x: 0, y: 0 });
      st.moved = true;
      return;
    }

    if (e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - st.startX;
    const dy = e.touches[0].clientY - st.startY;
    if (Math.hypot(dx, dy) > 8) st.moved = true;

    if (st.mode === "pending" && Math.hypot(dx, dy) >= 8) {
      st.mode = Math.abs(dx) >= Math.abs(dy) ? "horizontal" : "vertical";
    }

    if (st.mode === "pan") {
      setPan({ x: st.startPanX + dx, y: st.startPanY + dy });
    } else if (st.mode === "horizontal") {
      const atLeftEdge = dx > 0 && !prevAsset;
      const atRightEdge = dx < 0 && !nextAsset;
      setTrackX(atLeftEdge || atRightEdge ? dx * 0.28 : dx);
    } else if (st.mode === "vertical") {
      setDismissY(dy > 0 ? dy : 0);
    }
  };

  const onStageTouchEnd = () => {
    const st = touchRef.current;
    if (st.mode === "none") return;
    const elapsed = Math.max(1, Date.now() - st.startTime);

    if (st.mode === "horizontal") {
      const velocity = Math.abs(trackX) / elapsed;
      const stageW = stageRef.current?.clientWidth || window.innerWidth;
      const threshold = Math.min(85, stageW * 0.22);
      const triggered = Math.abs(trackX) > threshold || (velocity > 0.35 && Math.abs(trackX) > 24);

      if (triggered && trackX < 0 && nextAsset) {
        animateSlideTo(1);
      } else if (triggered && trackX > 0 && prevAsset) {
        animateSlideTo(-1);
      } else {
        setAnimating(true);
        setTrackX(0);
      }
    } else if (st.mode === "vertical") {
      if (dismissY > 95) {
        onClose();
      } else {
        setAnimating(true);
        setDismissY(0);
      }
    } else if (!st.moved && st.mode !== "pinch") {
      const now = Date.now();
      // Ignore the first tap of a double-tap so the zoom gesture stays intact.
      if (now - st.lastTapAt < 280) {
        toggleDoubleZoom();
        st.lastTapAt = 0;
      } else {
        st.lastTapAt = now;
        setChromeVisible((v) => !v);
      }
    }
    st.mode = "none";
  };

  const dismissOpacity = Math.max(0.32, 1 - dismissY / 340);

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
        "& .MuiDialog-container": {
          height: "100%",
        },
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
          onTouchStart={onStageTouchStart}
          onTouchMove={onStageTouchMove}
          onTouchEnd={onStageTouchEnd}
          onClick={(e) => {
            // Tapping the black backdrop area (not the image itself) dismisses
            // the viewer, matching mobile gallery muscle-memory for "back".
            if (e.target === e.currentTarget) {
              onClose();
            }
          }}
        >
          {/* 3-Pane Carousel Track (Previous | Current | Next) */}
          <Box
            sx={{
              position: "relative",
              width: "100%",
              height: "100%",
              transform: `translate3d(${trackX}px, 0, 0)`,
              transition: animating
                ? `transform ${SLIDE_ANIM_MS}ms cubic-bezier(0.2, 0.85, 0.2, 1)`
                : "none",
            }}
          >
            {/* Previous Neighbor Slide */}
            {prevAsset && (
              <Box
                sx={{
                  position: "absolute",
                  inset: 0,
                  transform: `translate3d(calc(-100% - ${SLIDE_GAP_PX}px), 0, 0)`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  pointerEvents: "none",
                }}
              >
                <Box
                  component="img"
                  src={prevAsset.url}
                  alt=""
                  draggable={false}
                  sx={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", display: "block" }}
                />
              </Box>
            )}

            {/* Active Slide */}
            <Box
              sx={{
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
              onClick={(e) => {
                if (e.target === e.currentTarget) setChromeVisible((v) => !v);
              }}
            >
              <Box
                component="img"
                src={asset.url}
                alt={promptText ?? "Image preview"}
                draggable={false}
                onDoubleClick={toggleDoubleZoom}
                onClick={() => {
                  if (!isMobile) setChromeVisible((v) => !v);
                }}
                sx={{
                  maxWidth: "100%",
                  maxHeight: "100%",
                  objectFit: "contain",
                  display: "block",
                  cursor: zoom > 1.05 ? "zoom-out" : "zoom-in",
                  transform: `translate3d(${pan.x}px, ${pan.y + dismissY}px, 0) scale(${zoom})`,
                  transition: animating
                    ? "transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1)"
                    : "none",
                }}
              />
            </Box>

            {/* Next Neighbor Slide */}
            {nextAsset && (
              <Box
                sx={{
                  position: "absolute",
                  inset: 0,
                  transform: `translate3d(calc(100% + ${SLIDE_GAP_PX}px), 0, 0)`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  pointerEvents: "none",
                }}
              >
                <Box
                  component="img"
                  src={nextAsset.url}
                  alt=""
                  draggable={false}
                  sx={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", display: "block" }}
                />
              </Box>
            )}
          </Box>

          {/* Top Bar with Gradient Shadow Scrim */}
          <PhotoViewerTopBar
            asset={asset}
            currentIndex={currentIndex}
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
            onDelete={onDelete}
            onPurge={onPurge}
            onRestore={onRestore}
          />

          {/* Desktop Frosted Glass Prev / Next Chevrons */}
          {!isMobile && prevAsset && (
            <IconButton
              onClick={(e) => {
                e.stopPropagation();
                goPrev();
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
                goNext();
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
