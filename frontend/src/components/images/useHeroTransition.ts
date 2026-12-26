import { useCallback, useEffect, useRef, useState } from "react";
import type { GalleryAsset } from "../../hooks/useImageApi";
import { getFittedImageSize, type ImageDimensions } from "./imageTransformUtils";

export interface HeroRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export type HeroPhase = "opening" | "idle" | "closing";

export interface HeroFlightState {
  asset: GalleryAsset;
  viewerRect: HeroRect;
  startTransform: string;
  endTransform: string;
  startClipPath: string;
  endClipPath: string;
  fadeOut: boolean;
  durationMs: number;
  active: boolean;
}

export interface HeroCloseVisualState {
  panX: number;
  panY: number;
  dismissY: number;
  zoom: number;
  infoScroll: number;
  isMobile: boolean;
  imageSize: ImageDimensions | null;
}

export interface UseHeroTransitionOptions {
  initialAsset: GalleryAsset | undefined;
  originRect?: HeroRect | null;
  isMobile: boolean;
  stageRef: React.RefObject<HTMLDivElement | null>;
  getCloseTargetRect?: (assetId: string) => HeroRect | null;
  onHiddenTileChange?: (assetId: string | null) => void;
  onFinishClose: () => void;
}

export interface UseHeroTransitionResult {
  phase: HeroPhase;
  flight: HeroFlightState | null;
  /** True while the hero element owns the image (base track should stay hidden). */
  hideBaseTrack: boolean;
  /** 0..1 multiplier for the viewer backdrop opacity. */
  backdropFactor: number;
  /** Duration (ms) for backdrop opacity transition during open/close. */
  backdropTransitionMs: number;
  triggerClose: (asset: GalleryAsset, visual: HeroCloseVisualState) => void;
  handleFlightTransitionEnd: (e: React.TransitionEvent<HTMLDivElement>) => void;
}

export const HERO_OPEN_MS = 240;
export const HERO_CLOSE_MS = 220;
export const HERO_FALLBACK_CLOSE_MS = 180;
export const HERO_EASING = "cubic-bezier(0.2, 0.85, 0.2, 1)";

const FULL_CLIP = "inset(0px 0px round 0px)";
const IDENTITY_TRANSFORM = "translate3d(0px, 0px, 0) scale(1)";

const getViewportRect = (): HeroRect => ({
  left: 0,
  top: 0,
  width: typeof window !== "undefined" ? window.innerWidth : 0,
  height: typeof window !== "undefined" ? window.innerHeight : 0,
});

const computeViewerRect = (
  stageRect: HeroRect,
  asset: GalleryAsset,
  fallbackSize?: ImageDimensions | null,
): HeroRect | null => {
  if (stageRect.width <= 0 || stageRect.height <= 0) return null;
  const fitted =
    asset.width && asset.height
      ? getFittedImageSize(asset.width, asset.height, stageRect.width, stageRect.height)
      : fallbackSize && fallbackSize.width > 0 && fallbackSize.height > 0
        ? fallbackSize
        : null;
  if (!fitted || fitted.width <= 0 || fitted.height <= 0) return null;
  return {
    left: stageRect.left + (stageRect.width - fitted.width) / 2,
    top: stageRect.top + (stageRect.height - fitted.height) / 2,
    width: fitted.width,
    height: fitted.height,
  };
};

const computeTileEndpoint = (
  viewerRect: HeroRect,
  tileRect: HeroRect,
  borderRadiusPx: number,
): { transform: string; clipPath: string } => {
  const scale = Math.max(
    tileRect.width / viewerRect.width,
    tileRect.height / viewerRect.height,
  );
  const safeScale = Number.isFinite(scale) && scale > 0.01 ? scale : 0.2;
  const dx =
    tileRect.left + tileRect.width / 2 - (viewerRect.left + viewerRect.width / 2);
  const dy =
    tileRect.top + tileRect.height / 2 - (viewerRect.top + viewerRect.height / 2);
  const insetX = Math.max(0, (viewerRect.width - tileRect.width / safeScale) / 2);
  const insetY = Math.max(0, (viewerRect.height - tileRect.height / safeScale) / 2);
  const unscaledRadius = borderRadiusPx / safeScale;

  return {
    transform: `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${safeScale.toFixed(5)})`,
    clipPath: `inset(${insetY.toFixed(2)}px ${insetX.toFixed(2)}px round ${unscaledRadius.toFixed(2)}px)`,
  };
};

