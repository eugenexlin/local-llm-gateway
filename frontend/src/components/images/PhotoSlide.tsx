import React, { useCallback, useEffect, useRef, useState } from "react";
import { Box } from "@mui/material";
import type { GalleryAsset } from "../../hooks/useImageApi";
import PhotoInfoPanel from "./PhotoInfoPanel";

/** Static image element used by both the main slide and overlay layers. */
export const ImageSlide: React.FC<{
  asset: GalleryAsset;
  style?: React.CSSProperties;
}> = ({ asset, style }) => (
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
      data-viewer-image="true"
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

export const MOBILE_INFO_REVEAL_RATIO = 0.66;
export const MOBILE_INFO_CLOSE_DURATION_MS = 220;
export const MOBILE_INFO_OPEN_DURATION_MS = 220;
export const MOBILE_INFO_CARD_RADIUS_PX = 20;
export const MOBILE_INFO_CARD_OVERLAP_PX = MOBILE_INFO_CARD_RADIUS_PX;
/** Close below half of the target visible panel height (33% for a long panel). */
export const MOBILE_INFO_CLOSE_RATIO = 0.5;

/** Bottom edge of the image as rendered by the existing contain/max-size layout. */
export const getFittedImageBottom = (
  asset: Pick<GalleryAsset, "width" | "height">,
  viewportWidth: number,
  viewportHeight: number,
): number => {
  const stageHeight = Math.max(0, viewportHeight);
  if (stageHeight <= 0) return 0;
  if (
    !asset.width ||
    !asset.height ||
    asset.width <= 0 ||
    asset.height <= 0 ||
    viewportWidth <= 0
  ) {
    return stageHeight;
  }

  // The images use max-width/max-height without an explicit upscale width.
  const scale = Math.min(1, viewportWidth / asset.width, stageHeight / asset.height);
  const fittedHeight = asset.height * scale;
  return (stageHeight + fittedHeight) / 2;
};

export interface MobileInfoMetrics {
  imageBottom: number;
  targetPanelHeight: number;
  maxScroll: number;
  reveal: number;
}

/** Shared geometry for the active slide, adjacent slides, and compositor layers. */
export const getMobileInfoMetrics = (
  viewportHeight: number,
  imageBottom: number,
  panelHeight: number,
): MobileInfoMetrics => {
  const stageHeight = Math.max(0, viewportHeight);
  const safeImageBottom = Math.max(0, Math.min(stageHeight, imageBottom));
  // The default open position always exposes 66% of the stage. The mobile
  // panel wrapper enforces this minimum height, while longer metadata can
  // still extend beyond it and scroll.
  const targetPanelHeight = stageHeight * MOBILE_INFO_REVEAL_RATIO;
  const maxScroll =
    panelHeight > 0
      ? Math.max(
          0,
          safeImageBottom - MOBILE_INFO_CARD_OVERLAP_PX + panelHeight - stageHeight,
        )
      : Math.max(0, stageHeight * MOBILE_INFO_REVEAL_RATIO - MOBILE_INFO_CARD_OVERLAP_PX);
  const reveal = Math.max(
    0,
    Math.min(
      maxScroll,
      safeImageBottom -
        MOBILE_INFO_CARD_OVERLAP_PX -
        (stageHeight - targetPanelHeight),
    ),
  );

  return { imageBottom: safeImageBottom, targetPanelHeight, maxScroll, reveal };
};

/** Visible panel height in px at a particular shared-surface offset. */
export const getMobilePanelVisibility = (
  viewportHeight: number,
  imageBottom: number,
  panelHeight: number,
  scroll: number,
): number => {
  const stageHeight = Math.max(0, viewportHeight);
  if (stageHeight <= 0) return 0;
  const safeImageBottom = Math.max(0, Math.min(stageHeight, imageBottom));
  const effectivePanelHeight =
    panelHeight > 0 ? panelHeight : stageHeight * MOBILE_INFO_REVEAL_RATIO;
  const panelTop = safeImageBottom - MOBILE_INFO_CARD_OVERLAP_PX - scroll;
  const visibleTop = Math.max(0, panelTop);
  const visibleBottom = Math.min(stageHeight, panelTop + effectivePanelHeight);
  return Math.max(0, visibleBottom - visibleTop);
};

interface MobilePhotoSlideProps {
  asset: GalleryAsset;
  style?: React.CSSProperties;
  infoOpen: boolean;
  infoClosing?: boolean;
  animateInfoScroll?: boolean;
  /** Controlled vertical offset for the active slide. Undefined uses a fresh reveal position. */
  controlledScroll?: number;
  viewportHeight: number;
  viewportWidth: number;
  onPanelHeightChange?: (height: number) => void;
  onCloseInfo: () => void;
  onReuseParams?: (asset: GalleryAsset) => void;
  onUseSeed?: (seed: number) => void;
  /** The active slide supplies its interactive image; other slides use ImageSlide. */
  imageContent?: React.ReactNode;
  /** Snapshot layers must not capture a new touch while they are being removed. */
  interactive?: boolean;
}

/**
 * A mobile photo/details pair. The photo and auto-height panel share one
 * vertical transform, while the outer slide remains responsible for horizontal
 * carousel motion and clipping.
 */
export const MobilePhotoSlide: React.FC<MobilePhotoSlideProps> = ({
  asset,
  style,
  infoOpen,
  infoClosing = false,
  animateInfoScroll = false,
  controlledScroll,
  viewportHeight,
  viewportWidth,
  onPanelHeightChange,
  onCloseInfo,
  onReuseParams,
  onUseSeed,
  imageContent,
  interactive = true,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [panelHeight, setPanelHeight] = useState(0);
  const [panelFadeIn, setPanelFadeIn] = useState(infoOpen);
  const imageBottom = getFittedImageBottom(asset, viewportWidth, viewportHeight);
  const metrics = getMobileInfoMetrics(viewportHeight, imageBottom, panelHeight);

  useEffect(() => {
    if (!infoOpen) {
      setPanelFadeIn(false);
      return;
    }
    const frame = requestAnimationFrame(() => setPanelFadeIn(true));
    return () => cancelAnimationFrame(frame);
  }, [infoOpen]);

  const updatePanelHeight = useCallback(() => {
    const height = panelRef.current?.getBoundingClientRect().height ?? 0;
    setPanelHeight(height);
    onPanelHeightChange?.(height);
  }, [onPanelHeightChange]);

  useEffect(() => {
    if (!infoOpen) {
      setPanelHeight(0);
      onPanelHeightChange?.(0);
      return;
    }

    const element = panelRef.current;
    if (!element) {
      onPanelHeightChange?.(0);
      return;
    }
    updatePanelHeight();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updatePanelHeight);
    observer.observe(element);
    return () => observer.disconnect();
  }, [asset.assetId, infoOpen, onPanelHeightChange, updatePanelHeight]);

  const scroll = infoOpen && !infoClosing ? controlledScroll ?? metrics.reveal : 0;

  return (
    <Box
      sx={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        pointerEvents: interactive ? undefined : "none",
      }}
      style={style}
    >
      <Box
        sx={{
          width: "100%",
          height: infoOpen ? "auto" : "100%",
          transform: `translate3d(0, ${-scroll}px, 0)`,
          transition: infoClosing
            ? `transform ${MOBILE_INFO_CLOSE_DURATION_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)`
            : animateInfoScroll
              ? `transform ${MOBILE_INFO_OPEN_DURATION_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)`
              : "none",
          willChange: "transform",
        }}
      >
        <Box
          sx={{
            position: "relative",
            height: infoOpen
              ? viewportHeight > 0
                ? viewportHeight
                : "100dvh"
              : "100%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {imageContent ?? <ImageSlide asset={asset} />}
        </Box>
        {infoOpen && (
          <Box
            ref={panelRef}
            data-viewer-info-panel="true"
            sx={{
              position: "relative",
              zIndex: 1,
              width: "100%",
              minHeight:
                viewportHeight > 0
                  ? viewportHeight * MOBILE_INFO_REVEAL_RATIO
                  : "66dvh",
              bgcolor: "background.paper",
              borderRadius: `${MOBILE_INFO_CARD_RADIUS_PX}px ${MOBILE_INFO_CARD_RADIUS_PX}px 0 0`,
              overflow: "hidden",
              boxShadow: "0 -12px 32px rgba(0, 0, 0, 0.28)",
              opacity: infoClosing ? 0 : panelFadeIn ? 1 : 0,
              pointerEvents: !interactive || infoClosing ? "none" : "auto",
              transition: "opacity 180ms ease",
            }}
            style={{
              marginTop:
                imageBottom - viewportHeight - MOBILE_INFO_CARD_OVERLAP_PX,
            }}
          >
            <Box
              aria-hidden="true"
              sx={{
                position: "absolute",
                top: 6,
                left: "50%",
                transform: "translateX(-50%)",
                width: 36,
                height: 4,
                borderRadius: "999px",
                bgcolor: "text.secondary",
                opacity: 0.55,
                pointerEvents: "none",
              }}
            />
            <PhotoInfoPanel
              open
              asset={asset}
              isMobile
              onClose={onCloseInfo}
              onReuseParams={onReuseParams}
              onUseSeed={onUseSeed}
            />
          </Box>
        )}
      </Box>
    </Box>
  );
};
