import type { ImageModelCapabilities } from "../types/metrics";

export interface CapableImageModel {
  name: string;
  displayName?: string;
  capabilities?: ImageModelCapabilities;
}

function isKnownT2IOnlyByName(name: string): boolean {
  const n = name.trim().toLowerCase();
  // HunyuanImage-3.0 Base (without "instruct") and HunyuanImage-2.1 are T2I-only.
  if (/hunyuan[-_ ]?image[-_ ]?3(\.0)?\b/.test(n) && !n.includes("instruct")) {
    return true;
  }
  if (/hunyuan[-_ ]?image[-_ ]?2(\.1)?\b/.test(n)) {
    return true;
  }
  return false;
}

function isKnownInpaintOnlyByName(name: string): boolean {
  const n = name.trim().toLowerCase();
  if (/flux[._-]?1\b/.test(n) && !n.includes("kontext")) {
    return true;
  }
  if (/\bkrea\b/.test(n) && !n.includes("edit")) {
    return true;
  }
  return false;
}

export function modelSupportsTextToImage(
  model: CapableImageModel | null | undefined,
): boolean {
  if (!model) return true;
  if (typeof model.capabilities?.text_to_image === "boolean") {
    return model.capabilities.text_to_image;
  }
  return true;
}

export function modelSupportsImageEdit(
  model: CapableImageModel | null | undefined,
): boolean {
  if (!model) return true;
  if (typeof model.capabilities?.image_edit === "boolean") {
    return model.capabilities.image_edit;
  }
  if (isKnownT2IOnlyByName(model.name) || isKnownInpaintOnlyByName(model.name)) {
    return false;
  }
  return true;
}

export function modelSupportsInpaint(
  model: CapableImageModel | null | undefined,
): boolean {
  if (!model) return true;
  if (typeof model.capabilities?.inpaint === "boolean") {
    return model.capabilities.inpaint;
  }
  if (isKnownT2IOnlyByName(model.name)) {
    return false;
  }
  return true;
}

export type CapabilityCode = "T2I" | "I2I" | "INP";

export interface CapabilityPillInfo {
  code: CapabilityCode;
  label: string;
  description: string;
  supported: boolean;
}

export function getRequiredCapability(options: {
  hasRefs: boolean;
  hasMask: boolean;
}): CapabilityCode {
  if (options.hasMask) return "INP";
  if (options.hasRefs) return "I2I";
  return "T2I";
}

export function getModelCapabilityPills(
  model: CapableImageModel,
): CapabilityPillInfo[] {
  return [
    {
      code: "T2I",
      label: "Text-to-Image",
      description: "Generate new images from a text prompt",
      supported: modelSupportsTextToImage(model),
    },
    {
      code: "I2I",
      label: "Image-to-Image",
      description: "Edit or compose using reference images",
      supported: modelSupportsImageEdit(model),
    },
    {
      code: "INP",
      label: "Inpaint",
      description: "Replace or erase painted mask regions",
      supported: modelSupportsInpaint(model),
    },
  ];
}

export function getModelCapabilityLabel(
  model: CapableImageModel,
): string | null {
  const canEdit = modelSupportsImageEdit(model);
  const canInpaint = modelSupportsInpaint(model);
  if (!canEdit && !canInpaint) return "Text-to-Image only";
  if (!canEdit && canInpaint) return "Text-to-Image / Inpaint";
  return null;
}

export function getModelCapabilityValidationError(
  model: CapableImageModel | null | undefined,
  options: { hasRefs: boolean; hasMask: boolean },
): string | null {
  if (!model || !options.hasRefs) return null;
  const label = model.displayName || model.name;

  if (options.hasMask) {
    if (!modelSupportsInpaint(model)) {
      return `"${label}" is text-to-image only and does not support reference images or inpainting. Switch to an edit-capable model or remove the reference image.`;
    }
    return null;
  }

  if (!modelSupportsImageEdit(model)) {
    if (modelSupportsInpaint(model)) {
      return `"${label}" does not support unmasked reference-image editing. Paint a mask to inpaint, switch to an edit-capable model, or remove the reference image.`;
    }
    return `"${label}" is text-to-image only and does not support reference images. Switch to an edit-capable model or remove the reference image.`;
  }

  return null;
}

export function pickEditCapableModel<T extends CapableImageModel>(
  models: T[],
  options?: { needsInpaint?: boolean },
): T | null {
  const eligible = models.filter((m) =>
    options?.needsInpaint ? modelSupportsInpaint(m) : modelSupportsImageEdit(m),
  );
  if (eligible.length === 0) return null;

  const klein4b = eligible.find((m) => /flux\.?2.*klein.*4b/i.test(m.name));
  if (klein4b) return klein4b;
  const anyKlein = eligible.find((m) => /flux\.?2.*klein|klein/i.test(m.name));
  if (anyKlein) return anyKlein;
  const flux2OrEdit = eligible.find((m) =>
    /flux\.?2|qwen.*image|instruct/i.test(m.name),
  );
  if (flux2OrEdit) return flux2OrEdit;
  return eligible[0];
}
