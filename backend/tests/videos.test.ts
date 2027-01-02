import express from "express";
import http from "http";
import fs from "fs";
import os from "os";
import path from "path";
import * as crypto from "crypto";

jest.mock("../middleware/auth", () => ({
  requireAuth: (req: any, res: any, next: any) => {
    const userId =
      req.headers["x-test-user"] ||
      (req.query && req.query.userId ? String(req.query.userId) : undefined);
    if (!userId) return res.status(401).json({ error: "Unauthorized" });
    req.user = { id: userId };
    next();
  },
}));

const mockDb = {
  prepare: jest.fn(() => ({
    get: jest.fn(() => undefined),
    all: jest.fn(() => []),
    run: jest.fn(() => ({ changes: 1 })),
  })),
};
jest.mock("../database", () => ({
  __esModule: true,
  default: { getDb: jest.fn(() => mockDb), getDataDir: jest.fn(() => os.tmpdir()) },
  getDb: jest.fn(() => mockDb),
  getDataDir: jest.fn(() => os.tmpdir()),
}));

const savedRecords = new Map<string, { asset: any; diskPath: string }>();

jest.mock("../utils/mediaStore", () => ({
  __esModule: true,
  saveMediaAsset: jest.fn((input: any) => {
    const id = `vid-${crypto.randomUUID()}`;
    const rec = {
      id,
      userId: input.userId,
      conversationId: input.conversationId ?? null,
      kind: input.kind,
      mimeType: input.mimeType,
      width: input.width ?? null,
      height: input.height ?? null,
      sizeBytes: input.data?.length ?? 0,
      filePath: `${input.userId}/${id}.mp4`,
      metadata: input.metadata || {},
      createdAt: Date.now(),
      deletedAt: null,
      url: `/api/media/${id}`,
      thumbUrl: `/api/media/${id}?thumb=1`,
    };
    return rec;
  }),
  getMediaAssetForUser: jest.fn((assetId: string, userId: string) => {
    const entry = savedRecords.get(assetId);
    if (!entry || entry.asset.userId !== userId) return null;
    return entry;
  }),
  listMediaAssetsForUser: jest.fn(() => []),
  countMediaAssetsForUser: jest.fn(() => 0),
  deleteMediaAssetForUser: jest.fn(() => true),
  emptyTrashForUser: jest.fn(() => 2),
  restoreMediaAsset: jest.fn(() => true),
  ensureThumbnail: jest.fn(() => null),
}));

let UPSTREAM_PORT = 0;

jest.mock("../utils/serverHealth", () => {
  const actual = jest.requireActual("../utils/serverHealth");
  return {
    ...actual,
    getModelInfo: jest.fn(() => ({
      "ltx-2.5": {
        id: "ltx-2.5",
        configuredName: "ltx-2.5",
        type: "video",
        capabilities: {
          text_to_video: true,
          image_to_video: true,
          keyframe_transition: true,
          audio_generation: true,
        },
      },
      "qwen-chat": {
        id: "qwen-chat",
        configuredName: "qwen-chat",
        type: "chat",
      },
    })),
  };
});

jest.mock("../config", () => ({
  __esModule: true,
  default: {},
  selectModel: jest.fn((name: string) => {
    if (name === "ltx-2.5" || !name) {
      return {
        server: { name: "Local" },
        model: { name: "ltx-2.5", url: `http://127.0.0.1:${UPSTREAM_PORT}/v1` },
      };
    }
    return null;
  }),
  getServers: jest.fn(() => [
    {
      name: "Local",
      models: [
        { name: "ltx-2.5", url: `http://127.0.0.1:${UPSTREAM_PORT}/v1` },
        { name: "qwen-chat", url: `http://127.0.0.1:${UPSTREAM_PORT}/v1` },
      ],
    },
  ]),
}));

import videosRouter from "../routes/videos";
import mediaRouter from "../routes/media";
import * as mediaStore from "../utils/mediaStore";
import { extractModelMetadata } from "../utils/serverHealth";
import { clearVideoJobs } from "../utils/videoJobManager";
import { clearRequestRegistry } from "../utils/requestRegistry";
import {
  clearMediaTimingsForTests,
  recordMediaTiming,
} from "../utils/mediaTimingStore";

let lastUpstreamBody: any = null;
let upstreamDelayMs = 0;
let upstreamServer: http.Server;
let appServer: http.Server;
let APP_PORT = 0;
let tempDir = "";

