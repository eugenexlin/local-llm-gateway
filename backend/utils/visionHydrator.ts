import fs from "fs";
import { Jimp, defaultFormats } from "jimp";
import { getMediaAssetForUser } from "./mediaStore";
import { getDocumentForUser } from "./documentStore";
import { getConversationExcerpt } from "./conversationSearch";
import type {
  ContextContentPart,
  ConversationContextMessage,
} from "./conversationStore";

const FORMAT_INSTANCES = defaultFormats.map((factory) => factory());

export const DEFAULT_VISION_MAX_EDGE =
  Math.max(256, parseInt(process.env.VISION_MAX_IMAGE_EDGE || "1568", 10) || 1568);
export const DEFAULT_VISION_JPEG_QUALITY = 85;
export const DEFAULT_VISION_RECENCY_TURNS =
  Math.max(1, parseInt(process.env.VISION_RECENCY_TURNS || "3", 10) || 3);

export function detectImageMimeFromBuffer(buf: Buffer): string | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buf.length >= 6 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38
  ) {
    return "image/gif";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

export function parseBase64ImageInput(
  rawData: string,
  fallbackMime?: string,
): { buffer: Buffer; mimeType: string | null } | null {
  const trimmed = rawData.trim();
  if (!trimmed) return null;

  let mimeType: string | null = fallbackMime?.split(";")[0].trim().toLowerCase() || null;
  let b64 = trimmed;

  const dataUrlMatch = trimmed.match(/^data:([^;,\s]+);base64,(.+)$/s);
  if (dataUrlMatch) {
    mimeType = dataUrlMatch[1].trim().toLowerCase();
    b64 = dataUrlMatch[2].trim();
  }

  // Reject whitespace-stripped invalid base64
  const compact = b64.replace(/\s+/g, "");
  if (!compact || !/^[A-Za-z0-9+/=_-]+$/.test(compact)) {
    return null;
  }

  try {
    const buffer = Buffer.from(compact, "base64");
    return { buffer, mimeType };
  } catch {
    return null;
  }
}

async function readJimpFromBuffer(buf: Buffer, mimeHint: string) {
  try {
    return await Jimp.fromBuffer(buf);
  } catch (err: unknown) {
    const code = (err as { code?: string } | null)?.code;
    if (code !== "ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG") {
      throw err;
    }
    const mime = detectImageMimeFromBuffer(buf) || mimeHint;
    const fmt = FORMAT_INSTANCES.find((f) => f.mime === mime && f.decode);
    if (!fmt?.decode) throw err;
    const bitmap = await fmt.decode(buf);
    return Jimp.fromBitmap(bitmap);
  }
}

function fastHeaderDimensions(
  buf: Buffer,
  mime: string,
): { width: number; height: number } | null {
  // PNG IHDR chunk starts at byte 16 (width: uint32BE, height: uint32BE)
  if (mime === "image/png" && buf.length >= 24 && buf.subarray(12, 16).toString("ascii") === "IHDR") {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width > 0 && height > 0) return { width, height };
  }
  // GIF logical screen descriptor at bytes 6..9 (uint16LE)
  if (mime === "image/gif" && buf.length >= 10) {
    const width = buf.readUInt16LE(6);
    const height = buf.readUInt16LE(8);
    if (width > 0 && height > 0) return { width, height };
  }
  return null;
}

export async function detectImageDimensions(
  buf: Buffer,
  mimeType: string,
): Promise<{ width: number; height: number } | null> {
  const normalized = (mimeType || "").split(";")[0].trim().toLowerCase();
  const fast = fastHeaderDimensions(buf, normalized);
  if (fast) return fast;

  if (normalized === "image/webp" || normalized === "image/gif") {
    return null;
  }

  try {
    const img = await readJimpFromBuffer(buf, normalized);
    if (img.bitmap.width > 0 && img.bitmap.height > 0) {
      return { width: img.bitmap.width, height: img.bitmap.height };
    }
  } catch {
    // Non-fatal: dimensions remain null
  }
  return null;
}

