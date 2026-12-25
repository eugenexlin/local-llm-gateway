import express from "express";
import http from "http";
import * as crypto from "crypto";

/* ------------------------------------------------------------------ */
/* Mock dependencies                                                     */
/* ------------------------------------------------------------------ */

// Auth middleware mock: accepts ?userId= query param or X-Test-User header for testing.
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

// In-memory mock DB
const mockRows = new Map<string, any[]>();
const mockDb = {
  prepare: jest.fn(() => ({
    get: jest.fn((..._args: unknown[]) => undefined),
    all: jest.fn((..._args: unknown[]) => []),
    run: jest.fn(() => undefined),
  })),
};
jest.mock("../database", () => ({
  __esModule: true,
  default: mockDb,
  getDb: jest.fn(() => mockDb),
  getDataDir: jest.fn(() => "/tmp/test-media"),
}));

// Mock saveMediaAsset to return fake records
jest.mock("../utils/mediaStore", () => ({
  __esModule: true,
  saveMediaAsset: jest.fn((input: any) => ({
    id: `asset-${crypto.randomUUID()}`,
    userId: input.userId,
    conversationId: input.conversationId ?? null,
    kind: input.kind,
    mimeType: input.mimeType,
    width: input.width ?? null,
    height: input.height ?? null,
    sizeBytes: input.data?.length ?? 0,
    filePath: `${input.userId}/test.png`,
    metadata: input.metadata || {},
    createdAt: Date.now(),
    url: `/api/media/asset-test`,
  })),
  getMediaAssetForUser: jest.fn(() => null),
  listMediaAssetsForUser: jest.fn(() => []),
  countMediaAssetsForUser: jest.fn(() => 0),
  deleteMediaAssetForUser: jest.fn(() => true),
  bulkDeleteMediaAssetsForUser: jest.fn(() => 0),
  emptyTrashForUser: jest.fn(() => 0),
  restoreMediaAsset: jest.fn(() => false),
  purgeExpiredMediaAssets: jest.fn(() => 0),
  getMediaRootDir: jest.fn(() => "/tmp/test-media"),
}));

jest.mock("../utils/serverHealth", () => ({
  getModelInfo: jest.fn(() => ({
    "flux2-dev": { id: "flux2-dev", configuredName: "flux2-dev", type: "image" },
    "qwen-chat": { id: "qwen-chat", configuredName: "qwen-chat", type: "chat" },
  })),
}));

// Config: selectModel returns an image model for "flux2-dev" or empty string
jest.mock("../config", () => ({
  __esModule: true,
  default: {},
  selectModel: jest.fn((name: string) => {
    if (name === "flux2-dev" || !name) {
      return { server: { name: "Local" }, model: { name: "flux2-dev", url: `http://127.0.0.1:${UPSTREAM_PORT}/v1` } };
    }
    return null;
  }),
  getServers: jest.fn(() => [{
    name: "Local",
    models: [{ name: "flux2-dev", url: `http://127.0.0.1:${UPSTREAM_PORT}/v1` }],
  }]),
}));

import imagesRouter from "../routes/images";
import * as mediaStore from "../utils/mediaStore";
import { clearImageJobs } from "../utils/imageJobManager";

// ------------------------------------------------------------------ //
/* Mock upstream FLUX.2 server                                         */
// ------------------------------------------------------------------ //
let UPSTREAM_PORT = 0;
let upstreamImageResponse = JSON.stringify({
  created: 1700000000,
  model: "flux2-dev",
  width: 1024,
  height: 1024,
  timings_ms: { dit: 8000, vae: 1500, total: 9500 },
  data: [{ b64_json: Buffer.from("PNGFAKE").toString("base64") }],
});
let lastUpstreamBody: any = null;

async function startMockUpstream(): Promise<http.Server> {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        lastUpstreamBody = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(upstreamImageResponse);
      });
    });
    srv.listen(0, "127.0.0.1", () => {
      UPSTREAM_PORT = (srv.address() as any).port;
      resolve(srv);
    });
  });
}

// ------------------------------------------------------------------ //
/* Helpers                                                              */
// ------------------------------------------------------------------ //

