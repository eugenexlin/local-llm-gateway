import type { ApiKey } from "../models/ApiKey";

export interface HarnessProfile {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
}

export interface ChatSettings {
  showThinkingBlocks: boolean;
  defaultThinkingCollapsed: boolean;
  displayMode: "markdown" | "monospace";
  thinkingDisplayMode: "markdown" | "monospace";
  profileId: string;
  customInstructions: string;
  includeMemories: boolean;
  includeRecentMemory: boolean;
  /** Legacy field retained for compatibility with older stored settings */
  systemPrompt?: string;
  selectedModel: string;
}

export interface ModelOption {
  name: string;
  displayName?: string;
  supportsVision?: boolean;
}

export interface ChatMessageAttachment {
  assetId: string;
  url: string;
  mimeType: string;
  width?: number | null;
  height?: number | null;
  name?: string;
}

export interface DocumentArtifactSummary {
  id: string;
  conversationId?: string | null;
  turnId?: string | null;
  direction?: "upload" | "generated";
  filename: string;
  mimeType: string;
  format: string;
  sizeBytes: number;
  estimatedTokens: number;
  metadata?: Record<string, unknown>;
  createdAt?: number;
  downloadUrl: string;
  previewText?: string;
}

export interface ToolCallOutput {
  exitCode?: number;
  timedOut?: boolean;
  stdout?: string;
  stderr?: string;
  writtenFiles?: string[];
  warnings?: string[];
}

export interface ToolCallItem {
  id: string;
  name: string;
  arguments?: Record<string, unknown>;
  status?: "running" | "done" | "error";
  ok?: boolean;
  summary?: string;
  output?: ToolCallOutput;
}

export interface SandboxHealthStatus {
  configured: boolean;
  healthy: boolean;
  status: "ok" | "not_configured" | "unreachable" | "worker_image_missing" | "error";
  image?: string;
  active?: number;
  queued?: number;
  maxConcurrent?: number;
  maxQueue?: number;
  error?: string;
}

export interface ReferencedConversationSummary {
  id: string;
  title: string;
  archived?: boolean;
  updatedAt?: number;
  summaryText?: string | null;
}

export interface ConversationSearchHit {
  conversation: ServerConversationSummary;
  matchCount: number;
  bestSeq: number;
  snippet: string;
  matchedInTitle: boolean;
}

export type ChatMessageBlock =
  | {
      type: "thinking";
      id: string;
      content: string;
    }
  | {
      type: "text";
      id: string;
      content: string;
    }
  | {
      type: "tool_group";
      id: string;
      toolCalls: ToolCallItem[];
    };

export interface ChatMessageItem {
  role: "user" | "assistant" | "system";
  content: string;
  thinking?: string;
  blocks?: ChatMessageBlock[];
  timestamp: number;
  turnId?: string;
  streamStartMs?: number;
  promptTokens?: number;
  promptSeconds?: number;
  completionTokens?: number;
  completionSeconds?: number;
  attachments?: ChatMessageAttachment[];
  documents?: DocumentArtifactSummary[];
  artifacts?: DocumentArtifactSummary[];
  referencedChats?: ReferencedConversationSummary[];
  toolCalls?: ToolCallItem[];
}

export interface ServerConversationSummary {
  id: string;
  title: string;
  customTitle: string | null;
  displayTitle: string;
  model: string;
  profileId: string;
  customInstructions?: string | null;
  summaryText?: string | null;
  archived: boolean;
  archivedAt: number | null;
  pinned: boolean;
  turnCount: number;
  estimatedTokens: number;
  lastPromptTokens?: number;
  lastCompletionTokens?: number;
  compactionCount?: number;
  createdAt: number;
  updatedAt: number;
}

export interface Conversation {
  id: string;
  title: string;
  customTitle?: string | null;
  model?: string;
  profileId?: string;
  customInstructions?: string | null;
  summaryText?: string | null;
  archived?: boolean;
  archivedAt?: number | null;
  pinned?: boolean;
  turnCount?: number;
  estimatedTokens?: number;
  lastPromptTokens?: number;
  lastCompletionTokens?: number;
  compactionCount?: number;
  messagesLoaded?: boolean;
  messages: ChatMessageItem[];
  createdAt: number;
  updatedAt: number;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ChatScrollState {
  targetMessageIndex: number;
  previousScrollTop: number;
}

export interface ChatContextType {
  conversations: Record<string, Conversation>;
  activeConversationId: string;
  activeConversation: Conversation | null;
  conversationsLoading: boolean;
  setSelectedApiKeyId: (id: string) => void;
  messages: ChatMessageItem[];
  isLoading: boolean;
  streamingConversationId: string | null;
  activeRequestId: string | null;
  hasFirstToken: boolean;
  error: string | null;
  lastUsage: TokenUsage | null;
  estimatedContextTokens: number;
  maxContextTokens: number;
  apiKeys: ApiKey[];
  apiKeyLoading: boolean;
  selectedKeyId: string;
  inputContent: string;
  setInputContent: (content: string) => void;
  chatSettings: ChatSettings;
  setChatSettings: (settings: Partial<ChatSettings>) => void;
  availableModels: ModelOption[];
  availableProfiles: HarnessProfile[];
  sendMessage: (
    content: string,
    attachments?: ChatMessageItem["attachments"],
    documents?: DocumentArtifactSummary[],
    referencedChats?: ReferencedConversationSummary[],
  ) => void;
  uploadDocumentToConversation: (
    file: File,
    conversationId?: string,
  ) => Promise<DocumentArtifactSummary>;
  generateImageInline: (
    opts: {
      prompt: string;
      conversationId?: string;
      model?: string;
    } & Record<string, unknown>,
  ) => Promise<void>;
  editImageInline: (
    opts: {
      images: any[];
      prompt: string;
      mask?: string;
      conversationId?: string;
    } & Record<string, unknown>,
  ) => Promise<void>;
  attachFileToConversation: (
    file: File,
    conversationId?: string,
  ) => Promise<{
    assetId: string;
    url: string;
    mimeType: string;
    width: number | null;
    height: number | null;
    name?: string;
  }>;
  revertToMessage: (index: number) => void;
  regenerateLastResponse: () => Promise<void>;
  forkConversation: (index: number) => string;
  createConversation: () => void;
  switchConversation: (id: string) => void;
  archiveConversation: (id: string) => void;
  unarchiveConversation: (id: string) => void;
  pinConversation: (id: string, pinned: boolean) => void;
  deleteConversation: (id: string) => void;
  renameConversation: (id: string, title: string) => void;
  refreshConversations: () => Promise<void>;
  compactActiveConversation: () => Promise<{ compacted: boolean; reason?: string } | null>;
  resetActiveContext: () => Promise<boolean>;
  clearHistory: () => void;
  setError: (error: string | null) => void;
  scrollState: ChatScrollState;
  abortCurrentRequest: () => void;
}
