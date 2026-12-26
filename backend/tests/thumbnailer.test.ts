import fs from "fs";
import os from "os";
import path from "path";
import { Jimp, defaultFormats } from "jimp";
import {
  ensureThumbnail,
  findExistingThumbnail,
  unlinkThumbnailQuietly,
} from "../utils/thumbnailer";

const formats = defaultFormats.map((f) => f());

async function decodeFile(diskPath: string, mime: string) {
  const buf = fs.readFileSync(diskPath);
  const fmt = formats.find((f) => f.mime === mime && f.decode);
  if (!fmt?.decode) throw new Error(`No decoder for ${mime}`);
  return fmt.decode(buf);
}

describe("thumbnailer (pure-JS disk-cached thumbnails)", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "llmgw-thumb-test-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("resizes a large opaque PNG to a <=480px JPEG cached on disk and reuses it", async () => {
    const srcPath = path.join(tmpDir, "photo.png");
    const largeImg = new Jimp({ width: 1200, height: 800, color: 0x336699ff });
    await largeImg.write(srcPath as `${string}.png`);

    const first = await ensureThumbnail(srcPath, "asset-opaque-1", "image/png");
    expect(first).not.toBeNull();
    expect(first!.mimeType).toBe("image/jpeg");
    expect(fs.existsSync(first!.diskPath)).toBe(true);

    const thumbBitmap = await decodeFile(first!.diskPath, "image/jpeg");
    expect(thumbBitmap.width).toBe(480);
    expect(thumbBitmap.height).toBe(320);

    // Second call returns cached file from disk without regenerating
    const mtimeBefore = fs.statSync(first!.diskPath).mtimeMs;
    const second = await ensureThumbnail(srcPath, "asset-opaque-1", "image/png");
    expect(second).toEqual(first);
    expect(fs.statSync(second!.diskPath).mtimeMs).toBe(mtimeBefore);

    // Cleanup removes the thumbnail
    unlinkThumbnailQuietly(srcPath, "asset-opaque-1");
    expect(findExistingThumbnail(srcPath, "asset-opaque-1")).toBeNull();
  });

  it("preserves alpha as PNG when the source PNG has transparency", async () => {
    const srcPath = path.join(tmpDir, "cutout.png");
    const transparentImg = new Jimp({ width: 960, height: 960, color: 0x00000000 });
    await transparentImg.write(srcPath as `${string}.png`);

    const thumb = await ensureThumbnail(srcPath, "asset-cutout-1", "image/png");
    expect(thumb).not.toBeNull();
    expect(thumb!.mimeType).toBe("image/png");

    const decoded = await decodeFile(thumb!.diskPath, "image/png");
    expect(decoded.width).toBe(480);
    expect(decoded.height).toBe(480);
    // Corner pixel remains transparent
    expect(decoded.data[3]).toBe(0);
  });

  it("returns null for already-small images (<=480px) so original is served directly", async () => {
    const srcPath = path.join(tmpDir, "small.png");
    const smallImg = new Jimp({ width: 320, height: 240, color: 0xff0000ff });
    await smallImg.write(srcPath as `${string}.png`);

    const thumb = await ensureThumbnail(srcPath, "asset-small-1", "image/png");
    expect(thumb).toBeNull();
    expect(findExistingThumbnail(srcPath, "asset-small-1")).toBeNull();
  });
});