const buildInitialOpenFlight = (
  asset: GalleryAsset | undefined,
  originRect: HeroRect | null | undefined,
  isMobile: boolean,
): HeroFlightState | null => {
  if (!asset || !originRect || originRect.width <= 0 || originRect.height <= 0) {
    return null;
  }
  const viewerRect = computeViewerRect(getViewportRect(), asset);
  if (!viewerRect) return null;
  const start = computeTileEndpoint(viewerRect, originRect, isMobile ? 0 : 2);
  return {
    asset,
    viewerRect,
    startTransform: start.transform,
    endTransform: IDENTITY_TRANSFORM,
    startClipPath: start.clipPath,
    endClipPath: FULL_CLIP,
    fadeOut: false,
    durationMs: HERO_OPEN_MS,
    active: false,
  };
};

/**
 * Orchestrates shared-element Hero zoom-in (gallery tile -> viewer center)
 * and shrink-back (viewer -> active photo's gallery tile) using GPU-only
 * `transform` + `clip-path` transitions.
 */
export function useHeroTransition({
  initialAsset,
  originRect,
  isMobile,
  stageRef,
  getCloseTargetRect,
  onHiddenTileChange,
  onFinishClose,
}: UseHeroTransitionOptions): UseHeroTransitionResult {
  const [flight, setFlight] = useState<HeroFlightState | null>(() =>
    buildInitialOpenFlight(initialAsset, originRect, isMobile),
  );
  const [phase, setPhase] = useState<HeroPhase>(() =>
    flight ? "opening" : "idle",
  );

  const phaseRef = useRef<HeroPhase>(phase);
  phaseRef.current = phase;
  const closingRef = useRef(false);
  const raf1Ref = useRef<number | null>(null);
  const raf2Ref = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const onFinishCloseRef = useRef(onFinishClose);
  onFinishCloseRef.current = onFinishClose;
  const onHiddenTileChangeRef = useRef(onHiddenTileChange);
  onHiddenTileChangeRef.current = onHiddenTileChange;

  const clearScheduled = useCallback(() => {
    if (raf1Ref.current !== null) {
      cancelAnimationFrame(raf1Ref.current);
      raf1Ref.current = null;
    }
    if (raf2Ref.current !== null) {
      cancelAnimationFrame(raf2Ref.current);
      raf2Ref.current = null;
    }
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const finishOpening = useCallback(() => {
    if (phaseRef.current !== "opening") return;
    clearScheduled();
    setPhase("idle");
    setFlight(null);
    onHiddenTileChangeRef.current?.(null);
  }, [clearScheduled]);

  const finishClosing = useCallback(() => {
    if (phaseRef.current !== "closing") return;
    clearScheduled();
    onHiddenTileChangeRef.current?.(null);
    onFinishCloseRef.current();
  }, [clearScheduled]);

  // Kick off the initial Hero open flight on frame 1
  useEffect(() => {
    if (phaseRef.current !== "opening" || !flight) return;
    onHiddenTileChangeRef.current?.(flight.asset.assetId);

    raf1Ref.current = requestAnimationFrame(() => {
      raf1Ref.current = null;
      raf2Ref.current = requestAnimationFrame(() => {
        raf2Ref.current = null;
        setFlight((prev) => (prev ? { ...prev, active: true } : prev));
      });
    });

    timerRef.current = window.setTimeout(finishOpening, HERO_OPEN_MS + 90);
    return () => clearScheduled();
    // Run only once on mount for the initial open flight.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Ensure any hidden gallery tile is always restored if the viewer unmounts
  // mid-flight (for example via browser Back navigation).
  useEffect(
    () => () => {
      clearScheduled();
      onHiddenTileChangeRef.current?.(null);
    },
    [clearScheduled],
  );

  const triggerClose = useCallback(
    (asset: GalleryAsset, visual: HeroCloseVisualState) => {
      if (closingRef.current) return;
      closingRef.current = true;
      clearScheduled();

      const stageBox = stageRef.current?.getBoundingClientRect();
      const stageRect: HeroRect =
        stageBox && stageBox.width > 0 && stageBox.height > 0
          ? {
              left: stageBox.left,
              top: stageBox.top,
              width: stageBox.width,
              height: stageBox.height,
            }
          : getViewportRect();

      const viewerRect = computeViewerRect(stageRect, asset, visual.imageSize);
      const tileRect = getCloseTargetRect?.(asset.assetId) ?? null;
      const validTile =
        tileRect && tileRect.width > 0 && tileRect.height > 0 ? tileRect : null;

      if (!viewerRect) {
        onHiddenTileChangeRef.current?.(null);
        onFinishCloseRef.current();
        return;
      }

      const startY = visual.panY + visual.dismissY - visual.infoScroll;
      const startTransform = `translate3d(${visual.panX.toFixed(2)}px, ${startY.toFixed(2)}px, 0) scale(${visual.zoom.toFixed(5)})`;

      if (validTile) {
        onHiddenTileChangeRef.current?.(asset.assetId);
        const end = computeTileEndpoint(
          viewerRect,
          validTile,
          visual.isMobile ? 0 : 2,
        );
        setPhase("closing");
        setFlight({
          asset,
          viewerRect,
          startTransform,
          endTransform: end.transform,
          startClipPath: FULL_CLIP,
          endClipPath: end.clipPath,
          fadeOut: false,
          durationMs: HERO_CLOSE_MS,
          active: false,
        });
        raf1Ref.current = requestAnimationFrame(() => {
          raf1Ref.current = null;
          raf2Ref.current = requestAnimationFrame(() => {
            raf2Ref.current = null;
            setFlight((prev) => (prev ? { ...prev, active: true } : prev));
          });
        });
        timerRef.current = window.setTimeout(finishClosing, HERO_CLOSE_MS + 90);
      } else {
        // Fallback when the tile isn't mounted (e.g., last item deleted or deep link)
        onHiddenTileChangeRef.current?.(null);
        setPhase("closing");
        setFlight({
          asset,
          viewerRect,
          startTransform,
          endTransform: `translate3d(${visual.panX.toFixed(2)}px, ${(startY + 24).toFixed(2)}px, 0) scale(${(visual.zoom * 0.92).toFixed(5)})`,
          startClipPath: FULL_CLIP,
          endClipPath: FULL_CLIP,
          fadeOut: true,
          durationMs: HERO_FALLBACK_CLOSE_MS,
          active: false,
        });
        raf1Ref.current = requestAnimationFrame(() => {
          raf1Ref.current = null;
          raf2Ref.current = requestAnimationFrame(() => {
            raf2Ref.current = null;
            setFlight((prev) => (prev ? { ...prev, active: true } : prev));
          });
        });
        timerRef.current = window.setTimeout(
          finishClosing,
          HERO_FALLBACK_CLOSE_MS + 80,
        );
      }
    },
    [clearScheduled, finishClosing, getCloseTargetRect, stageRef],
  );

  const handleFlightTransitionEnd = useCallback(
    (e: React.TransitionEvent<HTMLDivElement>) => {
      if (e.target !== e.currentTarget || e.propertyName !== "transform") return;
      if (phaseRef.current === "opening") finishOpening();
      else if (phaseRef.current === "closing") finishClosing();
    },
    [finishClosing, finishOpening],
  );

  const backdropFactor =
    phase === "opening"
      ? flight?.active
        ? 1
        : 0
      : phase === "closing"
        ? flight?.active
          ? 0
          : 1
        : 1;

  const backdropTransitionMs =
    phase === "opening"
      ? HERO_OPEN_MS
      : phase === "closing"
        ? flight?.durationMs ?? HERO_CLOSE_MS
        : 0;

  return {
    phase,
    flight,
    hideBaseTrack: phase !== "idle",
    backdropFactor,
    backdropTransitionMs,
    triggerClose,
    handleFlightTransitionEnd,
  };
}
