import { ServerConfig } from "../config";
import {
  parseVirtualModelAlias,
  resolveVirtualModelRoute,
} from "../utils/loraModelAlias";

const servers: ServerConfig[] = [
  {
    name: "Local",
    baseUrl: null,
    models: [
      { name: "qwen3.5-next", url: "http://localhost:8080/v1" },
      { name: "custom@exact", url: "http://localhost:8081/v1" },
    ],
  },
];

const selectFn = (modelName: string) => {
  for (const server of servers) {
    for (const model of server.models) {
      if (model.name === modelName) return { server, model };
    }
  }
  return null;
};

describe("Virtual Model LoRA Alias Routing", () => {
  it("parses single and stacked model@lora_spec aliases", () => {
    expect(parseVirtualModelAlias("qwen3.5-next@ara_v1")).toEqual({
      baseModel: "qwen3.5-next",
      loraSpec: "ara_v1",
      isAlias: true,
    });
    expect(
      parseVirtualModelAlias("qwen3.5-next@ara_v1:1.0,anti_slop:0.5"),
    ).toEqual({
      baseModel: "qwen3.5-next",
      loraSpec: "ara_v1:1.0,anti_slop:0.5",
      isAlias: true,
    });
  });

  it("rejects malformed or header-injecting aliases", () => {
    expect(parseVirtualModelAlias("qwen3.5-next").isAlias).toBe(false);
    expect(parseVirtualModelAlias("@ara_v1").isAlias).toBe(false);
    expect(parseVirtualModelAlias("qwen3.5-next@").isAlias).toBe(false);
    expect(parseVirtualModelAlias("qwen3.5-next@ara\r\nX-Evil: 1").isAlias).toBe(
      false,
    );
  });

  it("prefers exact configured model match over @ alias splitting", () => {
    const res = resolveVirtualModelRoute(
      "custom@exact",
      { model: "custom@exact", messages: [] },
      {},
      selectFn,
    );
    expect(res).not.toBeNull();
    expect(res?.match.model.name).toBe("custom@exact");
    expect(res?.loraSpec).toBeNull();
    expect(res?.upstreamHeaders["x-lora"]).toBeUndefined();
    expect(res?.upstreamBody.model).toBe("custom@exact");
  });

  it("rewrites upstream body.model to base model and injects x-lora header", () => {
    const origBody = { model: "qwen3.5-next@ara_v1:0.8,anti_slop:0.4", messages: [] };
    const res = resolveVirtualModelRoute(
      origBody.model,
      origBody,
      { "content-type": "application/json" },
      selectFn,
    );
    expect(res).not.toBeNull();
    expect(res?.match.model.name).toBe("qwen3.5-next");
    expect(res?.upstreamModel).toBe("qwen3.5-next");
    expect(res?.loggedModel).toBe("qwen3.5-next@ara_v1:0.8,anti_slop:0.4");
    expect(res?.loraSpec).toBe("ara_v1:0.8,anti_slop:0.4");
    expect(res?.upstreamBody.model).toBe("qwen3.5-next");
    expect(res?.upstreamHeaders["x-lora"]).toBe("ara_v1:0.8,anti_slop:0.4");
    // Does not mutate caller's original object
    expect(origBody.model).toBe("qwen3.5-next@ara_v1:0.8,anti_slop:0.4");
  });

  it("preserves caller's explicit X-LoRA header if already provided", () => {
    const res = resolveVirtualModelRoute(
      "qwen3.5-next@ara_v1",
      { model: "qwen3.5-next@ara_v1", messages: [] },
      { "x-lora": "none" },
      selectFn,
    );
    expect(res).not.toBeNull();
    expect(res?.upstreamHeaders["x-lora"]).toBe("none");
    expect(res?.upstreamBody.model).toBe("qwen3.5-next");
  });

  it("returns null when base model does not exist", () => {
    const res = resolveVirtualModelRoute(
      "nonexistent@ara_v1",
      { model: "nonexistent@ara_v1", messages: [] },
      {},
      selectFn,
    );
    expect(res).toBeNull();
  });
});
