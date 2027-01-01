import type {
  ChatMessageItem,
  ConversationSearchHit,
  DocumentArtifactSummary,
  HarnessProfile,
  SandboxHealthStatus,
  ServerConversationSummary,
  TokenUsage,
  ToolCallItem,
} from "../types/chat";

export interface ConversationDetailResponse {
  conversation: ServerConversationSummary;
  messages: ChatMessageItem[];
}

export interface ChatTurnRequest {
  key_id: string;
  conversationId?: string;
  model: string;
  message: string;
  profileId?: string;
  customInstructions?: string | null;
  includeMemories?: boolean;
  includeRecentMemory?: boolean;
  attachments?: ChatMessageItem["attachments"];
  documentIds?: string[];
  referencedConversationIds?: string[];
}

export interface ChatTurnCallbacks {
  onTurnStart?: (payload: {
    conversationId: string;
    turnId: string;
    requestId: string;
    conversation: ServerConversationSummary;
  }) => void;
  onStatus?: (payload: { stage: string }) => void;
  onThinking?: (delta: string) => void;
  onToken?: (delta: string) => void;
  onToolCall?: (payload: ToolCallItem) => void;
  onToolResult?: (payload: {
    id: string;
    name: string;
    ok: boolean;
    summary: string;
    output?: ToolCallItem["output"];
  }) => void;
  onArtifact?: (payload: { artifact: DocumentArtifactSummary }) => void;
  onImageArtifact?: (payload: {
    image: {
      assetId: string;
      url: string;
      mimeType: string;
      width?: number | null;
      height?: number | null;
    };
  }) => void;
  onSystemNotice?: (payload: { message: ChatMessageItem }) => void;
  onMetrics?: (payload: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    promptSeconds?: number;
    completionSeconds?: number;
    contextTokens?: number;
  }) => void;
  onDone?: (payload: {
    conversation: ServerConversationSummary;
    turnId: string;
    userMessage?: ChatMessageItem;
    assistantMessage?: ChatMessageItem;
    usage?: TokenUsage;
  }) => void;
  onError?: (payload: { message: string; code?: string }) => void;
}