function imageHasAlpha(bitmap: {
  width: number;
  height: number;
  data: Buffer | Uint8Array;
}): boolean {
  const total = bitmap.width * bitmap.height;
  if (total === 0) return false;
  const stride = Math.max(1, Math.floor(total / 2048));
  for (let p = 0; p < total; p += stride) {
    if (bitmap.data[p * 4 + 3] < 250) return true;
  }
  return false;
}

export function estimateVisualTokens(
  width?: number | null,
  height?: number | null,
): number {
  if (!width || !height || width <= 0 || height <= 0) {
    return 512;
  }
  // Approximate ViT 28x28 patch tokens (Qwen-VL / modern VLM ballpark), clamped
  const raw = Math.round((width * height) / (28 * 28));
  return Math.min(2048, Math.max(128, raw));
}

export interface EncodedVisionImage {
  dataUrl: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  resized: boolean;
  estimatedTokens: number;
}

/**
 * Load an image from disk and downscale it (via jimp) when either dimension
 * exceeds `maxEdge`, returning a data URL ready for OpenAI `image_url` parts.
 */
export async function encodeImageForVision(
  diskPath: string,
  mimeType: string,
  options: { maxEdge?: number; jpegQuality?: number } = {},
): Promise<EncodedVisionImage> {
  const maxEdge = options.maxEdge ?? DEFAULT_VISION_MAX_EDGE;
  const jpegQuality = options.jpegQuality ?? DEFAULT_VISION_JPEG_QUALITY;
  const rawBuf = fs.readFileSync(diskPath);
  const normalized = (
    detectImageMimeFromBuffer(rawBuf) ||
    mimeType ||
    "image/png"
  )
    .split(";")[0]
    .trim()
    .toLowerCase();

  // Jimp handles PNG/JPEG; pass WebP/GIF through unmodified
  if (normalized === "image/png" || normalized === "image/jpeg") {
    try {
      const img = await readJimpFromBuffer(rawBuf, normalized);
      const origW = img.bitmap.width;
      const origH = img.bitmap.height;

      if (origW > maxEdge || origH > maxEdge) {
        img.scaleToFit({ w: maxEdge, h: maxEdge });
        const keepPng = normalized === "image/png" && imageHasAlpha(img.bitmap);
        const outMime = keepPng ? "image/png" : "image/jpeg";
        const outBuf = keepPng
          ? await img.getBuffer("image/png")
          : await img.getBuffer("image/jpeg", { quality: jpegQuality });
        return {
          dataUrl: `data:${outMime};base64,${outBuf.toString("base64")}`,
          mimeType: outMime,
          width: img.bitmap.width,
          height: img.bitmap.height,
          resized: true,
          estimatedTokens: estimateVisualTokens(img.bitmap.width, img.bitmap.height),
        };
      }

      return {
        dataUrl: `data:${normalized};base64,${rawBuf.toString("base64")}`,
        mimeType: normalized,
        width: origW,
        height: origH,
        resized: false,
        estimatedTokens: estimateVisualTokens(origW, origH),
      };
    } catch {
      // Fall back to raw bytes if decode fails on an edge-case image
    }
  }

  const dims = fastHeaderDimensions(rawBuf, normalized);
  return {
    dataUrl: `data:${normalized};base64,${rawBuf.toString("base64")}`,
    mimeType: normalized,
    width: dims?.width ?? null,
    height: dims?.height ?? null,
    resized: false,
    estimatedTokens: estimateVisualTokens(dims?.width, dims?.height),
  };
}

export interface HydratedMessagesResult {
  messages: Array<Record<string, unknown>>;
  hydratedImageCount: number;
  placeholderImageCount: number;
  estimatedVisualTokens: number;
  directDocumentCount: number;
  manifestDocumentCount: number;
}

function messageHasImageRef(msg: ConversationContextMessage): boolean {
  return (
    Array.isArray(msg.content) &&
    msg.content.some((part) => part.type === "image_ref")
  );
}

