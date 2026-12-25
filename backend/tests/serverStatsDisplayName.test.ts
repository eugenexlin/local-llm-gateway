import express from "express";
import http from "http";

const mockServers = [
  {
    name: "Local",
    baseUrl: null,
    models: [
      {
        name: "Qwen3.6-27B-FP8",
        displayName: "27B FP8",
        url: "http://localhost:8080/v1",
      },
    ],
  },
];

jest.mock("../config", () => ({
  getServers: jest.fn(() => mockServers),
}));

jest.mock("../utils/serverHealth", () => ({
  getModelInfo: jest.fn(() => ({
    "Qwen3.6-27B-FP8": {
      id: "Qwen3.6-27B-FP8",
      configuredName: "Qwen3.6-27B-FP8",
      contextLength: 131072,
      type: "chat",
    },
  })),
  getServerHealth: jest.fn(() => []),
}));

jest.mock("../utils/systemMetrics", () => ({
  getServerStats: jest.fn(),
  getStatsHistory: jest.fn(() => []),
  updateGpuRanges: jest.fn(),
  getRemoteStatsHistory: jest.fn(() => []),
}));

jest.mock("../utils/proxy-util", () => ({
  activeRequests: new Map(),
}));

jest.mock("../middleware/auth", () => ({
  requireAuth: (_req: any, _res: any, next: any) => next(),
}));

import serverStatsRouter from "../routes/serverStats";

describe("server config displayName response", () => {
  let server: http.Server;
  let baseUrl: string;

  beforeAll((done) => {
    const app = express();
    app.use(serverStatsRouter);
    server = app.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        done(new Error("Expected a TCP server address"));
        return;
      }
      baseUrl = `http://127.0.0.1:${address.port}`;
      done();
    });
  });

  afterAll((done) => {
    server.close(done);
  });

  it("exposes displayName without replacing the canonical name", async () => {
    const response = await fetch(`${baseUrl}/config`);
    expect(response.status).toBe(200);
    const body: any = await response.json();

    expect(body[0].models[0]).toMatchObject({
      name: "Qwen3.6-27B-FP8",
      displayName: "27B FP8",
      url: "http://localhost:8080/v1",
      type: "chat",
      contextLength: 131072,
    });
  });
});
