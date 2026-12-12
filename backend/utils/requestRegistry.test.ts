import {
  clearRequestRegistry,
  getRequestOwner,
  isRequestOwnedByUser,
  listActiveRequestsForUser,
  markRequestFinished,
  mintGatewayRequestId,
  pruneExpiredRequests,
  registerRequest,
  resolveRequestForUser,
} from "./requestRegistry";

describe("requestRegistry", () => {
  beforeEach(() => {
    clearRequestRegistry();
  });

  it("mints unique gw- prefixed IDs and enforces per-user ownership isolation", () => {
    const idA = mintGatewayRequestId();
    const idB = mintGatewayRequestId();
    expect(idA.startsWith("gw-")).toBe(true);
    expect(idB.startsWith("gw-")).toBe(true);
    expect(idA).not.toBe(idB);

    registerRequest({
      requestId: idA,
      clientRequestId: "shared-client-id",
      userId: "user-a",
      apiKeyId: "key-a1",
      apiKeyName: "OpenCode",
      source: "api",
      kind: "chat",
      model: "Qwen3.8-Flash-Next",
      serverName: "gin",
    });

    registerRequest({
      requestId: idB,
      clientRequestId: "shared-client-id",
      userId: "user-b",
      apiKeyId: "key-b1",
      apiKeyName: "OtherClient",
      source: "web",
      kind: "image",
      model: "flux2-dev",
      serverName: "gin",
    });

    expect(isRequestOwnedByUser(idA, "user-a")).toBe(true);
    expect(isRequestOwnedByUser(idA, "user-b")).toBe(false);
    expect(isRequestOwnedByUser(idB, "user-b")).toBe(true);
    expect(isRequestOwnedByUser(idB, "user-a")).toBe(false);

    // Identical clientRequestIds never collide across users
    expect(resolveRequestForUser("user-a", "shared-client-id")?.requestId).toBe(
      idA,
    );
    expect(resolveRequestForUser("user-b", "shared-client-id")?.requestId).toBe(
      idB,
    );
    expect(resolveRequestForUser("user-a", idB)).toBeNull();

    expect(listActiveRequestsForUser("user-a")).toHaveLength(1);
    expect(listActiveRequestsForUser("user-b")).toHaveLength(1);
  });

  it("keeps finished entries during grace window and prunes them after expiry", () => {
    const id = mintGatewayRequestId();
    registerRequest({
      requestId: id,
      userId: "user-a",
      source: "web",
      kind: "image",
      model: "flux2-dev",
    });

    markRequestFinished(id);
    expect(getRequestOwner(id)?.finishedAt).not.toBeNull();
    expect(listActiveRequestsForUser("user-a")).toHaveLength(0);

    // Advance past 30s grace window
    pruneExpiredRequests(Date.now() + 60_000);
    expect(getRequestOwner(id)).toBeNull();
  });
});
