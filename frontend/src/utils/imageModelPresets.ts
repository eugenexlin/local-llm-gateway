/**
 * Per-model quality preset lookup for the Image Studio.
 *
 * Each tier roughly maps to:
 *   rough     – fast preview / low VRAM (≈1× sweet-spot)
 *   standard  – default quality        (≈1× sweet-spot)
 *   max       – maximum quality        (≈1.75× sweet-spot, capped at 60)
 *
 * If a model is not listed, DEFAULTS are used.
 * Future: if the inference server publishes `params.steps` on `/models`,
 * resolveSteps() can prefer that value over this map.
 */

export type QualityTier = "rough" | "standard" | "max";

interface Preset {
  rough: number;
  standard: number;
  max: number;
}

const PRESETS: Record<string, Preset> = {
  "flux.2-dev":       { rough: 20, standard: 28, max: 50 },
  "flux.2-klein-4b":  { rough:  3, standard:  4, max:  8 },
  "flux.1-dev":       { rough: 15, standard: 20, max: 40 },
  "hunyuanimage-2.1": { rough: 20, standard: 35, max: 50 },
  "hunyuanimage-3.0": { rough: 30, standard: 40, max: 60 },
  "hunyuanimage-3.0-instruct-distil": { rough: 4, standard: 8, max: 12 },
  "qwen-image-2.1": { rough: 20, standard: 30, max: 50 },
  "qwen-image-edit-2511": { rough: 15, standard: 40, max: 50 },
  "krea-2-raw": { rough: 20, standard: 36, max: 52 },
  "krea-2-turbo": { rough: 4, standard: 8, max: 12 },
};

const DEFAULTS: Preset = { rough: 12, standard: 20, max: 40 };

/**
 * Resolve the step count for a given model + quality tier.
 * Unknown models fall back to `standard = 20`.
 */
export function resolveSteps(
  model: string | undefined | null,
  tier: QualityTier,
): number {
  if (!model) return DEFAULTS[tier];
  const key = model.toLowerCase();
  const preset = PRESETS[key] ?? DEFAULTS;
  return preset[tier] ?? preset.standard;
}
