describe("SERVERS displayName metadata", () => {
  const originalServers = process.env.SERVERS;

  afterEach(() => {
    if (originalServers === undefined) {
      delete process.env.SERVERS;
    } else {
      process.env.SERVERS = originalServers;
    }
    jest.resetModules();
  });

  const loadConfig = (servers: unknown) => {
    process.env.SERVERS = JSON.stringify(servers);
    jest.resetModules();
    return require("../config") as typeof import("../config");
  };

  it("preserves displayName while routing by the canonical model name", () => {
    const config = loadConfig([
      {
        name: "Local",
        models: [
          {
            name: "Qwen3.6-27B-FP8",
            displayName: "27B FP8",
            url: "http://localhost:8080/v1",
          },
          {
            name: "Qwen3.6-27B-Q4",
            displayName: "27B Q4",
            url: "http://localhost:8081/v1",
          },
        ],
      },
    ]);

    expect(config.getServers()[0].models).toEqual([
      {
        name: "Qwen3.6-27B-FP8",
        displayName: "27B FP8",
        url: "http://localhost:8080/v1",
      },
      {
        name: "Qwen3.6-27B-Q4",
        displayName: "27B Q4",
        url: "http://localhost:8081/v1",
      },
    ]);
    expect(config.selectModel("Qwen3.6-27B-FP8")?.model.displayName).toBe("27B FP8");
    expect(config.selectModel("27B FP8")).toBeNull();
  });

  it("leaves displayName absent for existing configurations", () => {
    const config = loadConfig([
      {
        name: "Local",
        models: [{ name: "llama3", url: "http://localhost:8080/v1" }],
      },
    ]);

    expect(config.getServers()[0].models[0]).toEqual({
      name: "llama3",
      url: "http://localhost:8080/v1",
    });
    expect(config.selectModel("llama3")?.model.displayName).toBeUndefined();
  });
});
