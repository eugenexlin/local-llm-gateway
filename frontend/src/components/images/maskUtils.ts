/**
 * Pure helpers used by MaskEditorDialog to composite, export, and validate
 * mask bitmaps.  Kept out of the component so they can be unit-tested without
 * a DOM / jsdom dependency.
 *
 * FLUX.2 mask contract: white = "generate here", black = "preserve".
 */

export const MASK_FILL_WHITE = "#ffffff";
export const MASK_FILL_BLACK = "#000000";
export const MASK_BRUSH_COLOR = "#4d9fff"; // translucent blue overlay for preview
export const MASK_ERASER_COLOR = "#000000";

export interface BrushPoint {
  x: number; // normalised [0..1]
  y: number; // normalised [0..1]
}

export interface BrushPath {
  points: BrushPoint[];
  radius: number; // brush diameter as a fraction (0–1) of image width
}

/**
 * Paint a single stroke onto the given 2D context.  The brush is rendered as
 * a filled circle at each sample with a connecting line so it stays crisp at
 * any zoom level.
 */
export function paintStroke(
  ctx: CanvasRenderingContext2D,
  path: BrushPath,
  color: string = MASK_FILL_WHITE,
): void {
  if (path.points.length === 0) return;

  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  const r = (path.radius * cw) / 2;
  const d = r * 2;

  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = d;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (path.points.length === 1) {
    const p = path.points[0];
    ctx.beginPath();
    ctx.arc(p.x * cw, p.y * ch, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  for (let i = 1; i < path.points.length; i++) {
    const a = path.points[i - 1];
    const b = path.points[i];
    ctx.beginPath();
    ctx.moveTo(a.x * cw, a.y * ch);
    ctx.lineTo(b.x * cw, b.y * ch);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(b.x * cw, b.y * ch, r, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

/** Erase by repainting the path in black. */
export function eraseStroke(ctx: CanvasRenderingContext2D, path: BrushPath): void {
  paintStroke(ctx, path, MASK_FILL_BLACK);
}

/**
 * Invert the mask (swap black/white) and repaint onto the same canvas.
 */
export function invertMask(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { width, height } = canvas;
  const data = ctx.getImageData(0, 0, width, height);
  for (let i = 0; i < data.data.length; i += 4) {
    data.data[i] = 255 - data.data[i];
    data.data[i + 1] = 255 - data.data[i + 1];
    data.data[i + 2] = 255 - data.data[i + 2];
    data.data[i + 3] = 255;
  }
  ctx.putImageData(data, 0, 0);
}

/** Clear the mask canvas to solid black. */
export function clearMask(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = MASK_FILL_BLACK;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}

/** Validate the exported mask dimensions match the source image (±2 px). */
export function validateMaskDimensions(
  sourceW: number,
  sourceH: number,
  maskW: number,
  maskH: number,
): string | null {
  const tolerance = 2;
  if (
    Math.abs(sourceW - maskW) > tolerance ||
    Math.abs(sourceH - maskH) > tolerance
  ) {
    return `Mask (${maskW}x${maskH}) must match source image size (${sourceW}x${sourceH}).`;
  }
  return null;
}

/** Encode a mask canvas as a base64 data URL. */
export function maskCanvasToDataUrl(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL("image/png");
}
