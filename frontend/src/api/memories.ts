export type MemoryCategory = "preference" | "fact" | "project" | "decision";

export interface UserMemoryRecord {
  id: string;
  userId: string;
  category: MemoryCategory;
  content: string;
  pinned: boolean;
  sourceConversationId: string | null;
  sourceConversationTitle: string | null;
  createdAt: number;
  updatedAt: number;
}

export async function fetchMemories(options?: {
  category?: MemoryCategory;
  q?: string;
}): Promise<UserMemoryRecord[]> {
  const params = new URLSearchParams();
  if (options?.category) params.set("category", options.category);
  if (options?.q?.trim()) params.set("q", options.q.trim());
  const qs = params.toString();
  const res = await fetch(`/api/memories${qs ? `?${qs}` : ""}`, {
    credentials: "include",
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Failed to load memories (${res.status})`);
  const data = (await res.json()) as { memories?: UserMemoryRecord[] };
  return Array.isArray(data.memories) ? data.memories : [];
}

export async function createMemory(input: {
  content: string;
  category?: MemoryCategory;
  pinned?: boolean;
  sourceConversationId?: string | null;
}): Promise<UserMemoryRecord> {
  const res = await fetch("/api/memories", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Failed to save memory (${res.status})`);
  }
  return (await res.json()) as UserMemoryRecord;
}

export async function updateMemory(
  id: string,
  patch: {
    content?: string;
    category?: MemoryCategory;
    pinned?: boolean;
  },
): Promise<UserMemoryRecord> {
  const res = await fetch(`/api/memories/${encodeURIComponent(id)}`, {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Failed to update memory (${res.status})`);
  }
  return (await res.json()) as UserMemoryRecord;
}

export async function deleteMemory(id: string): Promise<void> {
  const res = await fetch(`/api/memories/${encodeURIComponent(id)}`, {
    method: "DELETE",
    credentials: "include",
  });
  if (!res.ok) {
    throw new Error(`Failed to delete memory (${res.status})`);
  }
}
