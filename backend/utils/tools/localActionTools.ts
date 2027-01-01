import fs from "fs";
import http from "http";
import https from "https";
import { getServers, selectModel } from "../../config";
import database from "../../database";
import { getModelInfo } from "../serverHealth";
import { checkSandboxHealth } from "../sandboxClient";
import { getMediaAssetForUser, saveMediaAsset } from "../mediaStore";
import {
  markRequestFinished,
  mintGatewayRequestId,
  registerRequest,
} from "../requestRegistry";
import { ToolDefinition } from "./registry";

interface ResolvedImageTarget {
  serverName: string;
  modelName: string;
  baseUrl: string;
}

function resolveImageTarget(requestedModel?: string): ResolvedImageTarget | null {
  const info = getModelInfo();

  if (requestedModel && requestedModel.trim()) {
    const match = selectModel(requestedModel.trim());
    if (match) {
      return {
        serverName: match.server.name,
        modelName: match.model.name,
        baseUrl: match.model.url,
      };
    }
  }

  for (const server of getServers()) {
    for (const model of server.models) {
      if (info[model.name]?.type === "image") {
        return {
          serverName: server.name,
          modelName: model.name,
          baseUrl: model.url,
        };
      }
    }
  }

  return null;
}

function postJsonToImageServer(
  baseUrl: string,
  endpointPath: string,
  body: Record<string, unknown>,
  gatewayRequestId: string,
  signal?: AbortSignal,
): Promise<{ statusCode: number; json: any }> {
  return new Promise((resolve, reject) => {
    const cleanBase = baseUrl.replace(/\/+$/, "");
    const parsedUrl = new URL(`${cleanBase}${endpointPath}`);
    const protocol = parsedUrl.protocol === "https:" ? https : http;
    const payload = JSON.stringify(body);

    const req = protocol.request(
      {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (parsedUrl.protocol === "https:" ? 443 : 80),
        path: parsedUrl.pathname + parsedUrl.search,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(payload, "utf8")),
          "X-Request-ID": gatewayRequestId,
          "User-Agent": "LLM-Gateway/1.0",
        },
        timeout: 0,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          let json: any = {};
          try {
            json = raw ? JSON.parse(raw) : {};
          } catch {
            json = { error: raw.slice(0, 300) };
          }
          resolve({ statusCode: res.statusCode || 500, json });
        });
        res.on("error", reject);
      },
    );

    const onAbort = () => {
      req.destroy(new Error("Image generation cancelled"));
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }

    req.on("error", (err) => {
      signal?.removeEventListener("abort", onAbort);
      reject(err);
    });
    req.on("close", () => {
      signal?.removeEventListener("abort", onAbort);
    });

    req.write(payload);
    req.end();
  });
}

export const listCapabilitiesTool: ToolDefinition = {
  name: "list_capabilities",
  description:
    "List available chat models (with context lengths and vision support) and image generation/editing models (with available LoRAs) configured on this local gateway.",
  parameters: {
    type: "object",
    properties: {},
  },
  async execute() {
    const info = getModelInfo();
    const chatModels: Array<Record<string, unknown>> = [];
    const imageModels: Array<Record<string, unknown>> = [];

    for (const server of getServers()) {
      for (const m of server.models) {
        const meta = info[m.name];
        const modelType = meta?.type || "chat";
        if (modelType === "image") {
          imageModels.push({
            name: m.name,
            displayName: m.displayName || m.name,
            server: server.name,
            loras: meta?.loras || [],
          });
        } else {
          chatModels.push({
            name: m.name,
            displayName: m.displayName || m.name,
            server: server.name,
            contextLength: meta?.contextLength ?? null,
            supportsVision:
              m.supportsVision !== undefined
                ? m.supportsVision
                : (meta?.supportsVision ?? null),
          });
        }
      }
    }

    const sandbox = await checkSandboxHealth(1000);
    const sandboxNote = sandbox.healthy
      ? "sandbox ready"
      : sandbox.configured
        ? `sandbox ${sandbox.status}`
        : "sandbox off";

    return {
      ok: true,
      summary: `${chatModels.length} chat model${chatModels.length === 1 ? "" : "s"}, ${imageModels.length} image model${imageModels.length === 1 ? "" : "s"}, ${sandboxNote}`,
      data: { chatModels, imageModels, sandbox },
    };
  },
};

