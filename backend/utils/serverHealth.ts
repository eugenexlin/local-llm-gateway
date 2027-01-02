import config, { ServerConfig, ModelConfig } from '../config';
import { getRemoteServerStatus } from '../utils/systemMetrics';

export interface ImageModelCapabilities {
  text_to_image?: boolean;
  image_edit?: boolean;
  inpaint?: boolean;
  text_to_video?: boolean;
  image_to_video?: boolean;
  keyframe_transition?: boolean;
  audio_generation?: boolean;
}

export interface ModelInfo {
  id: string;
  configuredName: string;
  contextLength: number | null;
  type?: 'chat' | 'image' | 'video' | string;
  supportsVision?: boolean;
  capabilities?: ImageModelCapabilities;
  loras?: string[];
  provider?: string;
  ownedBy?: string;
  created?: number;
}

export interface ModelHealth {
  name: string;
  url: string;
  healthy: boolean;
  error?: string;
}

export interface ServerHealth {
  name: string;
  healthy: boolean;
  offline?: boolean;
  models: ModelHealth[];
  lastChecked: string;
}

const serverHealthMap = new Map<string, ServerHealth>();
const modelInfoMap = new Map<string, ModelInfo>();

const extractContextLength = (model: any): number | null => {
  if (typeof model.context_length === "number") return model.context_length;
  if (typeof model.max_context_length === "number") return model.max_context_length;
  if (typeof model.max_position_embeddings === "number") return model.max_position_embeddings;
  if (typeof model.context_window === "number") return model.context_window;
  if (typeof model.max_model_len === "number") return model.max_model_len;
  if (model.top_provider && typeof model.top_provider.context_length === "number") return model.top_provider.context_length;
  if (model.meta && typeof model.meta.n_ctx === "number") return model.meta.n_ctx;
  if (model.metadata && typeof model.metadata.context_length === "number") return model.metadata.context_length;
  if (model.metadata && typeof model.metadata.max_context_length === "number") return model.metadata.max_context_length;
  return null;
};

const matchUpstreamModel = (upstreamModels: any[], configuredName: string): any | null => {
  if (upstreamModels.length === 1) {
    return upstreamModels[0];
  }
  for (const m of upstreamModels) {
    const candidates = [m.id, m.name, ...(m.aliases || [])].filter(Boolean);
    if (candidates.some(c => c === configuredName)) return m;
    if (candidates.some(c => c.toLowerCase() === configuredName.toLowerCase())) return m;
    if (candidates.some(c => c.toLowerCase().includes(configuredName.toLowerCase()))) return m;
    if (candidates.some(c => configuredName.toLowerCase().includes(c.toLowerCase()))) return m;
  }
  return null;
};

const fetchModelInfo = async (server: ServerConfig): Promise<void> => {
  try {
    const urlByBase = new Map<string, ModelConfig[]>();
    for (const model of server.models) {
      const url = new URL(model.url);
      const base = `${url.origin}${url.pathname.replace(/\/$/, '')}`;
      const existing = urlByBase.get(base);
      if (existing) {
        existing.push(model);
      } else {
        urlByBase.set(base, [model]);
      }
    }

    const fetchModels = async (base: string): Promise<any[]> => {
      const modelsUrl = `${base}/models`;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10000);
      try {
        const response = await fetch(modelsUrl, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (!response.ok) return [];
        const data: any = await response.json();
        return data.data || [];
      } catch {
        return [];
      }
    };

    const upstreamByUrl = new Map<string, any[]>();
    await Promise.all(
      Array.from(urlByBase.keys()).map(async (base) => {
        const upstreamModels = await fetchModels(base);
        upstreamByUrl.set(base, upstreamModels);
      })
    );

    for (const configuredModel of server.models) {
      const url = new URL(configuredModel.url);
      const base = `${url.origin}${url.pathname.replace(/\/$/, '')}`;
      const upstreamModels = upstreamByUrl.get(base) || [];
      const match = matchUpstreamModel(upstreamModels, configuredModel.name);
      if (!match) continue;

      modelInfoMap.set(
        configuredModel.name,
        extractModelMetadata(match, configuredModel.name),
      );
    }
  } catch {
    // Silently fail — model info is optional
  }
};

