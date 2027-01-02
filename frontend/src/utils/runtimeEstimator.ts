import { isVideoAsset, type GalleryAsset } from "../hooks/useImageApi";

export interface RuntimeEstimate {
  seconds: number;
  label: string;
  severity: "normal" | "warn";
  calibrated: boolean;
}

export function formatRoughDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "~1s";
  const s = Math.max(1, Math.round(sec));
  if (s < 60) return `~${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (rem < 5) return `~${m}m`;
  return `~${m}m ${rem}s`;
}

function getDefaultImageBaseline(model: string): { overheadSec: number; secPerStepMpix: number } {
  const m = (model || "").toLowerCase();
  if (m.includes("klein") || m.includes("schnell") || m.includes("distil")) {
    return { overheadSec: 2.0, secPerStepMpix: 0.45 };
  }
  if (m.includes("hunyuan") || m.includes("qwen")) {
    return { overheadSec: 5.0, secPerStepMpix: 1.4 };
  }
  if (m.includes("flux2") || m.includes("flux-2")) {
    return { overheadSec: 3.5, secPerStepMpix: 1.2 };
  }
  return { overheadSec: 2.5, secPerStepMpix: 0.8 };
}

export function estimateImageRuntime(opts: {
  model: string;
  width: number;
  height: number;
  steps: number;
  batchCount: number;
  historyAssets: GalleryAsset[];
}): RuntimeEstimate {
  const mp = Math.max(0.25, (opts.width * opts.height) / 1_000_000);
  const steps = Math.max(1, opts.steps || 20);
  const count = Math.max(1, opts.batchCount || 1);
  const base = getDefaultImageBaseline(opts.model);

  // Calibrate against recent gallery images from the same model when timings are available
  const samples: number[] = [];
  for (const a of opts.historyAssets) {
    if (isVideoAsset(a)) continue;
    const meta = a.metadata || {};
    if (meta.model !== opts.model) continue;
    const timings = meta.timings_ms as Record<string, number> | undefined;
    if (!timings || typeof timings.total !== "number" || timings.total <= 200) continue;
    const aMp = Math.max(0.25, ((a.width || 1024) * (a.height || 1024)) / 1_000_000);
    const aSteps = typeof meta.steps === "number" && meta.steps > 0 ? meta.steps : steps;
    const totalSec = timings.total / 1000;
    const workSec = Math.max(0.2, totalSec - base.overheadSec);
    samples.push(workSec / (aSteps * aMp));
    if (samples.length >= 6) break;
  }

  const secPerStepMpix =
    samples.length > 0
      ? samples.reduce((acc, v) => acc + v, 0) / samples.length
      : base.secPerStepMpix;

  const singleSec = base.overheadSec + secPerStepMpix * steps * mp;
  const totalSec = singleSec * count;

  return {
    seconds: totalSec,
    label: `Est. ${formatRoughDuration(totalSec)}${count > 1 ? ` (${count} images)` : ""}`,
    severity: totalSec >= 180 ? "warn" : "normal",
    calibrated: samples.length > 0,
  };
}

function videoComputeUnits(
  width: number,
  height: number,
  numFrames: number,
  steps: number,
  twoStage: boolean,
): number {
  const fLat = Math.max(1, Math.floor((Math.max(9, numFrames) - 1) / 8) + 1);
  const fullSv = fLat * Math.max(1, Math.round(width / 32)) * Math.max(1, Math.round(height / 32));
  const stepCost = (sv: number) => sv * 0.65 + (sv * sv) / 2600;

  if (twoStage && width >= 512 && height >= 320) {
    // Stage 1: half-res (1/4 tokens) for `steps`; Stage 2: full-res for 3 refine steps
    const halfSv = Math.max(1, fullSv / 4);
    return steps * stepCost(halfSv) + 3 * stepCost(fullSv);
  }
  return steps * stepCost(fullSv);
}

export function estimateVideoRuntime(opts: {
  model: string;
  width: number;
  height: number;
  numFrames: number;
  steps?: number;
  enableAudio: boolean;
  twoStage: boolean;
  historyAssets: GalleryAsset[];
}): RuntimeEstimate {
  const isDev = (opts.model || "").toLowerCase().includes("dev");
  const steps = opts.steps && opts.steps > 0 ? opts.steps : isDev ? 30 : 8;
  const cfgMul = isDev ? 2.0 : 1.0;

  const targetUnits =
    videoComputeUnits(opts.width, opts.height, opts.numFrames, steps, opts.twoStage) * cfgMul;

  // Baseline calibrated to 4x R9700 BF16 LTX-2.5 (~103s DiT at 768x512x49 8-step -> ~0.00284s/unit)
  let secPerUnit = 0.00284;
  let vaePerFrameMp = 0.85;
  const samples: number[] = [];

  for (const a of opts.historyAssets) {
    if (!isVideoAsset(a)) continue;
    const meta = a.metadata || {};
    if (opts.model && meta.model && meta.model !== opts.model) continue;
    const timings = meta.timings_ms as Record<string, number> | undefined;
    if (!timings || typeof timings.dit_denoise !== "number" || timings.dit_denoise <= 500) {
      continue;
    }
    const aW = a.width || 768;
    const aH = a.height || 512;
    const aF = typeof meta.num_frames === "number" ? meta.num_frames : 49;
    const aSteps = typeof meta.steps === "number" && meta.steps > 0 ? meta.steps : isDev ? 30 : 8;
    const aTwoStage = Boolean(meta.two_stage);
    const aUnits = videoComputeUnits(aW, aH, aF, aSteps, aTwoStage) * cfgMul;
    if (aUnits > 0) {
      samples.push(timings.dit_denoise / 1000 / aUnits);
    }
    if (typeof timings.video_decode === "number" && timings.video_decode > 100) {
      const aMp = Math.max(0.1, (aW * aH) / 1_000_000);
      vaePerFrameMp = timings.video_decode / 1000 / (aF * aMp);
    }
    if (samples.length >= 5) break;
  }

  if (samples.length > 0) {
    secPerUnit = samples.reduce((acc, v) => acc + v, 0) / samples.length;
  }

  const teSec = isDev ? 3.0 : 1.5;
  const ditSec = targetUnits * secPerUnit;
  const mp = Math.max(0.1, (opts.width * opts.height) / 1_000_000);
  const vaeSec = vaePerFrameMp * opts.numFrames * mp;
  const audioSec = opts.enableAudio ? Math.max(2.0, (opts.numFrames / 24) * 2.2) : 0;
  const totalSec = teSec + ditSec + vaeSec + audioSec;

  return {
    seconds: totalSec,
    label: `Est. ${formatRoughDuration(totalSec)}`,
    severity: totalSec >= 210 ? "warn" : "normal",
    calibrated: samples.length > 0,
  };
}
