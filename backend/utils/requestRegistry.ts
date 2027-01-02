import * as crypto from "crypto";

export type RequestSource = "api" | "web";
export type RequestKind = "chat" | "image" | "video" | "other";

export interface TrackedRequestOwnership {
  requestId: string;
  clientRequestId: string | null;
  userId: string | null;
  apiKeyId: string | null;
  apiKeyName: string | null;
  source: RequestSource;
  kind: RequestKind;
  model: string;
  serverName: string;
  startedAt: number;
  finishedAt: number | null;
}

export interface RegisterRequestInput {
  requestId?: string;
  clientRequestId?: string | null;
  userId?: string | null;
  apiKeyId?: string | null;
  apiKeyName?: string | null;
  source: RequestSource;
  kind: RequestKind;
  model: string;
  serverName?: string;
}

const FINISHED_GRACE_MS = 30_000;
const MAX_ACTIVE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours safety cap
const MAX_CLIENT_ID_LEN = 128;

const requestsById = new Map<string, TrackedRequestOwnership>();
const clientKeyToRequestId = new Map<string, string>();

function makeClientLookupKey(userId: string, clientRequestId: string): string {
  return `${userId}\0${clientRequestId}`;
}

export function sanitizeClientRequestId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_CLIENT_ID_LEN) return null;
  // Disallow control chars / whitespace
  if (/[\s\x00-\x1f\x7f]/.test(trimmed)) return null;
  return trimmed;
}

export function mintGatewayRequestId(): string {
  return `gw-${crypto.randomUUID()}`;
}

export function pruneExpiredRequests(nowMs = Date.now()): void {
  for (const [id, entry] of requestsById.entries()) {
    const expiredFinished =
      entry.finishedAt !== null && nowMs - entry.finishedAt > FINISHED_GRACE_MS;
    const expiredActive =
      entry.finishedAt === null && nowMs - entry.startedAt > MAX_ACTIVE_TTL_MS;

    if (expiredFinished || expiredActive) {
      requestsById.delete(id);
      if (entry.userId && entry.clientRequestId) {
        const key = makeClientLookupKey(entry.userId, entry.clientRequestId);
        if (clientKeyToRequestId.get(key) === id) {
          clientKeyToRequestId.delete(key);
        }
      }
    }
  }
}

export function registerRequest(
  input: RegisterRequestInput,
): TrackedRequestOwnership {
  pruneExpiredRequests();

  const requestId = input.requestId || mintGatewayRequestId();
  const clientRequestId = sanitizeClientRequestId(input.clientRequestId);
  const entry: TrackedRequestOwnership = {
    requestId,
    clientRequestId,
    userId: input.userId ?? null,
    apiKeyId: input.apiKeyId ?? null,
    apiKeyName: input.apiKeyName ?? null,
    source: input.source,
    kind: input.kind,
    model: input.model,
    serverName: input.serverName || "",
    startedAt: Date.now(),
    finishedAt: null,
  };

  requestsById.set(requestId, entry);
  if (entry.userId && entry.clientRequestId) {
    clientKeyToRequestId.set(
      makeClientLookupKey(entry.userId, entry.clientRequestId),
      requestId,
    );
  }

  return entry;
}

export function markRequestFinished(requestId: string): void {
  const entry = requestsById.get(requestId);
  if (entry && entry.finishedAt === null) {
    entry.finishedAt = Date.now();
  }
}

export function getRequestOwner(
  requestId: string,
): TrackedRequestOwnership | null {
  pruneExpiredRequests();
  return requestsById.get(requestId) ?? null;
}

export function isRequestOwnedByUser(
  requestId: string,
  userId: string | null | undefined,
): boolean {
  if (!userId) return false;
  const entry = getRequestOwner(requestId);
  return Boolean(entry && entry.userId === userId);
}

export function resolveRequestForUser(
  userId: string | null | undefined,
  idOrClientId: string,
): TrackedRequestOwnership | null {
  if (!userId || !idOrClientId) return null;
  pruneExpiredRequests();

  const direct = requestsById.get(idOrClientId);
  if (direct && direct.userId === userId) {
    return direct;
  }

  const mappedId = clientKeyToRequestId.get(
    makeClientLookupKey(userId, idOrClientId),
  );
  if (mappedId) {
    const mapped = requestsById.get(mappedId);
    if (mapped && mapped.userId === userId) {
      return mapped;
    }
  }

  return null;
}

export function listActiveRequestsForUser(
  userId: string,
): TrackedRequestOwnership[] {
  pruneExpiredRequests();
  const results: TrackedRequestOwnership[] = [];
  for (const entry of requestsById.values()) {
    if (entry.userId === userId && entry.finishedAt === null) {
      results.push(entry);
    }
  }
  return results;
}

export function clearRequestRegistry(): void {
  requestsById.clear();
  clientKeyToRequestId.clear();
}
