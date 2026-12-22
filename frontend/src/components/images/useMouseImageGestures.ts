import { useCallback, useEffect, useRef } from "react";
import {
  MAX_IMAGE_ZOOM,
  applyPanResistance,
  getPanBounds,
  resolvePanRelease,
  resolveZoomTransform,
  type ImageDimensions,
  type Point,
} from "./imageTransformUtils";

interface Ref<T> {
  current: T;
}

interface MouseImageGesturesOptions {
  stageRef: Ref<HTMLElement | null>;
  assetId: string | null;
  didDragRef: Ref<boolean>;
  lastTouchEndAtRef: Ref<number>;
  isMobileLayout: boolean;
  getInfoOpen: () => boolean;
  isTouchActive: () => boolean;
  getZoom: () => number;
  getPan: () => Point;
  getImageSize: () => ImageDimensions | null;
  getStageWidth: () => number;
  getStageHeight: () => number;
  setZoom: (zoom: number) => void;
  setPan: (pan: Point) => void;
  onPanRelease: (pan: Point, duration: number) => void;
  cancelPanAnimation: () => void;
  syncPanToVisual: () => void;
}

interface MousePanState {
  active: boolean;
  moved: boolean;
  startX: number;
  startY: number;
  startPanX: number;
  startPanY: number;
  currentX: number;
  currentY: number;
  lastX: number;
  lastY: number;
  lastTime: number;
  velocityX: number;
  velocityY: number;
}

const initialMousePan = (): MousePanState => ({
  active: false,
  moved: false,
  startX: 0,
  startY: 0,
  startPanX: 0,
  startPanY: 0,
  currentX: 0,
  currentY: 0,
  lastX: 0,
  lastY: 0,
  lastTime: 0,
  velocityX: 0,
  velocityY: 0,
});

export function useMouseImageGestures(options: MouseImageGesturesOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const panRef = useRef<MousePanState>(initialMousePan());
  const cleanupRef = useRef<(() => void) | null>(null);
  const stageRef = options.stageRef;

  const stopListening = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
  }, []);

  useEffect(() => stopListening, [stopListening]);

  const getBounds = useCallback(() => {
    const opts = optionsRef.current;
    const image = opts.getImageSize();
    if (!image) return null;
    return getPanBounds(
      image,
      opts.getZoom(),
      opts.getStageWidth(),
      opts.getStageHeight(),
    );
  }, []);

  const onMouseDown = useCallback(
    (event: React.MouseEvent) => {
      const opts = optionsRef.current;
      if (event.button !== 0 || opts.getZoom() <= 1.05) return;
      if (opts.isMobileLayout && opts.getInfoOpen()) return;
      if (opts.isTouchActive()) return;
      if (Date.now() - opts.lastTouchEndAtRef.current < 500) return;

      stopListening();
      opts.syncPanToVisual();
      opts.cancelPanAnimation();
      opts.didDragRef.current = false;
      const pan = opts.getPan();
      const now = Date.now();
      const state = panRef.current;
      Object.assign(state, {
        active: true,
        moved: false,
        startX: event.clientX,
        startY: event.clientY,
        startPanX: pan.x,
        startPanY: pan.y,
        currentX: pan.x,
        currentY: pan.y,
        lastX: event.clientX,
        lastY: event.clientY,
        lastTime: now,
        velocityX: 0,
        velocityY: 0,
      });

      const handleMove = (moveEvent: MouseEvent) => {
        const currentOptions = optionsRef.current;
        const now = Date.now();
        const rawPan = {
          x: state.startPanX + moveEvent.clientX - state.startX,
          y: state.startPanY + moveEvent.clientY - state.startY,
        };
        const nextPan = applyPanResistance(rawPan, getBounds());
        state.currentX = nextPan.x;
        state.currentY = nextPan.y;
        state.moved =
          state.moved ||
          Math.hypot(
            moveEvent.clientX - state.startX,
            moveEvent.clientY - state.startY,
          ) > 3;
        currentOptions.didDragRef.current = state.moved;
        currentOptions.setPan(nextPan);

        const sampleElapsed = Math.max(1, now - state.lastTime);
        const instantaneousX = (moveEvent.clientX - state.lastX) / sampleElapsed;
        const instantaneousY = (moveEvent.clientY - state.lastY) / sampleElapsed;
        const blend = 0.35;
        state.velocityX = state.velocityX * (1 - blend) + instantaneousX * blend;
        state.velocityY = state.velocityY * (1 - blend) + instantaneousY * blend;
        state.lastX = moveEvent.clientX;
        state.lastY = moveEvent.clientY;
        state.lastTime = now;
      };

      const handleUp = () => {
        const currentOptions = optionsRef.current;
        const now = Date.now();
        cleanup();
        state.active = false;
        if (!state.moved) {
          currentOptions.didDragRef.current = false;
          return;
        }
        const velocity =
          now - state.lastTime > 100
            ? { x: 0, y: 0 }
            : { x: state.velocityX, y: state.velocityY };
        const release = resolvePanRelease(
          { x: state.currentX, y: state.currentY },
          velocity,
          getBounds(),
        );
        currentOptions.onPanRelease(release.pan, release.duration);
      };

      const handleCancel = () => {
        const currentOptions = optionsRef.current;
        if (state.moved) {
          const release = resolvePanRelease(
            { x: state.currentX, y: state.currentY },
            { x: 0, y: 0 },
            getBounds(),
          );
          state.currentX = release.pan.x;
          state.currentY = release.pan.y;
          currentOptions.setPan(release.pan);
        }
        state.active = false;
        state.moved = false;
        cleanup();
      };

      const cleanup = () => {
        window.removeEventListener("mousemove", handleMove);
        window.removeEventListener("mouseup", handleUp);
        window.removeEventListener("blur", handleCancel);
        if (cleanupRef.current === cleanup) cleanupRef.current = null;
      };
      cleanupRef.current = cleanup;
      window.addEventListener("mousemove", handleMove);
      window.addEventListener("mouseup", handleUp);
      window.addEventListener("blur", handleCancel);
    },
    [getBounds, stopListening],
  );

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const handleWheel = (event: WheelEvent) => {
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest(
          "[data-viewer-info-panel], [data-viewer-chrome], button, a, [role='button']",
        )
      ) {
        return;
      }
      const opts = optionsRef.current;
      if (opts.isMobileLayout && opts.getInfoOpen()) return;
      event.preventDefault();
      const delta =
        event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 100 : 1);
      if (!delta) return;
      opts.syncPanToVisual();
      const currentZoom = opts.getZoom();
      const nextZoom = Math.max(
        1,
        Math.min(MAX_IMAGE_ZOOM, currentZoom * Math.exp(-delta * 0.0015)),
      );
      const stageWidth = opts.getStageWidth();
      const stageHeight = opts.getStageHeight();
      const rect = stage.getBoundingClientRect();
      const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const transform = resolveZoomTransform({
        startZoom: currentZoom,
        zoom: nextZoom,
        startPan: opts.getPan(),
        startPoint: point,
        point,
        center: { x: stageWidth / 2, y: stageHeight / 2 },
        image: opts.getImageSize(),
        viewportWidth: stageWidth,
        viewportHeight: stageHeight,
      });
      opts.cancelPanAnimation();
      opts.setZoom(transform.zoom);
      opts.setPan(transform.pan);
    };
    stage.addEventListener("wheel", handleWheel, { passive: false });
    return () => stage.removeEventListener("wheel", handleWheel);
  }, [stageRef, options.assetId]);

  return { onMouseDown };
}
