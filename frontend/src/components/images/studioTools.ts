export interface RefImageItem {
  assetId?: string;
  previewUrl: string;
  dataUrl?: string;
  name: string;
  width?: number | null;
  height?: number | null;
  isCutout?: boolean;
}

export type EditSizeMode = "match_ref" | "custom";

/**
 * Extensible tool descriptor registry for Image Studio operations.
 * Future tools (upscale, outpaint, erase, crop) register here without
 * rewriting the gallery or drawer layout.
 */
export type StudioToolId = "generate" | "edit" | "inpaint";

export interface StudioToolDescriptor {
  id: StudioToolId;
  title: string;
  submitLabel: string;
  endpoint: "generations" | "edits";
}

export const STUDIO_TOOLS: Record<StudioToolId, StudioToolDescriptor> = {
  generate: {
    id: "generate",
    title: "Generate Image",
    submitLabel: "Generate",
    endpoint: "generations",
  },
  edit: {
    id: "edit",
    title: "Edit Image",
    submitLabel: "Apply Edit",
    endpoint: "edits",
  },
  inpaint: {
    id: "inpaint",
    title: "Inpaint Masked Area",
    submitLabel: "Inpaint",
    endpoint: "edits",
  },
};

/* ------------------------------------------------------------------ */
/* Model-agnostic resolution & aspect ratio helpers                    */
/* ------------------------------------------------------------------ */

export const BASE_SIZE_TIERS = [
  { base: 512, label: "512" },
  { base: 768, label: "768" },
  { base: 1024, label: "1024" },
  { base: 1440, label: "1440" },
  { base: 2048, label: "2048" },
] as const;

export const VIDEO_BASE_SIZE_TIERS = [
  { base: 384, label: "384" },
  { base: 512, label: "512" },
  { base: 640, label: "640" },
  { base: 768, label: "768" },
  { base: 1024, label: "1024" },
] as const;

export const RATIO_PRESETS = [
  { id: "1:1", rw: 1, rh: 1 },
  { id: "4:3", rw: 4, rh: 3 },
  { id: "3:2", rw: 3, rh: 2 },
  { id: "16:9", rw: 16, rh: 9 },
  { id: "21:9", rw: 21, rh: 9 },
  { id: "4:5", rw: 4, rh: 5 },
] as const;

export const STANDARD_SCREEN_SIZES = [
  { label: "720p", w: 1280, h: 720 },
  { label: "1080p", w: 1920, h: 1080 },
  { label: "1080p (/16)", w: 1920, h: 1088 },
  { label: "1440p", w: 2560, h: 1440 },
] as const;

export const VIDEO_STANDARD_SIZES = [
  { label: "360p", w: 640, h: 384 },
  { label: "480p", w: 832, h: 480 },
  { label: "576p", w: 1024, h: 576 },
  { label: "720p", w: 1280, h: 704 },
] as const;

export const MIN_IMAGE_DIM = 256;
export const MAX_IMAGE_DIM = 4096;

export function snapDimension(
  value: number,
  step: number = 16,
  minDim: number = MIN_IMAGE_DIM,
  maxDim: number = MAX_IMAGE_DIM,
): number {
  const clamped = Math.max(minDim, Math.min(maxDim, value));
  if (step <= 1) return Math.round(clamped);
  const alignedMin = Math.ceil(minDim / step) * step;
  const alignedMax = Math.floor(maxDim / step) * step;
  return Math.max(
    alignedMin,
    Math.min(alignedMax, Math.round(clamped / step) * step),
  );
}

/**
 * Computes area-matched W x H for any aspect ratio and square base size
 * (e.g., base 1024 -> area 1024^2), keeping 1:1 exact at base x base.
 */
export function computeDimensionsForRatio(
  rw: number,
  rh: number,
  baseSize: number,
  portrait: boolean,
  alignStep: boolean | number = true,
  minDim: number = MIN_IMAGE_DIM,
  maxDim: number = MAX_IMAGE_DIM,
): { width: number; height: number } {
  const step =
    typeof alignStep === "number" ? alignStep : alignStep ? 16 : 1;
  if (rw === rh) {
    const side = snapDimension(baseSize, step, minDim, maxDim);
    return { width: side, height: side };
  }
  const a = portrait ? rh : rw;
  const b = portrait ? rw : rh;
  const area = baseSize * baseSize;
  return {
    width: snapDimension(Math.sqrt(area * (a / b)), step, minDim, maxDim),
    height: snapDimension(Math.sqrt(area * (b / a)), step, minDim, maxDim),
  };
}

export function computeMatchedVideoDimensions(
  srcW: number,
  srcH: number,
  step: number = 32,
  targetArea: number = 768 * 512,
  maxDim: number = 1280,
  preserveExactIfValid: boolean = false,
): { width: number; height: number } {
  const minD = Math.max(256, step * 4);
  if (preserveExactIfValid && srcW >= minD && srcH >= minD && srcW <= maxDim && srcH <= maxDim) {
    return {
      width: snapDimension(srcW, step, minD, maxDim),
      height: snapDimension(srcH, step, minD, maxDim),
    };
  }
  const ratio = Math.max(0.25, Math.min(4.0, srcW / Math.max(1, srcH)));
  const rawW = Math.sqrt(targetArea * ratio);
  const rawH = Math.sqrt(targetArea / ratio);
  return {
    width: snapDimension(rawW, step, minD, maxDim),
    height: snapDimension(rawH, step, minD, maxDim),
  };
}

export function describeResolutionRatio(w: number, h: number): string {
  const std = STANDARD_SCREEN_SIZES.find(
    (s) => (s.w === w && s.h === h) || (s.w === h && s.h === w),
  );
  if (std) return w >= h ? std.label : `${std.label} V`;

  const ratio = w / Math.max(1, h);
  for (const preset of RATIO_PRESETS) {
    const land = preset.rw / preset.rh;
    const port = preset.rh / preset.rw;
    if (Math.abs(ratio - land) / land < 0.035) return preset.id;
    if (preset.rw !== preset.rh && Math.abs(ratio - port) / port < 0.035) {
      return `${preset.rh}:${preset.rw}`;
    }
  }
  return "Custom";
}
