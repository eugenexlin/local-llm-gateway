import { embedPngMetadata, extractPngMetadata, hasPngMetadata } from "../utils/pngText";

describe("pngText", () => {
  const sampleMeta = { prompt: "a cat", steps: 28, seed: 12345 };

  it("embeds and extracts metadata round-trip", () => {
    // Minimal valid PNG: signature + IHDR(13) + tEXt(65000 max) + IEND(0)
    const fakeIhdr = Buffer.alloc(4); // length = 13
    const fakeIhdrType = Buffer.from("IHDR", "ascii");
    const fakeIhdrData = Buffer.alloc(13); // dummy header data
    const ihdr = Buffer.concat([fakeIhdr, fakeIhdrType, fakeIhdrData, Buffer.alloc(4)]);
    const iend = Buffer.concat([Buffer.alloc(4), Buffer.from("IEND", "ascii"), Buffer.alloc(4)]);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr, iend]);

    const embedded = embedPngMetadata(png, sampleMeta);
    expect(extractPngMetadata(embedded)).toEqual(sampleMeta);
    expect(hasPngMetadata(embedded)).toBe(true);
  });

  it("extractPngMetadata returns null for non-PNG data", () => {
    expect(extractPngMetadata(Buffer.from("not a png"))).toBeNull();
  });

  it("extractPngMetadata returns null for valid PNG without tEXt", () => {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = Buffer.concat([Buffer.alloc(4), Buffer.from("IHDR", "ascii"), Buffer.alloc(13), Buffer.alloc(4)]);
    const iend = Buffer.concat([Buffer.alloc(4), Buffer.from("IEND", "ascii"), Buffer.alloc(4)]);
    const png = Buffer.concat([sig, ihdr, iend]);

    expect(extractPngMetadata(png)).toBe(null);
    expect(hasPngMetadata(png)).toBe(false);
  });
});
