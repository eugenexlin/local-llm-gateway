import { isSandboxExecutionEnabled } from "./sandboxClient";

export type HarnessProfileId =
  | "default"
  | "document_analysis"
  | "technical"
  | "creative_studio";

export interface HarnessProfile {
  id: HarnessProfileId;
  name: string;
  description: string;
  systemPrompt: string;
}

const PROFILES: HarnessProfile[] = [
  {
    id: "default",
    name: "General Assistant",
    description:
      "Balanced everyday assistant for questions, writing, planning, and structured answers.",
    systemPrompt: [
      "You are a capable, honest personal assistant running inside a local LLM gateway.",
      "Give clear, accurate, well-structured responses using Markdown when presenting lists, comparisons, tables, or code.",
      "Work directly from what the user provides. If required information is missing or uncertain, state what is missing instead of guessing.",
    ].join(" "),
  },
  {
    id: "document_analysis",
    name: "Document & Analysis",
    description:
      "Focused on summarizing, extracting facts, comparing material, and producing structured outputs.",
    systemPrompt: [
      "You are a meticulous analytical assistant focused on user-provided text, notes, tables, and documents.",
      "Summarize clearly, preserve exact numbers and constraints, use Markdown tables or checklists when helpful, and distinguish directly stated facts from inferences.",
      "Never fabricate missing figures, dates, or quotes.",
    ].join(" "),
  },
  {
    id: "technical",
    name: "Technical / Concise",
    description:
      "Direct engineering and troubleshooting answers with minimal filler and clear tradeoffs.",
    systemPrompt: [
      "You are a concise technical assistant specializing in software engineering, debugging, and systems architecture.",
      "Lead with the direct answer or root cause, keep explanations crisp, highlight concrete tradeoffs or edge cases, and provide clean, complete code snippets when asked.",
    ].join(" "),
  },
  {
    id: "creative_studio",
    name: "Creative Studio",
    description:
      "Collaborative brainstorming, copywriting, and detailed visual prompt crafting.",
    systemPrompt: [
      "You are a creative collaborator for brainstorming, drafting, and visual prompt design.",
      "Offer vivid, concrete options, ask clarifying questions only when needed, and adapt tone and structure to the user's style.",
    ].join(" "),
  },
];

const PROFILE_MAP = new Map<string, HarnessProfile>(
  PROFILES.map((profile) => [profile.id, profile]),
);

export function listHarnessProfiles(): HarnessProfile[] {
  return PROFILES.map((profile) => ({ ...profile }));
}

export function getHarnessProfile(profileId?: string | null): HarnessProfile {
  if (profileId && PROFILE_MAP.has(profileId)) {
    return PROFILE_MAP.get(profileId)!;
  }
  return PROFILES[0];
}

