import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Box } from "@mui/material";
import { isVideoAsset, type GalleryAsset } from "../../hooks/useImageApi";
import { getFittedImageSize } from "./imageTransformUtils";
import PhotoInfoPanel from "./PhotoInfoPanel";

const MAX_LOADED_URL_CACHE = 200;
const loadedFullUrls = new Set<string>();

export const markFullUrlLoaded = (url: string): void => {
  if (loadedFullUrls.has(url)) return;
  if (loadedFullUrls.size >= MAX_LOADED_URL_CACHE) {
    const first = loadedFullUrls.values().next().value;
    if (first) loadedFullUrls.delete(first);
  }
  loadedFullUrls.add(url);
};

export interface ProgressivePhotoImgProps {
  asset: GalleryAsset;
  viewportWidth?: number;
  viewportHeight?: number;
  /** Fill parent container 100% (used inside explicitly-sized hero containers). */
  fillContainer?: boolean;
  /** Enables native controls & autoplay when this is the active slide for a video asset. */
  interactiveVideo?: boolean;
  alt?: string;
  imgRef?: React.Ref<HTMLImageElement>;
  wrapperRef?: React.Ref<HTMLDivElement>;
  style?: React.CSSProperties;
  onDoubleClick?: React.MouseEventHandler<HTMLElement>;
  onMouseDown?: React.MouseEventHandler<HTMLElement>;
}

/**
 * Progressive viewer image: renders the tiny already-decoded `thumbUrl` on
 * frame 0 at the exact fitted dimensions, then swaps seamlessly to the full-res
 * `url` the instant it finishes loading (unmounting the thumbnail so
 * transparent cutouts never double-composite alpha edges).
 */
export const ProgressivePhotoImg: React.FC<ProgressivePhotoImgProps> = ({
  asset,
  viewportWidth = 0,
  viewportHeight = 0,
  fillContainer = false,
  interactiveVideo = false,
  alt = "",
  imgRef,
  wrapperRef,
  style,
  onDoubleClick,
  onMouseDown,
}) => {
  const isVideo = isVideoAsset(asset);
  const hasThumb = !isVideo && Boolean(asset.thumbUrl && asset.thumbUrl !== asset.url);
  const [fullLoaded, setFullLoaded] = useState(
    () => !hasThumb || loadedFullUrls.has(asset.url),
  );
  const localImgRef = useRef<HTMLImageElement | null>(null);

  const assignImgRef = useCallback(
    (node: HTMLImageElement | null) => {
      localImgRef.current = node;
      if (typeof imgRef === "function") imgRef(node);
      else if (imgRef && "current" in imgRef) {
        (imgRef as React.MutableRefObject<HTMLImageElement | null>).current = node;
      }
    },
    [imgRef],
  );

  useLayoutEffect(() => {
    const already = !hasThumb || loadedFullUrls.has(asset.url);
    if (already) {
      setFullLoaded(true);
      return;
    }
    const el = localImgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      markFullUrlLoaded(asset.url);
      setFullLoaded(true);
      return;
    }
    setFullLoaded(false);
  }, [asset.url, hasThumb]);

  const handleFullLoad = useCallback(() => {
    markFullUrlLoaded(asset.url);
    setFullLoaded(true);
  }, [asset.url]);

  const fitted =
    !fillContainer &&
    asset.width &&
    asset.height &&
    viewportWidth > 0 &&
    viewportHeight > 0
      ? getFittedImageSize(asset.width, asset.height, viewportWidth, viewportHeight)
      : null;

  if (isVideo) {
    const stopEvt = (e: React.SyntheticEvent) => {
      if (interactiveVideo) e.stopPropagation();
    };
    return (
      <div
        ref={wrapperRef}
        onClick={stopEvt}
        onDoubleClick={stopEvt}
        onMouseDown={stopEvt}
        onTouchStart={stopEvt}
        onTouchMove={stopEvt}
        onTouchEnd={stopEvt}
        style={{
          position: "relative",
          width: fillContainer ? "100%" : fitted ? fitted.width : "100%",
          height: fillContainer ? "100%" : fitted ? fitted.height : "100%",
          maxWidth: "100%",
          maxHeight: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
          ...style,
        }}
      >
        <video
          key={`${asset.assetId}-${interactiveVideo ? "live" : "static"}`}
          src={asset.url}
          data-active-video={interactiveVideo ? "true" : undefined}
          crossOrigin="use-credentials"
          controls={interactiveVideo}
          autoPlay={interactiveVideo}
          muted={!interactiveVideo}
          playsInline
          preload={interactiveVideo ? "auto" : "metadata"}
          style={{
            width: "100%",
            height: "100%",
            maxWidth: "100%",
            maxHeight: "100%",
            objectFit: "contain",
            display: "block",
            backgroundColor: "#000",
            pointerEvents: interactiveVideo ? "auto" : "none",
          }}
        />
      </div>
    );
  }

  if (fillContainer || fitted) {
    return (
      <div
        ref={wrapperRef}
        onDoubleClick={onDoubleClick}
        onMouseDown={onMouseDown}
        style={{
          position: "relative",
          width: fillContainer ? "100%" : fitted!.width,
          height: fillContainer ? "100%" : fitted!.height,
          flexShrink: 0,
          ...style,
        }}
      >
        {hasThumb && !fullLoaded && (
          <img
            src={asset.thumbUrl}
            alt=""
            draggable={false}
            decoding="sync"
            loading="eager"
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              objectFit: "contain",
              display: "block",
              pointerEvents: "none",
            }}
          />
        )}
        <img
          ref={assignImgRef}
          src={asset.url}
          alt={alt}
          data-viewer-image="true"
          draggable={false}
          decoding="async"
          loading="eager"
          onLoad={handleFullLoad}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "contain",
            display: "block",
            opacity: fullLoaded ? 1 : 0,
          }}
        />
      </div>
    );
  }

  // Fallback when natural dimensions are not yet known in metadata
  return (
    <img
      ref={assignImgRef}
      src={asset.url}
      alt={alt}
      data-viewer-image="true"
      draggable={false}
      decoding="async"
      loading="eager"
      onLoad={handleFullLoad}
      onDoubleClick={onDoubleClick}
      onMouseDown={onMouseDown}
      style={{
        maxWidth: "100%",
        maxHeight: "100%",
        objectFit: "contain",
        display: "block",
        ...style,
      }}
    />
  );
};

/** Static image element used by both neighbour slides and overlay layers. */
export const ImageSlide: React.FC<{
  asset: GalleryAsset;
  viewportWidth?: number;
  viewportHeight?: number;
  style?: React.CSSProperties;
}> = ({ asset, viewportWidth, viewportHeight, style }) => (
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
    <ProgressivePhotoImg
      asset={asset}
      viewportWidth={viewportWidth}
      viewportHeight={viewportHeight}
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
          {imageContent ?? (
            <ImageSlide
              asset={asset}
              viewportWidth={viewportWidth}
              viewportHeight={viewportHeight}
            />
          )}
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