export async function fetchChatProfiles(): Promise<HarnessProfile[]> {
  const res = await fetch("/api/chat/profiles", {
    credentials: "include",
    cache: "no-store",
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { profiles?: HarnessProfile[] };
  return Array.isArray(data.profiles) ? data.profiles : [];
}

export async function fetchSandboxStatus(): Promise<SandboxHealthStatus> {
  try {
    const res = await fetch("/api/chat/sandbox-status", {
      credentials: "include",
      cache: "no-store",
    });
    if (!res.ok) {
      return {
        configured: false,
        healthy: false,
        status: "error",
        error: `HTTP ${res.status}`,
      };
    }
    return (await res.json()) as SandboxHealthStatus;
  } catch (err: any) {
    return {
      configured: false,
      healthy: false,
      status: "unreachable",
      error: err?.message || "Failed to reach gateway",
    };
  }
}

export async function listServerConversations(): Promise<
  ServerConversationSummary[]
> {
  const res = await fetch("/api/conversations?filter=all", {
    credentials: "include",
    cache: "no-store",
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    conversations?: ServerConversationSummary[];
  };
  return data.conversations || [];
}

export async function searchServerConversations(
  query: string,
  options: {
    filter?: "active" | "archived" | "all";
    excludeId?: string;
    limit?: number;
  } = {},
): Promise<ConversationSearchHit[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const params = new URLSearchParams({
    q: trimmed,
    filter: options.filter || "all",
  });
  if (options.excludeId) params.set("excludeId", options.excludeId);
  if (options.limit) params.set("limit", String(options.limit));

  const res = await fetch(`/api/conversations/search?${params.toString()}`, {
    credentials: "include",
    cache: "no-store",
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { results?: ConversationSearchHit[] };
  return Array.isArray(data.results) ? data.results : [];
}

export async function fetchConversationDetail(
  id: string,
): Promise<ConversationDetailResponse | null> {
  const res = await fetch(
    `/api/conversations/${encodeURIComponent(id)}?limit=500`,
    { credentials: "include", cache: "no-store" },
  );
  if (!res.ok) return null;
  return (await res.json()) as ConversationDetailResponse;
}

export async function createServerConversation(input: {
  title?: string;
  model?: string;
  profileId?: string;
  customInstructions?: string | null;
}): Promise<ServerConversationSummary> {
  const res = await fetch("/api/conversations", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    throw new Error(`Failed to create conversation (HTTP ${res.status})`);
  }
  return (await res.json()) as ServerConversationSummary;
}

export async function patchServerConversation(
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await fetch(`/api/conversations/${encodeURIComponent(id)}`, {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export async function deleteServerConversation(
  id: string,
  selectedKeyId?: string,
): Promise<void> {
  const purgeParams = selectedKeyId
    ? `?purgeCache=true&keyId=${encodeURIComponent(selectedKeyId)}`
    : "";
  await fetch(`/api/conversations/${encodeURIComponent(id)}${purgeParams}`, {
    method: "DELETE",
    credentials: "include",
  });
}

export async function forkServerConversation(
  sourceId: string,
  index: number,
): Promise<ConversationDetailResponse | null> {
  const res = await fetch(
    `/api/conversations/${encodeURIComponent(sourceId)}/fork`,
    {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ index }),
    },
  );
  return res.ok ? ((await res.json()) as ConversationDetailResponse) : null;
}

export async function revertServerConversation(
  id: string,
  index: number,
): Promise<ConversationDetailResponse | null> {
  const res = await fetch(
    `/api/conversations/${encodeURIComponent(id)}/revert`,
    {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ index }),
    },
  );
  return res.ok ? ((await res.json()) as ConversationDetailResponse) : null;
}

export async function compactServerConversation(
  id: string,
  keyId?: string,
): Promise<{
  compacted: boolean;
  reason?: string;
  detail?: ConversationDetailResponse | null;
} | null> {
  const res = await fetch(
    `/api/conversations/${encodeURIComponent(id)}/compact`,
    {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(keyId ? { keyId } : {}),
    },
  );
  return res.ok ? ((await res.json()) as any) : null;
}

export async function resetServerConversationContext(
  id: string,
  keyId?: string,
): Promise<{
  reset: boolean;
  detail?: ConversationDetailResponse | null;
} | null> {
  const res = await fetch(
    `/api/conversations/${encodeURIComponent(id)}/reset-context`,
    {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(keyId ? { keyId } : {}),
    },
  );
  return res.ok ? ((await res.json()) as any) : null;
}

export async function importServerConversations(
  conversations: unknown[],
): Promise<boolean> {
  const res = await fetch("/api/conversations/import", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ conversations }),
  });
  return res.ok;
}

/**
 * Stream a server-managed harness turn over typed SSE from `POST /api/chat/turns`.
 */
export async function streamChatTurn(
  req: ChatTurnRequest,
  options: {
    clientRequestId: string;
    signal: AbortSignal;
    callbacks: ChatTurnCallbacks;
  },
): Promise<void> {
  const response = await fetch("/api/chat/turns", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Request-ID": options.clientRequestId,
    },
    credentials: "include",
    body: JSON.stringify(req),
    signal: options.signal,
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(
      errorData.error?.message ||
        errorData.message ||
        errorData.error ||
        `Request failed: ${response.status}`,
    );
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("Streaming not supported");
  }

  const decoder = new TextDecoder();
  let buffer = "";

  const dispatchBlock = (rawBlock: string) => {
    const lines = rawBlock.split(/\r?\n/);
    let eventName = "message";
    const dataLines: string[] = [];

    for (const line of lines) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) return;
    const rawData = dataLines.join("\n");
    if (!rawData) return;

    let payload: any;
    try {
      payload = JSON.parse(rawData);
    } catch {
      return;
    }

    const { callbacks } = options;
    switch (eventName) {
      case "turn_start":
        callbacks.onTurnStart?.(payload);
        break;
      case "status":
        callbacks.onStatus?.(payload);
        break;
      case "thinking":
        if (typeof payload.delta === "string") {
          callbacks.onThinking?.(payload.delta);
        }
        break;
      case "token":
        if (typeof payload.delta === "string") {
          callbacks.onToken?.(payload.delta);
        }
        break;
      case "tool_call":
        callbacks.onToolCall?.({
          id: payload.id,
          name: payload.name,
          arguments: payload.arguments,
          status: "running",
        });
        break;
      case "tool_result":
        callbacks.onToolResult?.(payload);
        break;
      case "artifact":
        if (payload.artifact) {
          callbacks.onArtifact?.(payload);
        }
        break;
      case "image_artifact":
        if (payload.image) {
          callbacks.onImageArtifact?.(payload);
        }
        break;
      case "system_notice":
        if (payload.message) {
          callbacks.onSystemNotice?.(payload);
        }
        break;
      case "metrics":
        callbacks.onMetrics?.(payload);
        break;
      case "done":
        callbacks.onDone?.(payload);
        break;
      case "error":
        callbacks.onError?.(payload);
        break;
      default:
        break;
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || "";

      for (const block of blocks) {
        if (block.trim()) {
          dispatchBlock(block);
        }
      }
    }

    if (buffer.trim()) {
      dispatchBlock(buffer);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // already released
    }
  }
}

export async function uploadDocumentFile(
  file: File,
  conversationId?: string,
): Promise<DocumentArtifactSummary> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });

  const res = await fetch("/api/documents/upload", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      filename: file.name,
      mimeType: file.type || undefined,
      ...(conversationId ? { conversationId } : {}),
      data: dataUrl,
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Document upload failed (${res.status})`);
  }
  return (await res.json()) as DocumentArtifactSummary;
}

export async function exportContentAsFile(options: {
  content: string;
  format: "md" | "txt" | "csv" | "json" | "html" | "docx" | "pdf" | "xlsx";
  filename?: string;
}): Promise<void> {
  const res = await fetch("/api/documents/export", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(options),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new Error(errBody.error || `Export failed (${res.status})`);
  }

  const blob = await res.blob();
  const disposition = res.headers.get("Content-Disposition") || "";
  const match = disposition.match(/filename="([^"]+)"/i);
  const downloadName =
    match?.[1] || `${options.filename || "assistant-export"}.${options.format}`;

  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = downloadName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);
}