export const generateImageTool: ToolDefinition = {
  name: "generate_image",
  description:
    "Generate a new image using a local image model (e.g. FLUX.2) configured on this gateway. Call list_capabilities first if you want to check available image models or LoRAs.",
  parameters: {
    type: "object",
    properties: {
      prompt: {
        type: "string",
        description: "Detailed visual prompt describing the image to generate.",
      },
      model: {
        type: "string",
        description: "Optional image model ID (defaults to first configured image model).",
      },
      width: {
        type: "integer",
        description: "Optional image width in pixels (e.g. 1024).",
      },
      height: {
        type: "integer",
        description: "Optional image height in pixels (e.g. 1024).",
      },
      steps: {
        type: "integer",
        description: "Optional number of diffusion steps.",
      },
      guidance_scale: {
        type: "number",
        description: "Optional guidance scale.",
      },
      seed: {
        type: "integer",
        description: "Optional deterministic seed.",
      },
      lora: {
        type: "string",
        description: "Optional LoRA name from list_capabilities.",
      },
      lora_scale: {
        type: "number",
        description: "Optional LoRA weight scale (e.g. 0.8).",
      },
    },
    required: ["prompt"],
  },
  async execute(ctx, args) {
    const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
    if (!prompt) {
      return { ok: false, summary: "prompt is required.", data: null };
    }

    const target = resolveImageTarget(
      typeof args.model === "string" ? args.model : undefined,
    );
    if (!target) {
      return {
        ok: false,
        summary: "No image generation model is configured on this gateway.",
        data: null,
      };
    }

    const reqId = mintGatewayRequestId();
    const startMs = Date.now();
    registerRequest({
      requestId: reqId,
      userId: ctx.userId,
      apiKeyId: ctx.keyId ?? null,
      apiKeyName: ctx.apiKeyName ?? null,
      source: "web",
      kind: "image",
      model: target.modelName,
      serverName: target.serverName,
    });

    try {
      const payload: Record<string, unknown> = {
        model: target.modelName,
        prompt,
      };
      if (typeof args.width === "number" && args.width > 0) payload.width = Math.round(args.width);
      if (typeof args.height === "number" && args.height > 0) payload.height = Math.round(args.height);
      if (typeof args.steps === "number" && args.steps > 0) payload.steps = Math.round(args.steps);
      if (typeof args.guidance_scale === "number") payload.guidance_scale = args.guidance_scale;
      if (typeof args.seed === "number") payload.seed = Math.round(args.seed);
      if (typeof args.lora === "string" && args.lora.trim()) payload.lora = args.lora.trim();
      if (typeof args.lora_scale === "number") payload.lora_scale = args.lora_scale;

      const { statusCode, json } = await postJsonToImageServer(
        target.baseUrl,
        "/images/generations",
        payload,
        reqId,
        ctx.signal,
      );
      if (statusCode < 200 || statusCode >= 300) {
        const msg =
          json?.error?.message ||
          json?.error ||
          `Image generation failed (HTTP ${statusCode})`;
        return { ok: false, summary: String(msg), data: null };
      }

      const b64 = json?.data?.[0]?.b64_json;
      if (typeof b64 !== "string" || !b64) {
        return {
          ok: false,
          summary: "Upstream image server returned no image data.",
          data: null,
        };
      }

      const pngBuf = Buffer.from(b64, "base64");
      const meta: Record<string, unknown> = {
        prompt,
        model: target.modelName,
        ...(payload.steps !== undefined ? { steps: payload.steps } : {}),
        ...(payload.seed !== undefined ? { seed: payload.seed } : {}),
        ...(payload.lora !== undefined ? { lora: payload.lora } : {}),
        ...(json.timings_ms ? { timings_ms: json.timings_ms } : {}),
      };

      const saved = saveMediaAsset({
        userId: ctx.userId,
        conversationId: ctx.conversationId,
        kind: "generated",
        mimeType: "image/png",
        data: pngBuf,
        width: typeof json.width === "number" ? json.width : (payload.width as number | undefined) ?? null,
        height: typeof json.height === "number" ? json.height : (payload.height as number | undefined) ?? null,
        metadata: meta,
      });

      if (ctx.keyId) {
        try {
          database.logUsage({
            api_key_id: ctx.keyId,
            prompt_tokens: 0,
            completion_tokens: 0,
            total_tokens: 0,
            duration_ms: Date.now() - startMs,
            timestamp: new Date().toISOString(),
            model: target.modelName,
          });
        } catch {
          // non-fatal
        }
      }

      ctx.onImageCreated?.({
        assetId: saved.id,
        url: saved.url,
        thumbUrl: saved.thumbUrl,
        mimeType: saved.mimeType,
        width: saved.width,
        height: saved.height,
        kind: "generated",
        metadata: meta,
      });

      return {
        ok: true,
        summary: `Generated image with ${target.modelName} (${saved.width || "?"}x${saved.height || "?"})`,
        data: {
          assetId: saved.id,
          url: saved.url,
          model: target.modelName,
          width: saved.width,
          height: saved.height,
          timings_ms: json.timings_ms ?? null,
        },
      };
    } finally {
      markRequestFinished(reqId);
    }
  },
};

