import http from "http";
import { ModelConfig, ServerConfig } from "../config";

export interface ParsedVirtualModelAlias {
  baseModel: string;
  loraSpec: string | null;
  isAlias: boolean;
}

export interface ResolvedModelRoute {
  match: { server: ServerConfig; model: ModelConfig };
  upstreamModel: string;
  loggedModel: string;
  loraSpec: string | null;
  upstreamBody: any;
  upstreamHeaders: http.IncomingHttpHeaders;
}

const CONTROL_CHARS_REGEX = /[\r\n\0]/;

export function parseVirtualModelAlias(
  rawModel: string,
): ParsedVirtualModelAlias {
  const trimmed = (rawModel || "").trim();
  if (!trimmed) {
    return { baseModel: "", loraSpec: null, isAlias: false };
  }

  const atIdx = trimmed.indexOf("@");
  if (atIdx <= 0 || atIdx >= trimmed.length - 1) {
    return { baseModel: trimmed, loraSpec: null, isAlias: false };
  }

  const baseModel = trimmed.slice(0, atIdx).trim();
  const loraSpec = trimmed.slice(atIdx + 1).trim();

  if (!baseModel || !loraSpec || CONTROL_CHARS_REGEX.test(loraSpec)) {
    return { baseModel: trimmed, loraSpec: null, isAlias: false };
  }

  return {
    baseModel,
    loraSpec,
    isAlias: true,
  };
}

function hasExplicitLoraHeader(headers: http.IncomingHttpHeaders): boolean {
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() === "x-lora") {
      if (typeof val === "string" && val.trim().length > 0) return true;
      if (Array.isArray(val) && val.some((v) => v.trim().length > 0)) return true;
    }
  }
  return false;
}

/**
 * Resolve a requested model name, supporting virtual `model@lora_spec` aliases
 * (e.g. `qwen3.5-next@ara_v1` or `qwen3.5-next@ara_v1:1.0,anti_slop:0.5`).
 *
 * Exact configured model matches always take precedence over `@` alias parsing.
 * When resolved via an alias:
 * - JSON request bodies have `body.model` rewritten to `baseModel` for upstream.
 * - `x-lora` header is injected with `loraSpec` unless caller explicitly sent `X-LoRA`.
 */
export function resolveVirtualModelRoute(
  requestedModel: string,
  body: any,
  headers: http.IncomingHttpHeaders,
  selectModelFn: (
    modelName: string,
  ) => { server: ServerConfig; model: ModelConfig } | null,
): ResolvedModelRoute | null {
  const directMatch = selectModelFn(requestedModel);
  if (directMatch) {
    return {
      match: directMatch,
      upstreamModel: requestedModel || directMatch.model.name,
      loggedModel: requestedModel || directMatch.model.name,
      loraSpec: null,
      upstreamBody: body,
      upstreamHeaders: headers,
    };
  }

  const parsed = parseVirtualModelAlias(requestedModel);
  if (!parsed.isAlias || !parsed.loraSpec) {
    return null;
  }

  const aliasMatch = selectModelFn(parsed.baseModel);
  if (!aliasMatch) {
    return null;
  }

  const upstreamBody =
    body && typeof body === "object" && !Buffer.isBuffer(body) && !Array.isArray(body)
      ? { ...body, model: parsed.baseModel }
      : body;

  const upstreamHeaders: http.IncomingHttpHeaders = hasExplicitLoraHeader(headers)
    ? headers
    : { ...headers, "x-lora": parsed.loraSpec };

  return {
    match: aliasMatch,
    upstreamModel: parsed.baseModel,
    loggedModel: requestedModel,
    loraSpec: parsed.loraSpec,
    upstreamBody,
    upstreamHeaders,
  };
}
