export const MAX_IMAGE_ZOOM = 4;
export const DEFAULT_DOUBLE_TAP_ZOOM = 2;

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface PanBounds {
  x: number;
  y: number;
}

/** Size of the untransformed image after the viewer's contain/no-upscale fit. */
export function getFittedImageSize(
  naturalWidth: number | null | undefined,
  naturalHeight: number | null | undefined,
  viewportWidth: number,
  viewportHeight: number,
): ImageDimensions | null {
  if (
    !naturalWidth ||
    !naturalHeight ||
    naturalWidth <= 0 ||
    naturalHeight <= 0 ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    return null;
  }

  const scale = Math.min(
    1,
    viewportWidth / naturalWidth,
    viewportHeight / naturalHeight,
  );
  return {
    width: naturalWidth * scale,
    height: naturalHeight * scale,
  };
}

/** Maximum center-relative pan that keeps an overflowing image covering the stage. */
export function getPanBounds(
  image: ImageDimensions,
  zoom: number,
  viewportWidth: number,
  viewportHeight: number,
): PanBounds | null {
  if (
    image.width <= 0 ||
    image.height <= 0 ||
    zoom <= 0 ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    return null;
  }

  return {
    x: Math.max(0, (image.width * zoom - viewportWidth) / 2),
    y: Math.max(0, (image.height * zoom - viewportHeight) / 2),
  };
}

export function clampPan(pan: Point, bounds: PanBounds): Point {
  return {
    x: Math.max(-bounds.x, Math.min(bounds.x, pan.x)),
    y: Math.max(-bounds.y, Math.min(bounds.y, pan.y)),
  };
}

export interface ZoomTransformInput {
  startZoom: number;
  zoom: number;
  startPan: Point;
  startPoint: Point;
  point: Point;
  center: Point;
  image: ImageDimensions | null;
  viewportWidth: number;
  viewportHeight: number;
}

/** Preserve a focal point while zooming, then clamp the resulting pan. */
export function resolveZoomTransform({
  startZoom,
  zoom,
  startPan,
  startPoint,
  point,
  center,
  image,
  viewportWidth,
  viewportHeight,
}: ZoomTransformInput): { zoom: number; pan: Point } {
  const nextZoom = Math.max(1, Math.min(MAX_IMAGE_ZOOM, zoom));
  if (nextZoom <= 1.02 || startZoom <= 0) {
    return { zoom: 1, pan: { x: 0, y: 0 } };
  }

  const ratio = nextZoom / startZoom;
  let pan = {
    x:
      startPan.x * ratio +
      (point.x - startPoint.x) +
      (1 - ratio) * (startPoint.x - center.x),
    y:
      startPan.y * ratio +
      (point.y - startPoint.y) +
      (1 - ratio) * (startPoint.y - center.y),
  };
  if (image) {
    const bounds = getPanBounds(
      image,
      nextZoom,
      viewportWidth,
      viewportHeight,
    );
    if (bounds) pan = clampPan(pan, bounds);
  }
  return { zoom: nextZoom, pan };
}

/** Allow a small, damped overshoot beyond an edge while the finger is down. */
export function applyPanResistance(
  pan: Point,
  bounds: PanBounds | null,
  resistance = 0.22,
): Point {
  if (!bounds) return pan;
  const resist = (value: number, maximum: number) => {
    if (value > maximum) {
      return maximum + Math.min(64, (value - maximum) * resistance);
    }
    if (value < -maximum) {
      return -maximum - Math.min(64, (-maximum - value) * resistance);
    }
    return value;
  };
  return {
    x: resist(pan.x, bounds.x),
    y: resist(pan.y, bounds.y),
  };
}

export interface PanRelease {
  pan: Point;
  duration: number;
}

/** Project a recent flick, clamp it to the image, and choose a short ease duration. */
export function resolvePanRelease(
  current: Point,
  velocity: Point,
  bounds: PanBounds | null,
): PanRelease {
  if (!bounds) return { pan: current, duration: 0 };

  const speed = Math.hypot(velocity.x, velocity.y);
  const gliding = speed > 0.08;
  const projected = gliding
    ? {
        x: current.x + velocity.x * 180,
        y: current.y + velocity.y * 180,
      }
    : current;
  const target = clampPan(projected, bounds);
  const outside =
    current.x < -bounds.x ||
    current.x > bounds.x ||
    current.y < -bounds.y ||
    current.y > bounds.y;
  const moved =
    Math.abs(target.x - current.x) > 0.5 ||
    Math.abs(target.y - current.y) > 0.5;
  const glideDuration = gliding
    ? Math.min(320, 120 + speed * 160)
    : 0;

  return {
    pan: target,
    duration: !moved ? 0 : outside ? Math.max(180, glideDuration) : glideDuration,
  };
}