export async function checkServerHealth(server: ServerConfig): Promise<ServerHealth> {
  if (server.models.length > 0) {
    await fetchModelInfo(server);
  }

  const models: ModelHealth[] = await Promise.all(
    server.models.map(async (model) => {
      const health: ModelHealth = {
        name: model.name,
        url: model.url,
        healthy: false,
      };

      try {
        const url = new URL(model.url);
        const modelUrl = `${url.origin}${url.pathname.replace(/\/$/, '')}/models`;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);

        const response = await fetch(modelUrl, { signal: controller.signal });
        clearTimeout(timeoutId);

        if (response.ok) {
          health.healthy = true;
        } else {
          health.error = `HTTP ${response.status}`;
        }
      } catch (err: any) {
        health.error = err.message;
      }

      return health;
    })
  );

  const remoteStatus = getRemoteServerStatus();
  const offline = remoteStatus[server.name]?.offline || false;

  const health: ServerHealth = {
    name: server.name,
    healthy: models.every(m => m.healthy),
    offline,
    models,
    lastChecked: new Date().toISOString(),
  };

  serverHealthMap.set(server.name, health);
  return health;
}

export function getServerHealth(): ServerHealth[] {
  return Array.from(serverHealthMap.values());
}

export function getModelInfo(): Record<string, ModelInfo> {
  const result: Record<string, ModelInfo> = {};
  for (const [key, value] of modelInfoMap.entries()) {
    result[key] = value;
  }
  return result;
}

function extractSupportsVision(match: any): boolean | undefined {
  if (!match || typeof match !== "object") return undefined;

  if (typeof match.supports_vision === "boolean") return match.supports_vision;
  if (typeof match.supportsVision === "boolean") return match.supportsVision;
  if (typeof match.vision === "boolean") return match.vision;
  if (typeof match.multimodal === "boolean") return match.multimodal;
  if (typeof match.has_mmproj === "boolean") return match.has_mmproj;
  if (typeof match.mmproj === "string" && match.mmproj.trim().length > 0) {
    return true;
  }

  if (match.capabilities && typeof match.capabilities === "object") {
    if (typeof match.capabilities.vision === "boolean") {
      return match.capabilities.vision;
    }
    if (typeof match.capabilities.image_input === "boolean") {
      return match.capabilities.image_input;
    }
  }

  const modalityArrays = [
    match.input_modalities,
    match.modalities,
    match.architecture?.input_modalities,
  ];
  for (const arr of modalityArrays) {
    if (Array.isArray(arr)) {
      const lower = arr
        .filter((x: unknown): x is string => typeof x === "string")
        .map((x: string) => x.toLowerCase());
      if (lower.some((m: string) => m === "image" || m === "vision")) {
        return true;
      }
      if (lower.length > 0) {
        return false;
      }
    }
  }

  if (typeof match.architecture?.modality === "string") {
    const mod = match.architecture.modality.toLowerCase();
    if (mod.includes("image") || mod.includes("vision")) return true;
  }

  return undefined;
}

function extractImageCapabilities(match: any): ImageModelCapabilities | undefined {
  const caps = match?.capabilities;
  if (!caps || typeof caps !== "object") return undefined;
  const out: ImageModelCapabilities = {};
  if (typeof caps.text_to_image === "boolean") out.text_to_image = caps.text_to_image;
  if (typeof caps.image_edit === "boolean") out.image_edit = caps.image_edit;
  if (typeof caps.inpaint === "boolean") out.inpaint = caps.inpaint;
  if (typeof caps.text_to_video === "boolean") out.text_to_video = caps.text_to_video;
  if (typeof caps.image_to_video === "boolean") out.image_to_video = caps.image_to_video;
  if (typeof caps.keyframe_transition === "boolean") out.keyframe_transition = caps.keyframe_transition;
  if (typeof caps.audio_generation === "boolean") out.audio_generation = caps.audio_generation;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function extractModelMetadata(match: any, configuredName: string): ModelInfo {
  const upstreamId = match.id || match.name;
  const contextLength = extractContextLength(match);
  const modelType =
    typeof match.type === "string" && match.type.trim().length > 0
      ? match.type.trim()
      : undefined;
  const supportsVision = extractSupportsVision(match);
  const capabilities = extractImageCapabilities(match);
  const loras = Array.isArray(match.loras)
    ? match.loras.filter((item: unknown): item is string => typeof item === "string")
    : undefined;
  return {
    id: upstreamId,
    configuredName,
    contextLength,
    ...(modelType ? { type: modelType } : {}),
    ...(supportsVision !== undefined ? { supportsVision } : {}),
    ...(capabilities ? { capabilities } : {}),
    ...(loras ? { loras } : {}),
    provider: match.provider || undefined,
    ownedBy: match.owned_by || undefined,
    created: match.created || undefined,
  };
}

export function startServerHealthChecks(): void {
  config.servers.forEach(s => checkServerHealth(s));
  setInterval(() => {
    config.servers.forEach(s => checkServerHealth(s));
  }, 60000);
}