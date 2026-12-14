/**
 * PNG tEXt chunk embedding utility for self-documenting images.
 *
 * Embeds generation metadata as a JSON payload inside a PNG `tEXt` chunk
 * (keyword: "com.local-llm-gateway"), so any downstream tool can recover
 * prompt / seed / steps / etc. from the image file alone.
 *
 * Spec: PNG 1.2 §5.4.2 — keyword + NUL(0x00) + lang + optional translated text.
 */

const TEXT_KEYWORD = "com.local-llm-gateway";
const MAX_TEXT_BYTES = 65535; // tEXt max per spec

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

/**
 * Embeds `metadata` as a tEXt chunk (before the IEND chunk).  Non-PNG
 * buffers are returned unchanged.  Existing tEXt chunks with the same
 * keyword are replaced (idempotent embeds).
 */
export function embedPngMetadata(
  pngBuffer: Buffer,
  metadata: Record<string, unknown>,
): Buffer {
  if (!isPng(pngBuffer)) return pngBuffer;

  const jsonPayload = Buffer.from(
    JSON.stringify({ [TEXT_KEYWORD]: JSON.stringify(metadata) }),
    "utf8",
  );

  // Strip any pre-existing tEXt chunks carrying our keyword so we don't stack.
  const base = stripOurTextChunks(pngBuffer);
  const iendPos = findIEND(base);

  const textChunk = buildTextChunk(jsonPayload);
  const head = base.subarray(0, iendPos);
  const tail = base.subarray(iendPos); // IEND chunk (12 bytes)

  return Buffer.concat([head, textChunk, tail]);
}

/**
 * Extracts the embedded metadata from a PNG buffer, or returns `null`
 * if no matching tEXt chunk / file is not a valid PNG.
 */
export function extractPngMetadata(
  pngBuffer: Buffer,
): Record<string, unknown> | null {
  try {
    if (!isPng(pngBuffer)) return null;

    let pos = 8; // skip signature
    while (pos < pngBuffer.length - 12) {
      const len = pngBuffer.readUInt32BE(pos);
      const type = pngBuffer.subarray(pos + 4, pos + 8).toString("ascii");

      if (type === "IEND") break;

      if (type === "tEXt" && len > 0 && pos + 8 + len <= pngBuffer.length) {
        try {
          const data = pngBuffer.subarray(pos + 8, pos + 8 + len);
          const parsed: Record<string, unknown> = JSON.parse(data.toString("utf8"));
          if (parsed && typeof parsed === "object" && TEXT_KEYWORD in parsed) {
            return JSON.parse(parsed[TEXT_KEYWORD] as string);
          }
        } catch {
          // malformed — skip
        }
      }

      pos += 12 + len; // length(4) + type(4) + data(len) + CRC(4)
    }
    return null;
  } catch {
    return null;
  }
}

export function hasPngMetadata(pngBuffer: Buffer): boolean {
  return extractPngMetadata(pngBuffer) !== null;
}

/* ------------------------------------------------------------------ */
/* Internals                                                           */
/* ------------------------------------------------------------------ */

function isPng(buf: Buffer): boolean {
  return (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  );
}

function findIEND(buf: Buffer): number {
  let pos = 8;
  while (pos < buf.length - 12) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString("ascii");
    if (type === "IEND") return pos;
    pos += 12 + len;
  }
  // Fallback: assume last 12 bytes are IEND
  return Math.max(8, buf.length - 12);
}

/** Strips tEXt chunks that contain our TEXT_KEYWORD so repeated embeds don't stack. */
function stripOurTextChunks(buf: Buffer): Buffer {
  const signature = buf.subarray(0, 8);
  const parts: Buffer[] = [signature];
  let pos = 8;

  while (pos < buf.length - 12) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString("ascii");
    const chunkEnd = Math.min(pos + 12 + len, buf.length);

    if (type === "IEND") break;

    let isOurs = false;
    if (type === "tEXt" && len > 0 && pos + 8 + len <= buf.length) {
      try {
        const data = buf.subarray(pos + 8, pos + 8 + len).toString("utf8");
        const parsed: Record<string, unknown> = JSON.parse(data);
        if (parsed && TEXT_KEYWORD in parsed) isOurs = true;
      } catch {
        /* not our chunk */
      }
    }

    if (!isOurs) {
      parts.push(buf.subarray(pos, chunkEnd));
    }

    pos += 12 + len;
  }

  // Ensure IEND is preserved at the end
  const iendPos = findIEND(buf);
  if (iendPos < buf.length) {
    const iendChunk = buf.subarray(iendPos, Math.min(iendPos + 12, buf.length));
    parts.push(iendChunk);
  }

  return Buffer.concat(parts);
}

function buildTextChunk(payload: Buffer): Buffer {
  const data = payload.length > MAX_TEXT_BYTES
    ? payload.subarray(0, MAX_TEXT_BYTES)
    : payload;

  const lengthBuf = Buffer.alloc(4);
  lengthBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from("tEXt", "ascii");
  const crc = crc32(Buffer.concat([typeBuf, data]));

  return Buffer.concat([lengthBuf, typeBuf, data, crc]);
}

// Pre-computed CRC-32 table per PNG spec.
const CRC_TABLE: Int32Array = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb8_8320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buf: Buffer): Buffer {
  let c = 0xffffffff;
  for (const b of buf) {
    c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  }
  const out = Buffer.alloc(4);
  out.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0);
  return out;
}
