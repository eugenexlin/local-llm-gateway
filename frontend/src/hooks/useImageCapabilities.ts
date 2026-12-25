import { useCallback, useEffect, useState } from "react";
import type { VisionCapabilities } from "./useImageApi";

const DEFAULT_CAPABILITIES: VisionCapabilities = {
  hasImageModel: true,
  inpaintCropStitch: { available: true },
  magicEraser: { available: true, shadowAware: true },
  segment: {
    available: false,
    reason: "Smart Select unavailable — no connected server provides a segmentation model (SAM 2.1).",
  },
  cutout: {
    available: false,
    reason: "Subject Cutout unavailable — no connected server provides a cutout model (BiRefNet).",
  },
};

export function useImageCapabilities(
  fetchCapabilities: () => Promise<VisionCapabilities>,
  active: boolean,
) {
  const [capabilities, setCapabilities] = useState<VisionCapabilities>(DEFAULT_CAPABILITIES);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const caps = await fetchCapabilities();
      setCapabilities(caps);
    } catch {
      // Keep last known / default capabilities on transient fetch failure
    } finally {
      setLoading(false);
    }
  }, [fetchCapabilities]);

  useEffect(() => {
    if (active) {
      void refresh();
    }
  }, [active, refresh]);

  return { capabilities, loading, refresh };
}