async function makeRequest(
  app: express.Express,
  port: number,
  method: string,
  path: string,
  body?: unknown,
  userId: string | null = "user-1",
): Promise<{ statusCode: number; json: any }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (userId) headers["X-Test-User"] = userId;
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: "127.0.0.1", port, path, method, headers },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c.toString()));
        res.on("end", () => resolve({ statusCode: res.statusCode ?? 500, json: JSON.parse(raw || "{}") }));
      },
    );
    req.on("error", reject);
    if (body !== undefined && body !== null) req.write(JSON.stringify(body));
    req.end();
  });
}

// ------------------------------------------------------------------ //
/* Suite                                                                */
// ------------------------------------------------------------------ //

describe("/api/images routes", () => {
  let app: express.Express;
  let server: http.Server;
  let port: number;
  let upstreamServer: http.Server;

  beforeAll(async () => {
    upstreamServer = await startMockUpstream();

    app = express();
    app.use(express.json({ limit: "10mb" }));
    app.use("/api/images", imagesRouter);

    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r as () => void));
    port = (server.address() as any).port;
  });

  afterAll(async () => {
    server.closeAllConnections?.();
    upstreamServer.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    await new Promise<void>((r) => upstreamServer.close(() => r()));
  });

  beforeEach(() => {
    jest.clearAllMocks();
    clearImageJobs();
    mockDb.prepare.mockReturnValue({
      get: jest.fn(),
      all: jest.fn().mockReturnValue([]),
      run: jest.fn(),
    });
  });

  /* ---------------------------------------------------------------- */
  /* POST /api/images/generations                                      */
  /* ---------------------------------------------------------------- */

  describe("POST /generations", () => {
    it("returns 401 without auth", async () => {
      const { statusCode } = await makeRequest(app, port, "POST", "/api/images/generations", {}, "");
      expect(statusCode).toBe(401);
    });

    it("returns 400 when prompt is missing", async () => {
      const { statusCode } = await makeRequest(app, port, "POST", "/api/images/generations", {});
      expect(statusCode).toBe(400);
    });

    it("saves generated image and returns assets array", async () => {
      const response = await makeRequest(
        app,
        port,
        "POST",
        "/api/images/generations",
        { model: "flux2-dev", prompt: "a sunset over mountains", steps: 28, conversationId: "conv-1" },
      );

      expect(response.statusCode).toBe(200);
      expect(response.json.assets).toBeInstanceOf(Array);
      expect(response.json.assets.length).toBeGreaterThan(0);
      expect(response.json.assets[0].assetId).toBeDefined();
      expect(response.json.timings_ms?.total).toBe(9500);
    });

    it("returns 503 when no image model is configured at all", async () => {
      const cfg = require("../config");
      const origSelect = cfg.selectModel;
      const origServers = cfg.getServers;
      // Force both the name lookup and the fallback to return nothing.
      cfg.selectModel = jest.fn(() => null);
      cfg.getServers = jest.fn(() => []);

      try {
        const response = await makeRequest(
          app,
          port,
          "POST",
          "/api/images/generations",
          { prompt: "test" },
        );
        expect(response.statusCode).toBe(503);
        expect(response.json.error).toMatch(/no image-capable model/i);
      } finally {
        cfg.selectModel = origSelect;
        cfg.getServers = origServers;
      }
    });

    it("sends correct parameters to upstream (prompt, steps, lora)", async () => {
      await makeRequest(app, port, "POST", "/api/images/generations", {
        model: "flux2-dev",
        prompt: "hello",
        steps: 32,
        lora: "cinematic",
        lora_scale: 0.8,
      });
      expect(lastUpstreamBody?.prompt).toBe("hello");
      expect(lastUpstreamBody?.steps).toBe(32);
      expect(lastUpstreamBody?.lora).toBe("cinematic");
      expect(lastUpstreamBody?.lora_scale).toBe(0.8);
    });

    it("resolves assetId references in edits to base64 before proxying", async () => {
      (mediaStore.getMediaAssetForUser as jest.Mock).mockReturnValue({
        diskPath: "/tmp/test.png",
      });
      const fs = require("fs");
      jest.spyOn(fs, "readFileSync").mockReturnValue(Buffer.from("FAKEPNG"));

      await makeRequest(app, port, "POST", "/api/images/edits", {
        model: "flux2-dev",
        prompt: "edit sky",
        images: [{ assetId: "asset-123" }],
        mask: "data:image/png;base64,AAAA",
      });

      expect(lastUpstreamBody?.images).toBeInstanceOf(Array);
      expect(lastUpstreamBody?.images[0]).toBe(Buffer.from("FAKEPNG").toString("base64"));

      (fs.readFileSync as jest.Mock).mockRestore();
    });
  });

  /* ---------------------------------------------------------------- */
  /* GET /api/images                                                   */
  /* ---------------------------------------------------------------- */

  describe("GET /api/images", () => {
    it("returns 401 without auth", async () => {
      const { statusCode } = await makeRequest(app, port, "GET", "/api/images", undefined, "");
      expect(statusCode).toBe(401);
    });

    it("returns empty assets array when no images exist", async () => {
      (mediaStore.listMediaAssetsForUser as jest.Mock).mockReturnValue([]);
      const response = await makeRequest(app, port, "GET", "/api/images");
      expect(response.statusCode).toBe(200);
      expect(response.json.assets).toBeInstanceOf(Array);
      expect(response.json.assets.length).toBe(0);
    });

    it("calls listMediaAssetsForUser with correct kind filter", async () => {
      await makeRequest(app, port, "GET", "/api/images?kind=edited&limit=10");
      expect(mediaStore.listMediaAssetsForUser).toHaveBeenCalledWith(
        "user-1",
        expect.objectContaining({ kind: ["edited"], limit: 10 }),
      );
    });

    it("passes onlyDeleted and returns true total count from countMediaAssetsForUser", async () => {
      (mediaStore.countMediaAssetsForUser as jest.Mock).mockReturnValue(42);
      const response = await makeRequest(app, port, "GET", "/api/images?onlyDeleted=true&limit=12&offset=12");
      expect(response.statusCode).toBe(200);
      expect(response.json.total).toBe(42);
      expect(mediaStore.listMediaAssetsForUser).toHaveBeenCalledWith(
        "user-1",
        expect.objectContaining({ onlyDeleted: true, includeStandaloneUploads: true, limit: 12, offset: 12 }),
      );
    });
  });

  /* ---------------------------------------------------------------- */
  /* POST /api/images/upload                                           */
  /* ---------------------------------------------------------------- */

  describe("POST /upload", () => {
    it("returns 401 without auth", async () => {
      const { statusCode } = await makeRequest(app, port, "POST", "/api/images/upload", { dataUrl: "data:image/png;base64,AAAA" }, "");
      expect(statusCode).toBe(401);
    });

    it("returns 400 when payload is missing or invalid", async () => {
      const missing = await makeRequest(app, port, "POST", "/api/images/upload", {});
      expect(missing.statusCode).toBe(400);
      const bad = await makeRequest(app, port, "POST", "/api/images/upload", { dataUrl: "not-a-data-url" });
      expect(bad.statusCode).toBe(400);
    });

    it("saves uploaded studio images with kind upload and null conversationId", async () => {
      const response = await makeRequest(app, port, "POST", "/api/images/upload", {
        images: [
          {
            dataUrl: `data:image/png;base64,${Buffer.from("PNGDATA").toString("base64")}`,
            name: "photo.png",
            width: 800,
            height: 600,
          },
        ],
      });
      expect(response.statusCode).toBe(200);
      expect(response.json.assets).toHaveLength(1);
      expect(mediaStore.saveMediaAsset).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "user-1",
          conversationId: null,
          kind: "upload",
          mimeType: "image/png",
          width: 800,
          height: 600,
        }),
      );
    });
  });

  /* ---------------------------------------------------------------- */
  /* DELETE /api/images/:assetId                                       */
  /* ---------------------------------------------------------------- */

  describe("DELETE /api/images/:assetId", () => {
    it("returns 401 without auth", async () => {
      const { statusCode } = await makeRequest(app, port, "DELETE", "/api/images/asset-abc", undefined, "");
      expect(statusCode).toBe(401);
    });

    it("deletes an existing asset and returns deleted: true", async () => {
      (mediaStore.deleteMediaAssetForUser as jest.Mock).mockReturnValue(true);
      const response = await makeRequest(app, port, "DELETE", "/api/images/asset-abc");
      expect(response.statusCode).toBe(200);
      expect(response.json.deleted).toBe(true);
      expect(mediaStore.deleteMediaAssetForUser).toHaveBeenCalledWith("asset-abc", "user-1", { purge: false });
    });

    it("returns 404 when the asset does not exist", async () => {
      (mediaStore.deleteMediaAssetForUser as jest.Mock).mockReturnValue(false);
      const response = await makeRequest(app, port, "DELETE", "/api/images/nonexistent");
      expect(response.statusCode).toBe(404);
    });
  });

  /* ---------------------------------------------------------------- */
  /* POST /api/images/bulk-delete                                       */
  /* ---------------------------------------------------------------- */

  describe("POST /api/images/bulk-delete", () => {
    it("returns 401 without auth", async () => {
      const { statusCode } = await makeRequest(app, port, "POST", "/api/images/bulk-delete", { assetIds: ["a"] }, "");
      expect(statusCode).toBe(401);
    });

    it("returns 400 when assetIds is missing", async () => {
      const { statusCode } = await makeRequest(app, port, "POST", "/api/images/bulk-delete", {});
      expect(statusCode).toBe(400);
    });

    it("bulk-deletes assets and returns count", async () => {
      (mediaStore.bulkDeleteMediaAssetsForUser as jest.Mock).mockReturnValue(3);
      const response = await makeRequest(app, port, "POST", "/api/images/bulk-delete", {
        assetIds: ["a1", "a2", "a3"],
      });
      expect(response.statusCode).toBe(200);
      expect(response.json.deleted).toBe(3);
      expect(mediaStore.bulkDeleteMediaAssetsForUser).toHaveBeenCalledWith(
        ["a1", "a2", "a3"],
        "user-1",
        { purge: false },
      );
    });

    it("supports immediate permanent purge on bulk-delete", async () => {
      (mediaStore.bulkDeleteMediaAssetsForUser as jest.Mock).mockReturnValue(2);
      const response = await makeRequest(app, port, "POST", "/api/images/bulk-delete", {
        assetIds: ["a1", "a2"],
        purge: true,
      });
      expect(response.statusCode).toBe(200);
      expect(response.json.deleted).toBe(2);
      expect(mediaStore.bulkDeleteMediaAssetsForUser).toHaveBeenCalledWith(
        ["a1", "a2"],
        "user-1",
        { purge: true },
      );
    });
  });

  /* ---------------------------------------------------------------- */
  /* DELETE /api/images/trash                                          */
  /* ---------------------------------------------------------------- */

  describe("DELETE /api/images/trash", () => {
    it("returns 401 without auth", async () => {
      const { statusCode } = await makeRequest(app, port, "DELETE", "/api/images/trash", undefined, "");
      expect(statusCode).toBe(401);
    });

    it("empties trash for the authenticated user", async () => {
      (mediaStore.emptyTrashForUser as jest.Mock).mockReturnValue(5);
      const response = await makeRequest(app, port, "DELETE", "/api/images/trash");
      expect(response.statusCode).toBe(200);
      expect(response.json.deleted).toBe(5);
      expect(mediaStore.emptyTrashForUser).toHaveBeenCalledWith("user-1");
    });
  });

  /* ---------------------------------------------------------------- */
  /* POST /api/images/restore/:assetId                                  */
  /* ---------------------------------------------------------------- */

  describe("POST /api/images/restore/:assetId", () => {
    it("returns 401 without auth", async () => {
      const { statusCode } = await makeRequest(app, port, "POST", "/api/images/restore/abc", undefined, "");
      expect(statusCode).toBe(401);
    });

    it("restores a soft-deleted asset", async () => {
      (mediaStore.restoreMediaAsset as jest.Mock).mockReturnValue(true);
      const response = await makeRequest(app, port, "POST", "/api/images/restore/abc");
      expect(response.statusCode).toBe(200);
      expect(response.json.restored).toBe(true);
    });

    it("returns 404 when asset not in trash", async () => {
      (mediaStore.restoreMediaAsset as jest.Mock).mockReturnValue(false);
      const response = await makeRequest(app, port, "POST", "/api/images/restore/abc");
      expect(response.statusCode).toBe(404);
    });
  });

  /* ---------------------------------------------------------------- */
  /* Server-side async jobs (/api/images/jobs)                         */
  /* ---------------------------------------------------------------- */

  describe("/api/images/jobs", () => {
    it("returns 401 without auth", async () => {
      const getRes = await makeRequest(app, port, "GET", "/api/images/jobs", undefined, "");
      expect(getRes.statusCode).toBe(401);
      const postRes = await makeRequest(app, port, "POST", "/api/images/jobs", { prompt: "a cat" }, "");
      expect(postRes.statusCode).toBe(401);
    });

    it("starts a multi-image sequential job and saves all outputs asynchronously", async () => {
      const startRes = await makeRequest(app, port, "POST", "/api/images/jobs", {
        kind: "generate",
        model: "flux2-dev",
        prompt: "mountain sunrise",
        negative_prompt: "blurry",
        width: 1024,
        height: 1024,
        count: 2,
        randomize: true,
      });
      expect(startRes.statusCode).toBe(202);
      expect(startRes.json.job.count).toBe(2);

      let finalJob: any = null;
      for (let attempt = 0; attempt < 25; attempt++) {
        await new Promise((r) => setTimeout(r, 25));
        const listRes = await makeRequest(app, port, "GET", "/api/images/jobs");
        finalJob = listRes.json.jobs.find((j: any) => j.jobId === startRes.json.job.jobId);
        if (finalJob?.status === "completed") break;
      }

      expect(finalJob?.status).toBe("completed");
      expect(finalJob?.completedCount).toBe(2);
      expect(finalJob?.assets).toHaveLength(2);
      expect(mediaStore.saveMediaAsset).toHaveBeenCalledTimes(2);
      expect(mediaStore.saveMediaAsset).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({ negative_prompt: "blurry" }),
        }),
      );
    });

    it("allows empty prompt for Magic Eraser jobs and forwards inpaint_mode + shadow flag", async () => {
      const startRes = await makeRequest(app, port, "POST", "/api/images/jobs", {
        kind: "edit",
        model: "flux2-dev",
        prompt: "",
        images: ["data:image/png;base64,iVBORw0KGgo="],
        mask: "data:image/png;base64,iVBORw0KGgo=",
        inpaint_mode: "erase",
        expand_mask_for_shadows: true,
        max_dim: 1280,
        mask_dilate_px: 8,
        mask_feather_px: 16,
        count: 1,
        randomize: true,
      });
      expect(startRes.statusCode).toBe(202);

      let finalJob: any = null;
      for (let attempt = 0; attempt < 25; attempt++) {
        await new Promise((r) => setTimeout(r, 25));
        const listRes = await makeRequest(app, port, "GET", "/api/images/jobs");
        finalJob = listRes.json.jobs.find((j: any) => j.jobId === startRes.json.job.jobId);
        if (finalJob?.status === "completed") break;
      }

      expect(finalJob?.status).toBe("completed");
      expect(lastUpstreamBody.inpaint_mode).toBe("erase");
      expect(lastUpstreamBody.expand_mask_for_shadows).toBe(true);
      expect(lastUpstreamBody.max_dim).toBe(1280);
    });
  });

  describe("GET /api/images/capabilities", () => {
    it("returns 401 without auth", async () => {
      const { statusCode } = await makeRequest(app, port, "GET", "/api/images/capabilities", undefined, "");
      expect(statusCode).toBe(401);
    });

    it("reports image capabilities and unavailable auxiliary vision tools cleanly", async () => {
      const res = await makeRequest(app, port, "GET", "/api/images/capabilities");
      expect(res.statusCode).toBe(200);
      expect(res.json.hasImageModel).toBe(true);
      expect(res.json.magicEraser.available).toBe(true);
      expect(res.json.segment.available).toBe(false);
      expect(typeof res.json.segment.reason).toBe("string");
      expect(res.json.cutout.available).toBe(false);
      expect(typeof res.json.cutout.reason).toBe("string");
    });
  });
});