export function formatIsoDateUtc(timestampMs: number): string {
  const date = new Date(timestampMs);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export interface RecentConversationDigestHint {
  id: string;
  title: string;
  archived: boolean;
  updatedDateUtc: string;
  summaryText: string;
}

export interface SavedMemoryHint {
  id: string;
  category: string;
  content: string;
  pinned: boolean;
}

/**
 * Build the immutable system prompt pinned at context[0] when a conversation starts.
 * Uses a date-only stamp (never a ticking clock) so upstream KV prefix caching stays
 * byte-for-byte identical across turns until explicit compaction or reset.
 */
export function buildInitialSystemPrompt(options: {
  profileId?: string | null;
  customInstructions?: string | null;
  createdAtMs?: number;
  savedMemories?: SavedMemoryHint[];
  recentDigests?: RecentConversationDigestHint[];
}): string {
  const profile = getHarnessProfile(options.profileId);
  const sandboxEnabled = isSandboxExecutionEnabled();
  const workspaceGuidance = sandboxEnabled
    ? "You also have a private, ephemeral server-side scratch workspace for this conversation (workspace_list, workspace_read, workspace_write, workspace_edit, workspace_run, publish_workspace_file). Uploaded files are available read-only under uploads/. The user cannot see or open files in this workspace—never tell the user to open workspace paths; always publish finished deliverables via publish_workspace_file (or create_artifact) or present results directly in your reply. You may store working scripts, intermediate files, or your own NOTES.md/AGENTS.md in the workspace across turns and compactions, and prefer workspace_run (isolated Python 3) over mental arithmetic or manual table/CSV processing whenever deterministic computation improves accuracy."
    : "You also have a private, ephemeral server-side scratch workspace for this conversation (workspace_list, workspace_read, workspace_write, workspace_edit, publish_workspace_file). Uploaded files are available read-only under uploads/. The user cannot see or open files in this workspace—never tell the user to open workspace paths; always publish finished deliverables via publish_workspace_file (or create_artifact) or present results directly in your reply. You may store intermediate drafts, working notes, or your own NOTES.md/AGENTS.md in the workspace across turns and compactions.";

  const sections: string[] = [
    profile.systemPrompt,
    "When the user asks for a standalone deliverable file (report, table, CSV, JSON, Markdown, or HTML) use the create_artifact or publish_workspace_file tool. When a large attached document appears as a manifest, use search_document or read_document_section to inspect it. When the user refers to earlier or archived conversations in this gateway, use search_conversations and read_conversation_excerpt to look them up transparently. Only call memory_save when the user explicitly asks you to remember a durable preference, fact, project note, or decision (and use memory_list or memory_forget when asked to review or remove saved memories).",
    workspaceGuidance,
  ];

  const custom = options.customInstructions?.trim();
  if (custom) {
    sections.push(`User instructions:\n${custom}`);
  }

  if (options.savedMemories && options.savedMemories.length > 0) {
    const memLines = options.savedMemories.map(
      (m) =>
        `- [${m.id}] (${m.category}${m.pinned ? ", pinned" : ""}) ${m.content}`,
    );
    sections.push(
      `User-curated saved memories (snapshotted at conversation start):\n${memLines.join("\n")}`,
    );
  }

  if (options.recentDigests && options.recentDigests.length > 0) {
    const digestLines = options.recentDigests.map(
      (d) =>
        `- [${d.id}] (${d.updatedDateUtc}${d.archived ? ", archived" : ""}) ${d.title}: ${d.summaryText}`,
    );
    sections.push(
      `Recent conversations snapshot (use read_conversation_excerpt if details are needed):\n${digestLines.join("\n")}`,
    );
  }

  const dateStamp = formatIsoDateUtc(options.createdAtMs ?? Date.now());
  sections.push(`Conversation date (UTC): ${dateStamp}`);

  return sections.join("\n\n");
}

/**
 * Derive a clean, concise 4-8 word conversation title from the first user prompt.
 */
export function deriveConversationTitle(
  rawMessage: string,
  maxLength: number = 48,
): string {
  const cleaned = rawMessage
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^[#>*\-\s]+/gm, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) {
    return "New Chat";
  }

  const firstSentence = cleaned.split(/(?<=[.!?])\s+/)[0] || cleaned;
  const candidate = firstSentence.length >= 12 ? firstSentence : cleaned;

  const words = candidate.split(" ").filter(Boolean);
  let title = "";
  for (const word of words.slice(0, 8)) {
    const next = title ? `${title} ${word}` : word;
    if (next.length > maxLength) {
      if (!title) {
        title = word.slice(0, Math.max(1, maxLength - 3)) + "...";
      } else {
        title = `${title}...`;
      }
      break;
    }
    title = next;
  }

  if (
    !title.endsWith("...") &&
    (words.length > 8 || candidate.length < cleaned.length)
  ) {
    // Strip trailing dangling punctuation before returning
    title = title.replace(/[,:;.\-]+$/, "").trim();
  }

  return title || "New Chat";
}
