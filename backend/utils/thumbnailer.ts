import fs from "fs";
import path from "path";
import { Jimp, defaultFormats } from "jimp";

const THUMB_MAX_DIM = 480;
const THUMB_JPEG_QUALITY = 84;
const MAX_CONCURRENT_GENERATIONS = 2;

const FORMAT_INSTANCES = defaultFormats.map((factory) => factory());

function detectMimeByMagicBytes(buf: Buffer, fallbackMime: string): string {
  if (
    buf.length >= 4 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) {
    return "image/bmp";
  }
  return fallbackMime;
}

async function readImageWithJimp(diskPath: string, mimeHint: string) {
  try {
    return await Jimp.read(diskPath);
  } catch (err: unknown) {
    const code = (err as { code?: string } | null)?.code;
    if (code !== "ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG") {
      throw err;
    }
    const buf = fs.readFileSync(diskPath);
    const mime = detectMimeByMagicBytes(buf, mimeHint);
    const fmt = FORMAT_INSTANCES.find((f) => f.mime === mime && f.decode);
    if (!fmt?.decode) throw err;
    const bitmap = await fmt.decode(buf);
    return Jimp.fromBitmap(bitmap);
  }
}

export interface ThumbnailFile {
  diskPath: string;
  mimeType: string;
}

const inFlight = new Map<string, Promise<ThumbnailFile | null>>();
let activeWorkers = 0;
const waitQueue: Array<() => void> = [];

function acquireSlot(): Promise<void> {
  if (activeWorkers < MAX_CONCURRENT_GENERATIONS) {
    activeWorkers++;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    waitQueue.push(() => {
      activeWorkers++;
      resolve();
    });
  });
}

function releaseSlot(): void {
  activeWorkers = Math.max(0, activeWorkers - 1);
  const next = waitQueue.shift();
  if (next) next();
}

function getThumbPaths(assetDiskPath: string, assetId: string): {
  dir: string;
  jpgPath: string;
  pngPath: string;
} {
  const dir = path.join(path.dirname(assetDiskPath), "thumbs");
  const safeId = assetId.replace(/[^a-zA-Z0-9_-]/g, "_");
  return {
    dir,
    jpgPath: path.join(dir, `${safeId}.jpg`),
    pngPath: path.join(dir, `${safeId}.png`),
  };
}

/** Synchronously checks if a persisted thumbnail already exists on disk. */
export function findExistingThumbnail(
  assetDiskPath: string,
  assetId: string,
): ThumbnailFile | null {
  const { jpgPath, pngPath } = getThumbPaths(assetDiskPath, assetId);
  if (fs.existsSync(pngPath)) {
    return { diskPath: pngPath, mimeType: "image/png" };
  }
  if (fs.existsSync(jpgPath)) {
    return { diskPath: jpgPath, mimeType: "image/jpeg" };
  }
  return null;
}

/** Removes any persisted thumbnail files for an asset (called on permanent purge). */
export function unlinkThumbnailQuietly(assetDiskPath: string, assetId: string): void {
  const { jpgPath, pngPath } = getThumbPaths(assetDiskPath, assetId);
  for (const p of [jpgPath, pngPath]) {
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      // ignore cleanup errors
    }
  }
}

function imageHasTransparency(
  bitmap: { width: number; height: number; data: Buffer | Uint8Array },
): boolean {
  const { width, height, data } = bitmap;
  const total = width * height;
  if (total === 0) return false;
  // Sample up to ~2048 pixels across the image (fast O(1) alpha check)
  const stride = Math.max(1, Math.floor(total / 2048));
  for (let p = 0; p < total; p += stride) {
    if (data[p * 4 + 3] < 250) return true;
  }
  return false;
}

/**
 * Returns a persisted <=480px thumbnail for `assetDiskPath`, generating and
 * saving it once under `<userDir>/thumbs/` if not yet cached on disk.
 * Falls back to returning null (caller serves original) for unsupported formats
 * (e.g. WebP/animated GIF) or already-small images.
 */
export async function ensureThumbnail(
  assetDiskPath: string,
  assetId: string,
  mimeType: string,
  preferPngAlpha = false,
): Promise<ThumbnailFile | null> {
  const existing = findExistingThumbnail(assetDiskPath, assetId);
  if (existing) return existing;

  const normalizedMime = (mimeType || "").split(";")[0].trim().toLowerCase();
  if (normalizedMime === "image/gif" || normalizedMime === "image/webp") {
    return null;
  }

  const key = `${assetDiskPath}::${assetId}`;
  const pending = inFlight.get(key);
  if (pending) return pending;

  const job = (async (): Promise<ThumbnailFile | null> => {
    await acquireSlot();
    try {
      const recheck = findExistingThumbnail(assetDiskPath, assetId);
      if (recheck) return recheck;
      if (!fs.existsSync(assetDiskPath)) return null;

      const img = await readImageWithJimp(assetDiskPath, normalizedMime);
      const { width, height } = img.bitmap;
      if (width <= THUMB_MAX_DIM && height <= THUMB_MAX_DIM) {
        return null;
      }

      const keepAlpha =
        preferPngAlpha ||
        (normalizedMime === "image/png" && imageHasTransparency(img.bitmap));

      img.scaleToFit({ w: THUMB_MAX_DIM, h: THUMB_MAX_DIM });

      const { dir, jpgPath, pngPath } = getThumbPaths(assetDiskPath, assetId);
      fs.mkdirSync(dir, { recursive: true });

      const outPath = keepAlpha ? pngPath : jpgPath;
      const outMime = keepAlpha ? "image/png" : "image/jpeg";
      const buf = keepAlpha
        ? await img.getBuffer("image/png")
        : await img.getBuffer("image/jpeg", { quality: THUMB_JPEG_QUALITY });

      const tmpPath = `${outPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, buf);
      fs.renameSync(tmpPath, outPath);
      return { diskPath: outPath, mimeType: outMime };
    } catch (err: unknown) {
      if ((err as { code?: string } | null)?.code !== "ENOENT") {
        console.warn("[thumbnailer] Failed to generate thumbnail:", err);
      }
      return null;
    } finally {
      releaseSlot();
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, job);
  return job;
}
