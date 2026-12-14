import { useCallback, useEffect, useState } from "react";
import { resolveSteps, type QualityTier } from "../utils/imageModelPresets";
import type { GalleryAsset } from "./useImageApi";
import type { RefImageItem } from "../components/images/studioTools";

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
  const [seed, setSeed] = useState<number>(() =>
    loadDraft("seed", Math.floor(Math.random() * 1e9)),
  );
  const [randomize, setRandomize] = useState<boolean>(() => loadDraft("randomize", true));
  const [width, setWidth] = useState<number>(() => loadDraft("width", 1024));
  const [height, setHeight] = useState<number>(() => loadDraft("height", 1024));
  const [advanced, setAdvanced] = useState<boolean>(
    () => localStorage.getItem(`${DRAFT_KEY}.advanced`) === "1",
  );
  const [quality, setQuality] = useState<QualityTier>(() =>
    loadDraft<QualityTier>("quality", "standard"),
  );
  const [refImages, setRefImages] = useState<RefImageItem[]>([]);
  const [paintedMaskDataUrl, setPaintedMaskDataUrl] = useState<string | null>(null);
  const [maskDilate, setMaskDilate] = useState(0);
  const [maskFeather, setMaskFeather] = useState(0);

  useEffect(() => {
    if (imageModels.length > 0 && (!model || !imageModels.some((m) => m.name === model))) {
      setModel(imageModels[0].name);
    }
  }, [imageModels, model]);

  useEffect(() => { if (model) saveDraft("model", model); }, [model]);
  useEffect(() => { saveDraft("lora", lora); }, [lora]);
  useEffect(() => { saveDraft("steps", steps); }, [steps]);
  useEffect(() => { saveDraft("guidance", guidance); }, [guidance]);
  useEffect(() => { saveDraft("seed", seed); }, [seed]);
  useEffect(() => { saveDraft("randomize", randomize); }, [randomize]);
  useEffect(() => { saveDraft("width", width); }, [width]);
  useEffect(() => { saveDraft("height", height); }, [height]);
  useEffect(() => { saveDraft("loraScale", loraScale); }, [loraScale]);
  useEffect(() => { localStorage.setItem(`${DRAFT_KEY}.advanced`, advanced ? "1" : "0"); }, [advanced]);
  useEffect(() => { saveDraft("quality", quality); }, [quality]);

  useEffect(() => {
    if (model) setSteps((prev) => resolveSteps(model, quality) ?? prev);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, quality]);

  const applyQuality = useCallback(
    (tier: QualityTier) => {
      setQuality(tier);
      setSteps(resolveSteps(model, tier));
    },
    [model],
  );

  const applyAssetMetadata = useCallback(
    (asset: GalleryAsset) => {
      const m = asset.metadata || {};
      if (typeof m.prompt === "string") setPrompt(m.prompt);
      if (typeof m.negative_prompt === "string") setNegativePrompt(m.negative_prompt);
      if (typeof m.model === "string" && imageModels.some((im) => im.name === m.model)) {
        setModel(m.model);
      }
      if (typeof m.steps === "number") setSteps(m.steps);
      if (typeof m.guidance_scale === "number") setGuidance(m.guidance_scale);
      if (typeof m.seed === "number") {
        setSeed(m.seed);
        setRandomize(false);
      }
      if (typeof m.lora === "string") setLora(m.lora);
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

  return {
    model, setModel,
    lora, setLora,
    loraScale, setLoraScale,
    prompt, setPrompt,
    negativePrompt, setNegativePrompt,
    steps, setSteps,
    guidance, setGuidance,
    seed, setSeed,
    randomize, setRandomize,
    width, setWidth,
    height, setHeight,
    advanced, setAdvanced,
    quality, applyQuality,
    refImages, setRefImages,
    paintedMaskDataUrl, setPaintedMaskDataUrl,
    maskDilate, setMaskDilate,
    maskFeather, setMaskFeather,
    applyAssetMetadata,
  };
}
