export interface ParsedLoraSpecEntry {
  id: string;
  scale: number;
}

export function isNoneLoraSpec(spec: string | null | undefined): boolean {
  if (!spec) return true;
  const trimmed = spec.trim().toLowerCase();
  return (
    trimmed.length === 0 ||
    trimmed === "none" ||
    trimmed === "off" ||
    trimmed === "baseline"
  );
}

export function parseLoraSpec(spec: string | null | undefined): ParsedLoraSpecEntry[] {
  if (isNoneLoraSpec(spec)) return [];
  return (spec || "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => {
      const colonIdx = part.lastIndexOf(":");
      if (colonIdx > 0) {
        const maybeScale = Number(part.slice(colonIdx + 1));
        if (Number.isFinite(maybeScale)) {
          return {
            id: part.slice(0, colonIdx).trim(),
            scale: maybeScale,
          };
        }
      }
      return { id: part, scale: 1.0 };
    })
    .filter((entry) => entry.id.length > 0);
}

export function findOverlappingLoraIds(
  mergedSpec: string | null | undefined,
  activeSpec: string | null | undefined,
): string[] {
  const mergedIds = new Set(parseLoraSpec(mergedSpec).map((e) => e.id));
  if (mergedIds.size === 0) return [];
  return parseLoraSpec(activeSpec)
    .map((e) => e.id)
    .filter((id) => mergedIds.has(id));
}

export function getLoraModeChipProps(mode: string | null | undefined): {
  label: string;
  color: "default" | "info" | "success";
  description: string;
} {
  switch ((mode || "none").toLowerCase()) {
    case "merged_on_load":
      return {
        label: "Merged on Load",
        color: "success",
        description: "Baked into VRAM weights on load (0.00% runtime overhead)",
      };
    case "gpu_overlay":
      return {
        label: "GPU Overlay",
        color: "info",
        description: "Hot-swappable live GPU overlay (small runtime overhead)",
      };
    default:
      return {
        label: "None (Base)",
        color: "default",
        description: "Running unmodified base weights",
      };
  }
}

export function formatApiError(data: unknown, fallback: string): string {
  if (data && typeof data === "object") {
    const obj = data as Record<string, unknown>;
    if (typeof obj.error === "string" && obj.error.trim()) return obj.error;
    if (
      obj.error &&
      typeof obj.error === "object" &&
      typeof (obj.error as Record<string, unknown>).message === "string"
    ) {
      return String((obj.error as Record<string, unknown>).message);
    }
    if (typeof obj.message === "string" && obj.message.trim()) {
      return obj.message;
    }
  }
  return fallback;
}