function formatImagePlaceholder(
  part: Extract<ContextContentPart, { type: "image_ref" }>,
  reason: "older" | "unavailable" | "text_only",
): string {
  const label = part.filename || part.assetId;
  if (reason === "text_only") {
    return `[Attached image omitted for text-only model: ${label}]`;
  }
  if (reason === "unavailable") {
    return `[Attached image unavailable: ${label}]`;
  }
  return `[Earlier attached image: ${label}]`;
}

/**
 * Hydrate stored `context_json` entries into OpenAI-compatible upstream messages.
 * - Never stores base64 in SQLite; reads & downscales on demand from mediaStore.
 * - Enforces strict `userId` ownership on every referenced `assetId`.
 * - Applies a visual recency window (`maxVisualTurns`) so older turns do not
 *   re-send high-token image payloads on every turn.
 */
export async function hydrateUpstreamMessages(
  userId: string,
  context: ConversationContextMessage[],
  options: {
    allowVision?: boolean;
    maxVisualTurns?: number;
    maxEdge?: number;
    contextLength?: number | null;
    directDocBudgetTokens?: number;
  } = {},
): Promise<HydratedMessagesResult> {
  const allowVision = options.allowVision !== false;
  const maxVisualTurns = options.maxVisualTurns ?? DEFAULT_VISION_RECENCY_TURNS;
  const effectiveContextLength =
    options.contextLength && options.contextLength > 0
      ? options.contextLength
      : 32_768;
  let remainingDirectDocTokens =
    options.directDocBudgetTokens ??
    Math.min(48_000, Math.max(2_048, Math.floor(effectiveContextLength * 0.4)));

  // Identify the most recent N visual message indices eligible for hydration
  const visualIndices: number[] = [];
  context.forEach((msg, idx) => {
    if (messageHasImageRef(msg)) visualIndices.push(idx);
  });
  const activeVisualSet = new Set<number>(
    allowVision ? visualIndices.slice(-maxVisualTurns) : [],
  );

  let hydratedImageCount = 0;
  let placeholderImageCount = 0;
  let estimatedVisualTokens = 0;
  let directDocumentCount = 0;
  let manifestDocumentCount = 0;

  const messages: Array<Record<string, unknown>> = [];

  for (let idx = 0; idx < context.length; idx++) {
    const msg = context[idx];
    const base: Record<string, unknown> = { role: msg.role };
    if (msg.tool_calls !== undefined) base.tool_calls = msg.tool_calls;
    if (msg.tool_call_id !== undefined) base.tool_call_id = msg.tool_call_id;
    if (msg.name !== undefined) base.name = msg.name;

    if (!Array.isArray(msg.content)) {
      base.content = msg.content;
      messages.push(base);
      continue;
    }

    const canHydrateThisMsg = activeVisualSet.has(idx);
    const outParts: Array<Record<string, unknown>> = [];
    let hasImageUrl = false;

    for (const part of msg.content) {
      if (part.type === "text") {
        if (part.text.length > 0) {
          outParts.push({ type: "text", text: part.text });
        }
        continue;
      }

      if (part.type === "conversation_ref") {
        const excerpt = getConversationExcerpt(userId, part.conversationId, {
          maxChars: 4_500,
        });
        if (!excerpt) {
          outParts.push({
            type: "text",
            text: `[Referenced conversation unavailable: ${part.title}]`,
          });
          continue;
        }
        const dateStr = new Date(excerpt.conversation.updatedAt)
          .toISOString()
          .slice(0, 10);
        outParts.push({
          type: "text",
          text: [
            `<referenced_conversation id="${excerpt.conversation.id}" title="${excerpt.conversation.displayTitle}" date="${dateStr}" archived="${excerpt.conversation.archived}">`,
            excerpt.excerptText,
            `</referenced_conversation>`,
          ].join("\n"),
        });
        continue;
      }

      if (part.type === "document_ref") {
        const foundDoc = getDocumentForUser(part.documentId, userId);
        if (!foundDoc) {
          outParts.push({
            type: "text",
            text: `[Attached document unavailable: ${part.filename}]`,
          });
          continue;
        }
        const doc = foundDoc.doc;
        const extracted = doc.extractedText || "";
        const isScannedPdf = doc.metadata?.isScannedPdf === true;

        if (isScannedPdf && extracted.replace(/--\s*\d+\s*of\s*\d+\s*--/g, "").trim().length < 50) {
          manifestDocumentCount++;
          outParts.push({
            type: "text",
            text: `[Attached PDF "${doc.filename}" (${doc.metadata?.pageCount ?? "?"} pages) appears to be a scanned/image-only PDF with minimal extractable text. Let the user know OCR or vision-enabled page inspection is needed.]`,
          });
          continue;
        }

        if (doc.estimatedTokens <= remainingDirectDocTokens) {
          directDocumentCount++;
          remainingDirectDocTokens = Math.max(
            0,
            remainingDirectDocTokens - doc.estimatedTokens,
          );
          outParts.push({
            type: "text",
            text: `<attached_document id="${doc.id}" filename="${doc.filename}" format="${doc.format}">\n${extracted}\n</attached_document>`,
          });
        } else {
          manifestDocumentCount++;
          const preview = extracted.slice(0, 1500);
          const metaNotes: string[] = [];
          if (typeof doc.metadata?.pageCount === "number") {
            metaNotes.push(`pages=${doc.metadata.pageCount}`);
          }
          if (Array.isArray(doc.metadata?.sheetNames)) {
            metaNotes.push(`sheets=${(doc.metadata.sheetNames as string[]).join(",")}`);
          }
          const metaStr = metaNotes.length ? ` ${metaNotes.join(" ")}` : "";
          outParts.push({
            type: "text",
            text: [
              `<attached_document_manifest id="${doc.id}" filename="${doc.filename}" format="${doc.format}" estimated_tokens="${doc.estimatedTokens}" total_chars="${extracted.length}"${metaStr}>`,
              `This document is too large to inject in full. Use search_document(documentId="${doc.id}", query=...) or read_document_section(documentId="${doc.id}", startOffset=0, maxChars=8000) to inspect specific parts.`,
              `Preview (first ${preview.length} chars):`,
              preview,
              `</attached_document_manifest>`,
            ].join("\n"),
          });
        }
        continue;
      }

      if (part.type === "image_ref") {
        if (!allowVision) {
          placeholderImageCount++;
          outParts.push({
            type: "text",
            text: formatImagePlaceholder(part, "text_only"),
          });
          continue;
        }
        if (!canHydrateThisMsg) {
          placeholderImageCount++;
          outParts.push({
            type: "text",
            text: formatImagePlaceholder(part, "older"),
          });
          continue;
        }

        const found = getMediaAssetForUser(part.assetId, userId);
        if (!found || !fs.existsSync(found.diskPath)) {
          placeholderImageCount++;
          outParts.push({
            type: "text",
            text: formatImagePlaceholder(part, "unavailable"),
          });
          continue;
        }

        const encoded = await encodeImageForVision(
          found.diskPath,
          found.asset.mimeType,
          { maxEdge: options.maxEdge },
        );
        hydratedImageCount++;
        estimatedVisualTokens += encoded.estimatedTokens;
        hasImageUrl = true;
        outParts.push({
          type: "image_url",
          image_url: {
            url: encoded.dataUrl,
            detail: "auto",
          },
        });
      }
    }

    // Collapse pure-text arrays back to a plain string for maximum compatibility
    if (!hasImageUrl) {
      base.content = outParts
        .map((p) => (typeof p.text === "string" ? p.text : ""))
        .filter(Boolean)
        .join("\n\n");
    } else {
      base.content = outParts;
    }
    messages.push(base);
  }

  return {
    messages,
    hydratedImageCount,
    placeholderImageCount,
    estimatedVisualTokens,
    directDocumentCount,
    manifestDocumentCount,
  };
}
