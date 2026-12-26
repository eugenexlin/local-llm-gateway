import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { resolveSteps, type QualityTier } from "../utils/imageModelPresets";
import type { GalleryAsset } from "./useImageApi";
import type { EditSizeMode, RefImageItem } from "../components/images/studioTools";

const DRAFT_KEY = "imageStudio.draft";

function loadDraft<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`${DRAFT_KEY}.${key}`);
    return raw != null ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function saveDraft(key: string, value: unknown): void {
  try {
    localStorage.setItem(`${DRAFT_KEY}.${key}`, JSON.stringify(value));
  } catch {
    // ignore storage quota errors
  }
}

export function useStudioDraft(imageModels: Array<{ name: string; loras?: string[] }>) {
  const [model, setModel] = useState<string>(() => loadDraft("model", imageModels[0]?.name ?? ""));
  const [lora, setLora] = useState<string>(() => loadDraft("lora", ""));
  const [loraScale, setLoraScale] = useState<number>(() => loadDraft("loraScale", 1.0));
  const [prompt, setPrompt] = useState("");
  const [negativePrompt, setNegativePrompt] = useState("");
  const [steps, setSteps] = useState<number>(() => loadDraft("steps", 28));
  const [guidance, setGuidance] = useState<number>(() => loadDraft("guidance", 3.5));
  const [seed, setSeed] = useState<number>(() => Math.floor(Math.random() * 1e9));
  // Always start on Random after page reload (never stuck on a stale fixed seed)
  const [randomize, setRandomize] = useState<boolean>(true);
  // Transient in-memory only (not saved to localStorage)
  const [reusedSeed, setReusedSeed] = useState<number | null>(null);
  const [batchCount, setBatchCount] = useState<number>(() => {
    const saved = loadDraft("batchCount", 1);
    return Math.max(1, Math.min(4, Number(saved) || 1));
  });
  const [width, setWidth] = useState<number>(() => loadDraft("width", 1024));
  const [height, setHeight] = useState<number>(() => loadDraft("height", 1024));
  const [advanced, setAdvanced] = useState<boolean>(
    () => localStorage.getItem(`${DRAFT_KEY}.advanced`) === "1",
  );
  const [quality, setQuality] = useState<QualityTier>(() =>
    loadDraft<QualityTier>("quality", "standard"),
  );
  const [refImages, setRefImages] = useState<RefImageItem[]>([]);
  const [editSizeMode, setEditSizeModeState] = useState<EditSizeMode>("match_ref");
  const manualEditSizeRef = useRef(false);
  const [paintedMaskDataUrl, setPaintedMaskDataUrl] = useState<string | null>(null);
  const [maskDilate, setMaskDilate] = useState(8);
  const [maskFeather, setMaskFeather] = useState(16);

  const setEditSizeMode = useCallback((mode: EditSizeMode) => {
    manualEditSizeRef.current = true;
    setEditSizeModeState(mode);
  }, []);

  // Smart default when reference images change (respecting explicit user toggles):
  // 2+ refs or any transparent cutout -> default to Custom scene size;
  // 1 regular photo -> default to Match Ref #1.
  useEffect(() => {
    if (refImages.length === 0) {
      manualEditSizeRef.current = false;
      return;
    }
    if (!manualEditSizeRef.current) {
      const preferCustom = refImages.length > 1 || refImages.some((r) => r.isCutout);
      setEditSizeModeState(preferCustom ? "custom" : "match_ref");
    }
  }, [refImages]);

  useEffect(() => {
    if (imageModels.length > 0 && (!model || !imageModels.some((m) => m.name === model))) {
      setModel(imageModels[0].name);
    }
  }, [imageModels, model]);

  useEffect(() => { if (model) saveDraft("model", model); }, [model]);
  useEffect(() => { saveDraft("lora", lora); }, [lora]);
  useEffect(() => { saveDraft("steps", steps); }, [steps]);
  useEffect(() => { saveDraft("guidance", guidance); }, [guidance]);
  useEffect(() => { saveDraft("batchCount", batchCount); }, [batchCount]);
  useEffect(() => { saveDraft("width", width); }, [width]);
  useEffect(() => { saveDraft("height", height); }, [height]);
  useEffect(() => { saveDraft("loraScale", loraScale); }, [loraScale]);
  useEffect(() => { localStorage.setItem(`${DRAFT_KEY}.advanced`, advanced ? "1" : "0"); }, [advanced]);
  useEffect(() => { saveDraft("quality", quality); }, [quality]);

  // Keep Basic mode synced to the model's Standard preset when model changes
  const applyQuality = useCallback(
    (tier: QualityTier) => {
      setQuality(tier);
      setSteps(resolveSteps(model, tier));
    },
    [model],
  );

  const matchedQuality: QualityTier | "custom" = useMemo(() => {
    if (steps === resolveSteps(model, "rough")) return "rough";
    if (steps === resolveSteps(model, "standard")) return "standard";
    if (steps === resolveSteps(model, "max")) return "max";
    return "custom";
  }, [model, steps]);

  const handleModelChange = useCallback(
    (nextModel: string) => {
      setModel(nextModel);
      if (!advanced) {
        setQuality("standard");
        setSteps(resolveSteps(nextModel, "standard"));
      } else if (matchedQuality !== "custom") {
        setSteps(resolveSteps(nextModel, matchedQuality));
      }
    },
    [advanced, matchedQuality],
  );

  const applyAssetMetadata = useCallback(
    (asset: GalleryAsset) => {
      const m = asset.metadata || {};
      if (typeof m.prompt === "string") setPrompt(m.prompt);
      if (typeof m.negative_prompt === "string") setNegativePrompt(m.negative_prompt);
      else setNegativePrompt("");
      if (typeof m.model === "string" && imageModels.some((im) => im.name === m.model)) {
        setModel(m.model);
      }
      if (typeof m.steps === "number") setSteps(m.steps);
      if (typeof m.guidance_scale === "number") setGuidance(m.guidance_scale);
      // Keep Seed on Random to avoid annoying re-toggling, while surfacing one-tap Lock Original Seed
      setRandomize(true);
      setReusedSeed(typeof m.seed === "number" ? m.seed : null);
      if (typeof m.lora === "string") setLora(m.lora);
      else setLora("");
      if (typeof m.lora_scale === "number") setLoraScale(m.lora_scale);
      if (asset.width && asset.height) {
        setWidth(asset.width);
        setHeight(asset.height);
      }
      setRefImages([]);
      setPaintedMaskDataUrl(null);
    },
    [imageModels],
  );

  const lockExactSeed = useCallback((seedVal: number) => {
    setAdvanced(true);
    setRandomize(false);
    setSeed(seedVal);
    setReusedSeed(null);
  }, []);

  return {
    model, setModel: handleModelChange,
    lora, setLora,
    loraScale, setLoraScale,
    prompt, setPrompt,
    negativePrompt, setNegativePrompt,
    steps, setSteps,
    guidance, setGuidance,
    seed, setSeed,
    randomize, setRandomize,
    reusedSeed, setReusedSeed,
    batchCount, setBatchCount,
    width, setWidth,
    height, setHeight,
    advanced, setAdvanced,
    quality, matchedQuality, applyQuality,
    refImages, setRefImages,
    editSizeMode, setEditSizeMode,
    paintedMaskDataUrl, setPaintedMaskDataUrl,
    maskDilate, setMaskDilate,
    maskFeather, setMaskFeather,
    applyAssetMetadata,
    lockExactSeed,
  };
}
