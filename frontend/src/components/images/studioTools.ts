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

export const MIN_IMAGE_DIM = 256;
export const MAX_IMAGE_DIM = 4096;

export function snapDimension(value: number, step: number = 16): number {
  const clamped = Math.max(MIN_IMAGE_DIM, Math.min(MAX_IMAGE_DIM, value));
  if (step <= 1) return Math.round(clamped);
  return Math.max(
    MIN_IMAGE_DIM,
    Math.min(MAX_IMAGE_DIM, Math.round(clamped / step) * step),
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
  align16: boolean = true,
): { width: number; height: number } {
  if (rw === rh) {
    const side = align16 ? snapDimension(baseSize, 16) : snapDimension(baseSize, 1);
    return { width: side, height: side };
  }
  const a = portrait ? rh : rw;
  const b = portrait ? rw : rh;
  const area = baseSize * baseSize;
  const step = align16 ? 16 : 1;
  return {
    width: snapDimension(Math.sqrt(area * (a / b)), step),
    height: snapDimension(Math.sqrt(area * (b / a)), step),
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