export const editImageTool: ToolDefinition = {
  name: "edit_image",
  description:
    "Edit or refine an existing image asset in this conversation (by assetId) using a local image editing model (e.g. FLUX.2 or Qwen-Image-Edit).",
  parameters: {
    type: "object",
    properties: {
      imageAssetId: {
        type: "string",
        description: "The assetId of the source image to edit (must belong to the current user).",
      },
      prompt: {
        type: "string",
        description: "Edit instructions describing the desired changes.",
      },
      maskAssetId: {
        type: "string",
        description: "Optional assetId of an inpainting mask PNG.",
      },
      model: {
        type: "string",
        description: "Optional image model ID.",
      },
      steps: {
        type: "integer",
        description: "Optional number of diffusion steps.",
      },
      guidance_scale: {
        type: "number",
        description: "Optional guidance scale.",
      },
      seed: {
        type: "integer",
        description: "Optional seed.",
      },
    },
    required: ["imageAssetId", "prompt"],
  },
  async execute(ctx, args) {
    const imageAssetId =
      typeof args.imageAssetId === "string" ? args.imageAssetId.trim() : "";
    const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
    if (!imageAssetId || !prompt) {
      return {
        ok: false,
        summary: "Both imageAssetId and prompt are required.",
        data: null,
      };
    }

    const source = getMediaAssetForUser(imageAssetId, ctx.userId);
    if (!source || !fs.existsSync(source.diskPath)) {
      return {
        ok: false,
        summary: `Image asset "${imageAssetId}" not found.`,
        data: null,
      };
    }

    let maskDataUrl: string | undefined;
    if (typeof args.maskAssetId === "string" && args.maskAssetId.trim()) {
      const maskFound = getMediaAssetForUser(args.maskAssetId.trim(), ctx.userId);
      if (!maskFound || !fs.existsSync(maskFound.diskPath)) {
        return {
          ok: false,
          summary: `Mask asset "${args.maskAssetId}" not found.`,
          data: null,
        };
      }
      maskDataUrl = `data:${maskFound.asset.mimeType};base64,${fs.readFileSync(maskFound.diskPath).toString("base64")}`;
    }

    const target = resolveImageTarget(
      typeof args.model === "string" ? args.model : undefined,
    );
    if (!target) {
      return {
        ok: false,
        summary: "No image model is configured on this gateway.",
        data: null,
      };
    }

    const sourceDataUrl = `data:${source.asset.mimeType};base64,${fs.readFileSync(source.diskPath).toString("base64")}`;
    const reqId = mintGatewayRequestId();
    const startMs = Date.now();
    registerRequest({
      requestId: reqId,
      userId: ctx.userId,
      apiKeyId: ctx.keyId ?? null,
      apiKeyName: ctx.apiKeyName ?? null,
      source: "web",
      kind: "image",
      model: target.modelName,
      serverName: target.serverName,
    });

    try {
      const payload: Record<string, unknown> = {
        model: target.modelName,
        prompt,
        images: [sourceDataUrl],
        ...(maskDataUrl ? { mask: maskDataUrl } : {}),
      };
      if (typeof args.steps === "number" && args.steps > 0) payload.steps = Math.round(args.steps);
      if (typeof args.guidance_scale === "number") payload.guidance_scale = args.guidance_scale;
      if (typeof args.seed === "number") payload.seed = Math.round(args.seed);

      const { statusCode, json } = await postJsonToImageServer(
        target.baseUrl,
        "/images/edits",
        payload,
        reqId,
        ctx.signal,
      );
      if (statusCode < 200 || statusCode >= 300) {
        const msg =
          json?.error?.message ||
          json?.error ||
          `Image edit failed (HTTP ${statusCode})`;
        return { ok: false, summary: String(msg), data: null };
      }

      const b64 = json?.data?.[0]?.b64_json;
      if (typeof b64 !== "string" || !b64) {
        return {
          ok: false,
          summary: "Upstream image server returned no edited image data.",
          data: null,
        };
      }

      const pngBuf = Buffer.from(b64, "base64");
      const meta: Record<string, unknown> = {
        prompt,
        model: target.modelName,
        sourceAssetId: imageAssetId,
        ...(json.timings_ms ? { timings_ms: json.timings_ms } : {}),
      };

      const saved = saveMediaAsset({
        userId: ctx.userId,
        conversationId: ctx.conversationId,
        kind: "edited",
        mimeType: "image/png",
        data: pngBuf,
        width: typeof json.width === "number" ? json.width : source.asset.width,
        height: typeof json.height === "number" ? json.height : source.asset.height,
        metadata: meta,
      });

      if (ctx.keyId) {
        try {
          database.logUsage({
            api_key_id: ctx.keyId,
            prompt_tokens: 0,
            completion_tokens: 0,
            total_tokens: 0,
            duration_ms: Date.now() - startMs,
            timestamp: new Date().toISOString(),
            model: target.modelName,
          });
        } catch {
          // non-fatal
        }
      }

      ctx.onImageCreated?.({
        assetId: saved.id,
        url: saved.url,
        thumbUrl: saved.thumbUrl,
        mimeType: saved.mimeType,
        width: saved.width,
        height: saved.height,
        kind: "edited",
        metadata: meta,
      });

      return {
        ok: true,
        summary: `Edited image with ${target.modelName} (${saved.width || "?"}x${saved.height || "?"})`,
        data: {
          assetId: saved.id,
          url: saved.url,
          model: target.modelName,
          width: saved.width,
          height: saved.height,
          timings_ms: json.timings_ms ?? null,
        },
      };
    } finally {
      markRequestFinished(reqId);
    }
  },
};