function requestJson(
  method: string,
  urlPath: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; raw: Buffer; json: any }> {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: APP_PORT,
        path: urlPath,
        method,
        headers: {
          "x-test-user": "user-1",
          ...(payload
            ? {
                "Content-Type": "application/json",
                "Content-Length": String(Buffer.byteLength(payload)),
              }
            : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks);
          let json: any = null;
          try {
            json = JSON.parse(raw.toString("utf8"));
          } catch {
            // binary response
          }
          resolve({ status: res.statusCode ?? 0, headers: res.headers, raw, json });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

describe("Video Generation Routes, Jobs & HTTP Range Streaming", () => {
  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gateway-video-test-"));

    upstreamServer = await new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          lastUpstreamBody = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          const reply = () => {
            res.writeHead(200, { "Content-Type": "application/json" });
            if (req.url?.includes("/chat/completions")) {
              res.end(
                JSON.stringify({
                  choices: [
                    {
                      message: {
                        content:
                          "<think>expand shot</think>A golden retriever bounds along wet coastal sand at golden hour as waves roll in with soft ocean surf.",
                      },
                    },
                  ],
                }),
              );
              return;
            }
            res.end(
              JSON.stringify({
                created: 1700000000,
                model: "ltx-2.5",
                mime_type: "video/mp4",
                width: lastUpstreamBody.width,
                height: lastUpstreamBody.height,
                num_frames: lastUpstreamBody.num_frames,
                fps: lastUpstreamBody.fps,
                has_audio: lastUpstreamBody.audio,
                timings_ms: { total: 4200 },
                data: [{ b64_json: Buffer.from("00000020ftypisomFAKEVIDEO").toString("base64") }],
              }),
            );
          };
          if (upstreamDelayMs > 0) {
            setTimeout(reply, upstreamDelayMs);
          } else {
            reply();
          }
        });
      });
      srv.listen(0, "127.0.0.1", () => {
        UPSTREAM_PORT = (srv.address() as any).port;
        resolve(srv);
      });
    });

    const app = express();
    app.use(express.json({ limit: "10mb" }));
    app.use("/api/videos", videosRouter);
    app.use("/api/media", mediaRouter);

    appServer = await new Promise((resolve) => {
      const srv = app.listen(0, "127.0.0.1", () => {
        APP_PORT = (srv.address() as any).port;
        resolve(srv);
      });
    });
  });

  afterAll(async () => {
    clearVideoJobs();
    clearRequestRegistry();
    await new Promise<void>((r) => appServer.close(() => r()));
    await new Promise<void>((r) => upstreamServer.close(() => r()));
    fs.rmSync(tempDir, { recursive: true, force: true });
    http.globalAgent.destroy();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    clearVideoJobs();
    clearRequestRegistry();
    clearMediaTimingsForTests();
    savedRecords.clear();
    lastUpstreamBody = null;
    upstreamDelayMs = 0;
  });

  it("extracts video modality and LTX-2.5 capabilities from /v1/models", () => {
    const meta = extractModelMetadata(
      {
        id: "ltx-2.5",
        owned_by: "flex-rocm-inference",
        type: "video",
        capabilities: {
          text_to_video: true,
          image_to_video: true,
          keyframe_transition: true,
          audio_generation: true,
        },
      },
      "ltx-2.5",
    );

    expect(meta.type).toBe("video");
    expect(meta.capabilities).toEqual({
      text_to_video: true,
      image_to_video: true,
      keyframe_transition: true,
      audio_generation: true,
    });
  });

  it("starts a T2V job, snaps dimensions/frames, and persists the returned MP4", async () => {
    const startRes = await requestJson("POST", "/api/videos/jobs", {
      model: "ltx-2.5",
      prompt: "ocean waves at sunset",
      width: 770, // snaps to 768
      height: 510, // snaps to 512
      num_frames: 50, // snaps to 49 (8*6 + 1)
      fps: 24,
      audio: true,
    });

    expect(startRes.status).toBe(202);
    expect(startRes.json.job.mode).toBe("t2v");
    expect(startRes.json.job.width).toBe(768);
    expect(startRes.json.job.height).toBe(512);
    expect(startRes.json.job.numFrames).toBe(49);

    // Wait briefly for the mock upstream response to complete
    let completed: any = null;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 25));
      const jobsRes = await requestJson("GET", "/api/videos/jobs");
      const found = jobsRes.json.jobs.find((j: any) => j.jobId === startRes.json.job.jobId);
      if (found && found.status === "completed") {
        completed = found;
        break;
      }
    }

    expect(completed).not.toBeNull();
    expect(completed.asset.kind).toBe("video");
    expect(completed.asset.mimeType).toBe("video/mp4");
    expect(lastUpstreamBody.width).toBe(768);
    expect(lastUpstreamBody.height).toBe(512);
    expect(lastUpstreamBody.num_frames).toBe(49);
    expect(lastUpstreamBody.audio).toBe(true);
    expect(mediaStore.saveMediaAsset).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        kind: "video",
        mimeType: "video/mp4",
      }),
    );
  });

  it("supports Start -> End keyframe transition using saved Image Studio assetIds", async () => {
    const startPath = path.join(tempDir, "start.png");
    const endPath = path.join(tempDir, "end.png");
    fs.writeFileSync(startPath, Buffer.from("START_PNG_BYTES"));
    fs.writeFileSync(endPath, Buffer.from("END_PNG_BYTES"));

    savedRecords.set("img-start", {
      asset: { id: "img-start", userId: "user-1", mimeType: "image/png" },
      diskPath: startPath,
    });
    savedRecords.set("img-end", {
      asset: { id: "img-end", userId: "user-1", mimeType: "image/png" },
      diskPath: endPath,
    });

    const startRes = await requestJson("POST", "/api/videos/jobs", {
      model: "ltx-2.5",
      prompt: "smooth camera dolly between keyframes",
      start_image: { assetId: "img-start" },
      end_image: { assetId: "img-end" },
      start_strength: 0.9,
      end_strength: 0.85,
    });

    expect(startRes.status).toBe(202);
    expect(startRes.json.job.mode).toBe("transition");

    await new Promise((r) => setTimeout(r, 120));
    expect(lastUpstreamBody.start_image).toBe(
      Buffer.from("START_PNG_BYTES").toString("base64"),
    );
    expect(lastUpstreamBody.end_image).toBe(
      Buffer.from("END_PNG_BYTES").toString("base64"),
    );
    expect(lastUpstreamBody.start_strength).toBe(0.9);
    expect(lastUpstreamBody.end_strength).toBe(0.85);
  });

  it("snaps dimensions to multiples of 64 and forwards two_stage when 2-Stage HD Upscale is enabled", async () => {
    const startRes = await requestJson("POST", "/api/videos/jobs", {
      model: "ltx-2.5",
      prompt: "cinematic drone shot over snowy peaks",
      width: 1270, // snaps to 1280 (multiple of 64)
      height: 750, // snaps to 768 (multiple of 64)
      num_frames: 49,
      fps: 24,
      audio: true,
      two_stage: true,
    });

    expect(startRes.status).toBe(202);
    expect(startRes.json.job.width).toBe(1280);
    expect(startRes.json.job.height).toBe(768);
    expect(startRes.json.job.twoStage).toBe(true);

    await new Promise((r) => setTimeout(r, 120));
    expect(lastUpstreamBody.width).toBe(1280);
    expect(lastUpstreamBody.height).toBe(768);
    expect(lastUpstreamBody.two_stage).toBe(true);
  });

  it("enhances a short video prompt via the local chat LLM and strips think blocks", async () => {
    const res = await requestJson("POST", "/api/videos/enhance-prompt", {
      prompt: "dog on beach",
      mode: "t2v",
      audio: true,
    });
    expect(res.status).toBe(200);
    expect(res.json.modelUsed).toBe("qwen-chat");
    expect(res.json.enhancedPrompt).toBe(
      "A golden retriever bounds along wet coastal sand at golden hour as waves roll in with soft ocean surf.",
    );
  });

  it("tracks server-keyed rolling-3 media timings and returns unknown on first run", async () => {
    // 1. Before any run -> unknown (no invented guess)
    const unknownRes = await requestJson(
      "GET",
      "/api/media/estimate?kind=video&model=ltx-2.5&width=768&height=512&num_frames=49&two_stage=false&audio=true",
    );
    expect(unknownRes.status).toBe(200);
    expect(unknownRes.json.known).toBe(false);
    expect(unknownRes.json.label).toBe("Est. unknown (first run)");

    // 2. Record 4 runs on server A -> rolling window of last 3 (20s, 30s, 40s -> avg 30s, dropping 100s)
    const serverA = `http://127.0.0.1:${UPSTREAM_PORT}/v1`;
    for (const ms of [100_000, 20_000, 30_000, 40_000]) {
      recordMediaTiming({
        kind: "video",
        serverKey: serverA,
        model: "ltx-2.5",
        width: 768,
        height: 512,
        numFrames: 49,
        steps: 8,
        twoStage: false,
        hasAudio: true,
        totalMs: ms,
      });
    }
    const exactRes = await requestJson(
      "GET",
      "/api/media/estimate?kind=video&model=ltx-2.5&width=768&height=512&num_frames=49&two_stage=false&audio=true",
    );
    expect(exactRes.status).toBe(200);
    expect(exactRes.json.known).toBe(true);
    expect(exactRes.json.exact).toBe(true);
    expect(exactRes.json.sampleCount).toBe(3);
    expect(Math.round(exactRes.json.seconds)).toBe(30);
    expect(exactRes.json.label).toBe("Est. ~30s");

    // 3. Different server_key for same model remains isolated (unknown!)
    const otherServerRes = await requestJson(
      "GET",
      "/api/media/estimate?kind=video&model=ltx-2.5&server_key=http://other-rig:8080/v1&width=768&height=512&num_frames=49",
    );
    expect(otherServerRes.status).toBe(200);
    expect(otherServerRes.json.known).toBe(false);

    // 4. Different resolution on same server A returns scaled estimate
    const scaledRes = await requestJson(
      "GET",
      "/api/media/estimate?kind=video&model=ltx-2.5&width=1024&height=640&num_frames=49&two_stage=false&audio=true",
    );
    expect(scaledRes.status).toBe(200);
    expect(scaledRes.json.known).toBe(true);
    expect(scaledRes.json.exact).toBe(false);
    expect(scaledRes.json.label).toContain("(scaled)");
    expect(scaledRes.json.seconds).toBeGreaterThan(30);
  });

  it("supports mid_image anchor keyframe and up to 481 frames (20s @ 24fps)", async () => {
    const startPath = path.join(tempDir, "s2.png");
    const midPath = path.join(tempDir, "m2.png");
    fs.writeFileSync(startPath, Buffer.from("START2"));
    fs.writeFileSync(midPath, Buffer.from("MID2"));

    savedRecords.set("img-s2", {
      asset: { id: "img-s2", userId: "user-1", mimeType: "image/png" },
      diskPath: startPath,
    });
    savedRecords.set("img-m2", {
      asset: { id: "img-m2", userId: "user-1", mimeType: "image/png" },
      diskPath: midPath,
    });

    const startRes = await requestJson("POST", "/api/videos/jobs", {
      model: "ltx-2.5",
      prompt: "long camera orbit",
      num_frames: 481,
      start_image: { assetId: "img-s2" },
      mid_image: { assetId: "img-m2" },
      mid_frame: 240,
      mid_strength: 0.7,
    });

    expect(startRes.status).toBe(202);
    expect(startRes.json.job.numFrames).toBe(481);

    await new Promise((r) => setTimeout(r, 120));
    expect(lastUpstreamBody.num_frames).toBe(481);
    expect(lastUpstreamBody.mid_image).toBe(Buffer.from("MID2").toString("base64"));
    expect(lastUpstreamBody.mid_frame).toBe(240);
    expect(lastUpstreamBody.mid_strength).toBe(0.7);
  });

  it("empties only video trash when DELETE /api/videos/trash is called", async () => {
    const res = await requestJson("DELETE", "/api/videos/trash");
    expect(res.status).toBe(200);
    expect(res.json.deleted).toBe(2);
    expect(mediaStore.emptyTrashForUser).toHaveBeenCalledWith("user-1", "video");
  });

  it("serves HTTP 206 Partial Content and 416 for Range requests on /api/media/:assetId", async () => {
    const mp4Path = path.join(tempDir, "clip.mp4");
    const content = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    fs.writeFileSync(mp4Path, content);

    savedRecords.set("vid-range-1", {
      asset: {
        id: "vid-range-1",
        userId: "user-1",
        kind: "video",
        mimeType: "video/mp4",
        sizeBytes: content.length,
      },
      diskPath: mp4Path,
    });

    // Full request advertises Accept-Ranges
    const fullRes = await requestJson("GET", "/api/media/vid-range-1");
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers["accept-ranges"]).toBe("bytes");
    expect(fullRes.raw.toString("utf8")).toBe(content.toString("utf8"));

    // Valid byte range -> 206 Partial Content
    const partialRes = await requestJson("GET", "/api/media/vid-range-1", undefined, {
      Range: "bytes=10-19",
    });
    expect(partialRes.status).toBe(206);
    expect(partialRes.headers["content-range"]).toBe(`bytes 10-19/${content.length}`);
    expect(partialRes.headers["content-length"]).toBe("10");
    expect(partialRes.raw.toString("utf8")).toBe("ABCDEFGHIJ");

    // Out-of-bounds range -> 416
    const badRange = await requestJson("GET", "/api/media/vid-range-1", undefined, {
      Range: "bytes=999-1024",
    });
    expect(badRange.status).toBe(416);
    expect(badRange.headers["content-range"]).toBe(`bytes */${content.length}`);
  });
});
