import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  ReactNode,
  useRef,
  useMemo,
} from "react";
import { useAuth } from "./AuthContext";
import { useAPIKeys } from "./APIKeyContext";
import { LEGACY_DEFAULT_SYSTEM_PROMPT } from "../utils/constants";
import { getItem, setItem } from "../utils/storage";
import {
  appendTextBlockDelta,
  appendThinkingBlockDelta,
  appendToolCallBlock,
  updateToolResultInBlocks,
} from "../utils/messageBlocks";
import {
  compactServerConversation,
  createServerConversation,
  deleteServerConversation,
  fetchChatProfiles,
  fetchConversationDetail,
  forkServerConversation,
  importServerConversations,
  listServerConversations,
  patchServerConversation,
  resetServerConversationContext,
  revertServerConversation,
  streamChatTurn,
  uploadDocumentFile,
} from "../api/chatTurns";
import type {
  ChatContextType,
  ChatMessageItem,
  ChatScrollState,
  ChatSettings,
  Conversation,
  DocumentArtifactSummary,
  HarnessProfile,
  ModelOption,
  ReferencedConversationSummary,
  ServerConversationSummary,
  TokenUsage,
  ToolCallItem,
} from "../types/chat";

export type {
  ChatContextType,
  ChatMessageItem,
  ChatScrollState,
  ChatSettings,
  Conversation,
  HarnessProfile,
  ModelOption,
  TokenUsage,
};

const STORAGE_CONVERSATIONS_KEY = "llm_conversations";
const STORAGE_MIGRATED_KEY = "llm_conversations_migrated_v1";
const STORAGE_ACTIVE_KEY_KEY = "llm_active_conversation_id";
const STORAGE_SETTINGS_KEY = "llm_chat_settings";

const ChatContext = createContext<ChatContextType | null>(null);

function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
}

function createClientRequestId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `web-${crypto.randomUUID()}`;
  }
  return `web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function summaryToConversation(
  s: ServerConversationSummary,
  existing?: Conversation,
): Conversation {
  return {
    id: s.id,
    title: s.displayTitle || s.title || "New Chat",
    customTitle: s.customTitle,
    model: s.model,
    profileId: s.profileId,
    customInstructions: s.customInstructions ?? null,
    summaryText: s.summaryText ?? null,
    archived: s.archived,
    archivedAt: s.archivedAt,
    pinned: s.pinned,
    turnCount: s.turnCount,
    estimatedTokens: s.estimatedTokens,
    lastPromptTokens: s.lastPromptTokens ?? 0,
    lastCompletionTokens: s.lastCompletionTokens ?? 0,
    compactionCount: s.compactionCount ?? 0,
    messagesLoaded: existing?.messagesLoaded ?? false,
    messages: existing?.messages ?? [],
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
}

function loadInitialSettings(userId: string | null): ChatSettings {
  const defaults: ChatSettings = {
    showThinkingBlocks: true,
    defaultThinkingCollapsed: false,
    displayMode: "markdown",
    thinkingDisplayMode: "monospace",
    profileId: "default",
    customInstructions: "",
    includeMemories: true,
    includeRecentMemory: false,
    selectedModel: "default",
  };
  if (!userId) return defaults;

  try {
    const stored = getItem(userId, STORAGE_SETTINGS_KEY);
    if (!stored) return defaults;
    const parsed = JSON.parse(stored);

    // Migrate non-default legacy systemPrompt into customInstructions cleanly
    let customInstructions =
      typeof parsed.customInstructions === "string"
        ? parsed.customInstructions
        : "";
    if (
      !customInstructions &&
      typeof parsed.systemPrompt === "string" &&
      parsed.systemPrompt.trim() &&
      parsed.systemPrompt.trim() !== LEGACY_DEFAULT_SYSTEM_PROMPT
    ) {
      customInstructions = parsed.systemPrompt.trim();
    }

    return {
      showThinkingBlocks: parsed.showThinkingBlocks ?? true,
      defaultThinkingCollapsed: parsed.defaultThinkingCollapsed ?? false,
      displayMode: parsed.displayMode ?? "markdown",
      thinkingDisplayMode: parsed.thinkingDisplayMode ?? "monospace",
      profileId:
        typeof parsed.profileId === "string" && parsed.profileId
          ? parsed.profileId
          : "default",
      customInstructions,
      includeMemories: parsed.includeMemories !== false,
      includeRecentMemory: Boolean(parsed.includeRecentMemory),
      selectedModel: parsed.selectedModel ?? "default",
    };
  } catch {
    return defaults;
  }
}

export function ChatProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const userId = user?.id ?? null;

  const { apiKeys, apiKeyLoading, selectedKeyId, setSelectedApiKeyId } =
    useAPIKeys();

  const [conversations, setConversations] = useState<
    Record<string, Conversation>
  >({});
  const [conversationsLoading, setConversationsLoading] =
    useState<boolean>(false);

  const [activeConversationId, setActiveConversationIdState] = useState<string>(
    () => {
      try {
        if (!userId) return "";
        return getItem(userId, STORAGE_ACTIVE_KEY_KEY) || "";
      } catch {
        return "";
      }
    },
  );

  const [streamingConversationId, setStreamingConversationId] = useState<
    string | null
  >(null);
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  const activeRequestIdRef = useRef<string | null>(null);
  const [hasFirstToken, setHasFirstToken] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const isLoading = streamingConversationId !== null;
  const abortControllerRef = useRef<AbortController | null>(null);
  const conversationsRef = useRef<Record<string, Conversation>>(conversations);
  conversationsRef.current = conversations;

  const [lastUsage, setLastUsage] = useState<TokenUsage | null>(null);

  const [availableModels, setAvailableModels] = useState<ModelOption[]>([]);
  const [availableProfiles, setAvailableProfiles] = useState<HarnessProfile[]>(
    [],
  );
  const [modelInfo, setModelInfo] = useState<
    Record<string, { contextLength?: number | null }>
  >({});

  const [chatSettings, setChatSettingsState] = useState<ChatSettings>(() =>
    loadInitialSettings(userId),
  );

  // Fetch models and server harness profiles
  useEffect(() => {
    const fetchModelsAndProfiles = async () => {
      try {
        const [configRes, profiles] = await Promise.all([
          fetch("/api/server-stats/config", { credentials: "include" }),
          fetchChatProfiles().catch(() => []),
        ]);
        if (profiles.length > 0) {
          setAvailableProfiles(profiles);
        }
        if (configRes.ok) {
          const data: Array<{
            name: string;
            models: Array<{
              name: string;
              displayName?: string;
              type?: string;
              supportsVision?: boolean;
              loras?: string[];
              contextLength?: number | null;
            }>;
          }> = await configRes.json();
          const allModels = data.flatMap((s) => s.models);
          const chatModels = allModels
            .filter((m) => m.type !== "image")
            .map((m) => ({
              name: m.name,
              displayName: m.displayName,
              supportsVision: m.supportsVision,
            }));
          setAvailableModels(chatModels);
          const info: Record<string, { contextLength?: number | null }> = {};
          allModels.forEach((m) => {
            info[m.name] = { contextLength: m.contextLength };
          });
          setModelInfo(info);
          if (chatModels.length > 0) {
            setChatSettingsState((prev) =>
              chatModels.some((model) => model.name === prev.selectedModel)
                ? prev
                : { ...prev, selectedModel: chatModels[0].name },
            );
          }
        }
      } catch (err) {
        console.error("Error fetching chat models/profiles:", err);
      }
    };
    fetchModelsAndProfiles();
  }, [userId]);

  const maxContextTokens =
    modelInfo[chatSettings.selectedModel]?.contextLength ?? 32768;

  const [inputContent, setInputContentState] = useState("");
  const setInputContent = useCallback((content: string) => {
    setInputContentState(content);
  }, []);

  const loadConversationMessages = useCallback(async (id: string) => {
    if (!id) return;
    try {
      const detail = await fetchConversationDetail(id);
      if (!detail) return;
      setConversations((prev) => {
        const existing = prev[id];
        return {
          ...prev,
          [id]: {
            ...summaryToConversation(detail.conversation, existing),
            messages: detail.messages || [],
            messagesLoaded: true,
          },
        };
      });
    } catch (err) {
      console.error("Error loading conversation messages:", err);
    }
  }, []);

  const refreshConversations = useCallback(async () => {
    if (!userId) return;
    setConversationsLoading(true);
    try {
      // One-time seamless import from legacy browser localStorage
      try {
        const alreadyMigrated = getItem(userId, STORAGE_MIGRATED_KEY);
        const legacyRaw = getItem(userId, STORAGE_CONVERSATIONS_KEY);
        if (!alreadyMigrated && legacyRaw) {
          const parsed = JSON.parse(legacyRaw);
          const legacyList = Object.values(parsed || {});
          if (Array.isArray(legacyList) && legacyList.length > 0) {
            const ok = await importServerConversations(legacyList);
            if (ok) setItem(userId, STORAGE_MIGRATED_KEY, "true");
          } else {
            setItem(userId, STORAGE_MIGRATED_KEY, "true");
          }
        }
      } catch {
        // Non-fatal
      }

      const list = await listServerConversations();
      const nextMap: Record<string, Conversation> = {};
      const current = conversationsRef.current;
      for (const summary of list) {
        nextMap[summary.id] = summaryToConversation(
          summary,
          current[summary.id],
        );
      }
      setConversations(nextMap);

      setActiveConversationIdState((prevActive) => {
        if (prevActive && nextMap[prevActive]) return prevActive;
        const firstActive = list.find((c) => !c.archived);
        return firstActive?.id || "";
      });
    } catch (err) {
      console.error("Error fetching conversations:", err);
    } finally {
      setConversationsLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    if (!userId) {
      setConversations({});
      setActiveConversationIdState("");
      return;
    }
    refreshConversations();
  }, [userId, refreshConversations]);

  useEffect(() => {
    if (!activeConversationId || !userId) return;
    const conv = conversations[activeConversationId];
    if (conv && !conv.messagesLoaded) {
      loadConversationMessages(activeConversationId);
    }
  }, [activeConversationId, conversations, userId, loadConversationMessages]);

  // Persist user preferences in localStorage
  useEffect(() => {
    if (activeConversationId && userId) {
      try {
        setItem(userId, STORAGE_ACTIVE_KEY_KEY, activeConversationId);
      } catch {}
    }
  }, [activeConversationId, userId]);

  useEffect(() => {
    if (userId) {
      try {
        setItem(userId, STORAGE_SETTINGS_KEY, JSON.stringify(chatSettings));
      } catch {}
    }
  }, [chatSettings, userId]);

  const setChatSettings = useCallback((partial: Partial<ChatSettings>) => {
    setChatSettingsState((prev) => ({ ...prev, ...partial }));
  }, []);

  const activeConversation = conversations[activeConversationId] || null;
  const messages = activeConversation?.messages || [];

  const estimatedContextTokens = useMemo(() => {
    const serverBaseline =
      (activeConversation?.lastPromptTokens || 0) +
      (activeConversation?.lastCompletionTokens || 0);

    if (serverBaseline > 0) {
      if (streamingConversationId === activeConversation?.id) {
        const lastMsg = messages[messages.length - 1];
        const liveDelta = lastMsg
          ? Math.round(
              (lastMsg.content.length + (lastMsg.thinking?.length || 0)) / 4,
            )
          : 0;
        return serverBaseline + liveDelta;
      }
      return serverBaseline;
    }

    if ((activeConversation?.estimatedTokens || 0) > 0) {
      return activeConversation!.estimatedTokens!;
    }

    let totalChars = 0;
    for (const msg of messages) {
      totalChars += msg.content.length;
    }
    return Math.max(0, Math.round(totalChars / 4));
  }, [activeConversation, messages, streamingConversationId]);

  const createConversation = useCallback(() => {
    createServerConversation({
      title: "New Chat",
      model: chatSettings.selectedModel,
      profileId: chatSettings.profileId,
      customInstructions: chatSettings.customInstructions.trim() || null,
    })
      .then((summary) => {
        const created: Conversation = {
          ...summaryToConversation(summary),
          messages: [],
          messagesLoaded: true,
        };
        setConversations((prev) => ({ ...prev, [created.id]: created }));
        setActiveConversationIdState(created.id);
        setLastUsage(null);
      })
      .catch((err) => {
        console.error("Error creating conversation:", err);
        setError("Failed to create conversation");
      });
  }, [
    chatSettings.selectedModel,
    chatSettings.profileId,
    chatSettings.customInstructions,
  ]);

  const switchConversation = useCallback((id: string) => {
    setActiveConversationIdState(id);
    setLastUsage(null);
  }, []);

  const archiveConversation = useCallback(
    (id: string) => {
      setConversations((prev) => {
        const conv = prev[id];
        if (!conv) return prev;
        return {
          ...prev,
          [id]: {
            ...conv,
            archived: true,
            archivedAt: Date.now(),
            pinned: false,
            updatedAt: Date.now(),
          },
        };
      });
      if (activeConversationId === id) {
        const remaining = Object.values(conversationsRef.current)
          .filter((c) => c.id !== id && !c.archived)
          .sort((a, b) => b.updatedAt - a.updatedAt);
        setActiveConversationIdState(remaining[0]?.id || "");
        setLastUsage(null);
      }
      patchServerConversation(id, { archived: true }).catch((err) =>
        console.error("Error archiving conversation:", err),
      );
    },
    [activeConversationId],
  );

  const unarchiveConversation = useCallback((id: string) => {
    setConversations((prev) => {
      const conv = prev[id];
      if (!conv) return prev;
      return {
        ...prev,
        [id]: { ...conv, archived: false, archivedAt: null, updatedAt: Date.now() },
      };
    });
    patchServerConversation(id, { archived: false }).catch((err) =>
      console.error("Error restoring conversation:", err),
    );
  }, []);

  const pinConversation = useCallback((id: string, pinned: boolean) => {
    setConversations((prev) => {
      const conv = prev[id];
      if (!conv) return prev;
      return { ...prev, [id]: { ...conv, pinned } };
    });
    patchServerConversation(id, { pinned }).catch((err) =>
      console.error("Error pinning conversation:", err),
    );
  }, []);

  const deleteConversation = useCallback(
    (id: string) => {
      setConversations((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      if (activeConversationId === id) {
        const remaining = Object.values(conversationsRef.current)
          .filter((c) => c.id !== id && !c.archived)
          .sort((a, b) => b.updatedAt - a.updatedAt);
        setActiveConversationIdState(remaining[0]?.id || "");
        setLastUsage(null);
      }
      deleteServerConversation(id, selectedKeyId).catch((err) =>
        console.error("Error deleting conversation:", err),
      );
    },
    [activeConversationId, selectedKeyId],
  );

  const renameConversation = useCallback((id: string, title: string) => {
    setConversations((prev) => {
      const conv = prev[id];
      if (!conv) return prev;
      return {
        ...prev,
        [id]: { ...conv, title, customTitle: title, updatedAt: Date.now() },
      };
    });
    patchServerConversation(id, { customTitle: title }).catch((err) =>
      console.error("Error renaming conversation:", err),
    );
  }, []);

  const revertToMessage = useCallback(
    (index: number) => {
      const targetId = activeConversationId;
      if (!targetId) return;

      setConversations((prev) => {
        const conv = prev[targetId];
        if (!conv) return prev;
        let endIndex = -1;
        for (let i = index; i >= 0; i--) {
          if (conv.messages[i]?.role === "user") {
            endIndex = i;
            break;
          }
        }
        if (endIndex === -1) endIndex = index;
        return {
          ...prev,
          [targetId]: {
            ...conv,
            messages: conv.messages.slice(0, endIndex),
            lastPromptTokens: 0,
            lastCompletionTokens: 0,
            updatedAt: Date.now(),
          },
        };
      });

      revertServerConversation(targetId, index)
        .then((detail) => {
          if (!detail) return;
          setConversations((prev) => ({
            ...prev,
            [targetId]: {
              ...summaryToConversation(detail.conversation, prev[targetId]),
              messages: detail.messages || [],
              messagesLoaded: true,
            },
          }));
        })
        .catch((err) => console.error("Error reverting conversation:", err));
    },
    [activeConversationId],
  );

  const forkConversation = useCallback(
    (index: number) => {
      const sourceId = activeConversationId;
      const source = conversationsRef.current[sourceId];
      if (!source) return "";

      let endIndex = -1;
      for (let i = index; i >= 0; i--) {
        if (source.messages[i]?.role === "assistant") {
          endIndex = i;
          break;
        }
      }
      if (endIndex === -1) endIndex = index;

      const forkedMessages = source.messages.slice(0, endIndex + 1);
      const tempId = generateId();
      const optimisticFork: Conversation = {
        id: tempId,
        title: `Fork of ${source.title}`,
        model: source.model || chatSettings.selectedModel,
        profileId: source.profileId,
        archived: false,
        pinned: false,
        messagesLoaded: true,
        messages: forkedMessages,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      setConversations((prev) => ({ ...prev, [tempId]: optimisticFork }));
      setActiveConversationIdState(tempId);
      setLastUsage(null);

      forkServerConversation(sourceId, index)
        .then((detail) => {
          if (!detail) return;
          const realId = detail.conversation.id;
          setConversations((prev) => {
            const next = { ...prev };
            delete next[tempId];
            next[realId] = {
              ...summaryToConversation(detail.conversation),
              messages: detail.messages || forkedMessages,
              messagesLoaded: true,
            };
            return next;
          });
          setActiveConversationIdState((curr) =>
            curr === tempId ? realId : curr,
          );
        })
        .catch((err) => console.error("Error forking conversation:", err));

      return tempId;
    },
    [activeConversationId, chatSettings.selectedModel],
  );

  const sendMessage = useCallback(
    async (
      content: string,
      attachments?: ChatMessageItem["attachments"],
      documents?: DocumentArtifactSummary[],
      referencedChats?: ReferencedConversationSummary[],
    ) => {
      const trimmed = content.trim();
      const hasAttachments = Boolean(attachments && attachments.length > 0);
      const hasDocuments = Boolean(documents && documents.length > 0);
      const hasRefChats = Boolean(referencedChats && referencedChats.length > 0);
      if (
        (!trimmed && !hasAttachments && !hasDocuments && !hasRefChats) ||
        isLoading ||
        !selectedKeyId
      ) {
        return;
      }

      const fallbackText = hasDocuments
        ? `Please review and summarize the attached document${documents!.length > 1 ? "s" : ""}.`
        : hasRefChats
          ? `Please review the referenced conversation${referencedChats!.length > 1 ? "s" : ""}.`
          : "Please analyze the attached image.";

      const userMessage: ChatMessageItem = {
        role: "user",
        content: trimmed || fallbackText,
        timestamp: Date.now(),
        ...(hasAttachments ? { attachments } : {}),
        ...(hasDocuments ? { documents } : {}),
        ...(hasRefChats ? { referencedChats } : {}),
      };

      let convId = activeConversationId;
      let existingConv = convId ? conversationsRef.current[convId] : undefined;

      if (!convId || !existingConv) {
        try {
          const summary = await createServerConversation({
            title: "New Chat",
            model: chatSettings.selectedModel,
            profileId: chatSettings.profileId,
            customInstructions: chatSettings.customInstructions.trim() || null,
          });
          const created: Conversation = {
            ...summaryToConversation(summary),
            messages: [],
            messagesLoaded: true,
          };
          convId = created.id;
          existingConv = created;
          setConversations((prev) => ({ ...prev, [created.id]: created }));
          setActiveConversationIdState(created.id);
        } catch (err) {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to create conversation",
          );
          return;
        }
      }

      const streamStartMs = Date.now();
      const assistantMessage: ChatMessageItem = {
        role: "assistant",
        content: "",
        timestamp: streamStartMs,
        streamStartMs,
      };

      const baseMessages = [...(existingConv.messages || [])];
      const workingMessages: ChatMessageItem[] = [
        ...baseMessages,
        userMessage,
        assistantMessage,
      ];

      setConversations((prev) => {
        const conv = prev[convId] || existingConv!;
        return {
          ...prev,
          [convId]: {
            ...conv,
            archived: false,
            archivedAt: null,
            messagesLoaded: true,
            messages: workingMessages,
            updatedAt: Date.now(),
          },
        };
      });

      const abortController = new AbortController();
      abortControllerRef.current = abortController;
      const clientReqId = createClientRequestId();
      activeRequestIdRef.current = clientReqId;
      setActiveRequestId(clientReqId);
      setHasFirstToken(false);
      setStreamingConversationId(convId);
      setError(null);

      let streamFailed = false;

      try {
        await streamChatTurn(
          {
            key_id: selectedKeyId,
            conversationId: convId,
            model: chatSettings.selectedModel,
            message: trimmed,
            profileId: existingConv.profileId || chatSettings.profileId,
            customInstructions:
              existingConv.customInstructions ??
              (chatSettings.customInstructions.trim() || null),
            includeMemories: chatSettings.includeMemories,
            includeRecentMemory: chatSettings.includeRecentMemory,
            attachments,
            documentIds: hasDocuments ? documents!.map((d) => d.id) : undefined,
            referencedConversationIds: hasRefChats
              ? referencedChats!.map((r) => r.id)
              : undefined,
          },
          {
            clientRequestId: clientReqId,
            signal: abortController.signal,
            callbacks: {
              onToolCall: (toolCall: ToolCallItem) => {
                setHasFirstToken(true);
                const lastIdx = workingMessages.length - 1;
                const msg = workingMessages[lastIdx];
                const existing = msg.toolCalls || [];
                workingMessages[lastIdx] = {
                  ...msg,
                  toolCalls: [...existing, toolCall],
                  blocks: appendToolCallBlock(msg.blocks, toolCall),
                };
                const snap = [...workingMessages];
                setConversations((prev) =>
                  prev[convId]
                    ? { ...prev, [convId]: { ...prev[convId], messages: snap } }
                    : prev,
                );
              },
              onToolResult: (result) => {
                const lastIdx = workingMessages.length - 1;
                const msg = workingMessages[lastIdx];
                const updatedTools = (msg.toolCalls || []).map((tc) =>
                  tc.id === result.id
                    ? {
                        ...tc,
                        status: (result.ok ? "done" : "error") as
                          | "done"
                          | "error",
                        ok: result.ok,
                        summary: result.summary,
                        ...(result.output ? { output: result.output } : {}),
                      }
                    : tc,
                );
                workingMessages[lastIdx] = {
                  ...msg,
                  toolCalls: updatedTools,
                  blocks: updateToolResultInBlocks(msg.blocks, result),
                };
                const snap = [...workingMessages];
                setConversations((prev) =>
                  prev[convId]
                    ? { ...prev, [convId]: { ...prev[convId], messages: snap } }
                    : prev,
                );
              },
              onArtifact: ({ artifact }) => {
                setHasFirstToken(true);
                const lastIdx = workingMessages.length - 1;
                const msg = workingMessages[lastIdx];
                const existing = msg.artifacts || [];
                workingMessages[lastIdx] = {
                  ...msg,
                  artifacts: [...existing, artifact],
                };
                const snap = [...workingMessages];
                setConversations((prev) =>
                  prev[convId]
                    ? { ...prev, [convId]: { ...prev[convId], messages: snap } }
                    : prev,
                );
              },
              onImageArtifact: ({ image }) => {
                setHasFirstToken(true);
                const lastIdx = workingMessages.length - 1;
                const msg = workingMessages[lastIdx];
                const existing = msg.attachments || [];
                workingMessages[lastIdx] = {
                  ...msg,
                  attachments: [
                    ...existing,
                    {
                      assetId: image.assetId,
                      url: image.url,
                      mimeType: image.mimeType || "image/png",
                      width: image.width ?? null,
                      height: image.height ?? null,
                    },
                  ],
                };
                const snap = [...workingMessages];
                setConversations((prev) =>
                  prev[convId]
                    ? { ...prev, [convId]: { ...prev[convId], messages: snap } }
                    : prev,
                );
              },
              onSystemNotice: ({ message: noticeMsg }) => {
                // Insert auto-compaction notice right before the in-flight user + assistant turn
                const insertAt = Math.max(0, workingMessages.length - 2);
                workingMessages.splice(insertAt, 0, noticeMsg);
                const snap = [...workingMessages];
                setConversations((prev) =>
                  prev[convId]
                    ? { ...prev, [convId]: { ...prev[convId], messages: snap } }
                    : prev,
                );
              },
              onThinking: (delta) => {
                setHasFirstToken(true);
                const lastIdx = workingMessages.length - 1;
                const msg = workingMessages[lastIdx];
                const nextThinking = (msg.thinking || "") + delta;
                workingMessages[lastIdx] = {
                  ...msg,
                  thinking: nextThinking,
                  blocks: appendThinkingBlockDelta(msg.blocks, delta),
                  completionTokens: Math.max(
                    0,
                    Math.round((msg.content.length + nextThinking.length) / 4),
                  ),
                };
                const snap = [...workingMessages];
                setConversations((prev) =>
                  prev[convId]
                    ? { ...prev, [convId]: { ...prev[convId], messages: snap } }
                    : prev,
                );
              },
              onToken: (delta) => {
                setHasFirstToken(true);
                const lastIdx = workingMessages.length - 1;
                const msg = workingMessages[lastIdx];
                const nextContent = msg.content + delta;
                workingMessages[lastIdx] = {
                  ...msg,
                  content: nextContent,
                  blocks: appendTextBlockDelta(msg.blocks, delta),
                  completionTokens: Math.max(
                    0,
                    Math.round(
                      (nextContent.length + (msg.thinking?.length || 0)) / 4,
                    ),
                  ),
                };
                const snap = [...workingMessages];
                setConversations((prev) =>
                  prev[convId]
                    ? { ...prev, [convId]: { ...prev[convId], messages: snap } }
                    : prev,
                );
              },
              onMetrics: (m) => {
                setLastUsage({
                  promptTokens: m.promptTokens,
                  completionTokens: m.completionTokens,
                  totalTokens: m.totalTokens,
                });
              },
              onDone: (payload) => {
                const lastIdx = workingMessages.length - 1;
                if (payload.userMessage && lastIdx >= 1) {
                  workingMessages[lastIdx - 1] = payload.userMessage;
                }
                if (payload.assistantMessage) {
                  const streamedBlocks = workingMessages[lastIdx]?.blocks;
                  workingMessages[lastIdx] = {
                    ...payload.assistantMessage,
                    ...(payload.assistantMessage.blocks?.length
                      ? {}
                      : streamedBlocks?.length
                        ? { blocks: streamedBlocks }
                        : {}),
                  };
                }
                if (payload.usage) {
                  setLastUsage(payload.usage);
                }
                const snap = [...workingMessages];
                setConversations((prev) => ({
                  ...prev,
                  [convId]: {
                    ...summaryToConversation(payload.conversation, prev[convId]),
                    messages: snap,
                    messagesLoaded: true,
                  },
                }));
              },
              onError: (errPayload) => {
                streamFailed = true;
                setError(errPayload.message || "Failed to send message");
                const lastIdx = workingMessages.length - 1;
                if (
                  workingMessages[lastIdx]?.role === "assistant" &&
                  !workingMessages[lastIdx].content
                ) {
                  workingMessages[lastIdx] = {
                    ...workingMessages[lastIdx],
                    content:
                      errPayload.message ||
                      "Sorry, I encountered an error. Please try again.",
                  };
                }
                const snap = [...workingMessages];
                setConversations((prev) =>
                  prev[convId]
                    ? { ...prev, [convId]: { ...prev[convId], messages: snap } }
                    : prev,
                );
              },
            },
          },
        );
      } catch (e: any) {
        const lastIdx = workingMessages.length - 1;
        if (e?.name === "AbortError") {
          if (
            workingMessages[lastIdx]?.role === "assistant" &&
            !workingMessages[lastIdx].content
          ) {
            workingMessages[lastIdx] = {
              ...workingMessages[lastIdx],
              content: "Generation cancelled.",
            };
          }
        } else if (!streamFailed) {
          setError(e?.message || "Failed to send message");
          if (
            workingMessages[lastIdx]?.role === "assistant" &&
            !workingMessages[lastIdx].content
          ) {
            workingMessages[lastIdx] = {
              ...workingMessages[lastIdx],
              content: "Sorry, I encountered an error. Please try again.",
            };
          }
        }
        const snap = [...workingMessages];
        setConversations((prev) =>
          prev[convId]
            ? {
                ...prev,
                [convId]: {
                  ...prev[convId],
                  messages: snap,
                  updatedAt: Date.now(),
                },
              }
            : prev,
        );
      } finally {
        abortControllerRef.current = null;
        activeRequestIdRef.current = null;
        setActiveRequestId(null);
        setHasFirstToken(false);
        setStreamingConversationId(null);
      }
    },
    [
      isLoading,
      selectedKeyId,
      activeConversationId,
      chatSettings.selectedModel,
      chatSettings.profileId,
      chatSettings.customInstructions,
      chatSettings.includeMemories,
      chatSettings.includeRecentMemory,
    ],
  );

  const regenerateLastResponse = useCallback(async () => {
    const convId = activeConversationId;
    const conv = conversationsRef.current[convId];
    if (!conv || isLoading || !selectedKeyId) return;

    let lastUserIdx = -1;
    for (let i = conv.messages.length - 1; i >= 0; i--) {
      if (conv.messages[i]?.role === "user") {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx === -1) return;

    const lastUser = conv.messages[lastUserIdx];
    const keptLocal = conv.messages.slice(0, lastUserIdx);

    setConversations((prev) => {
      const target = prev[convId];
      if (!target) return prev;
      const updated = {
        ...prev,
        [convId]: { ...target, messages: keptLocal },
      };
      conversationsRef.current = updated;
      return updated;
    });

    try {
      const detail = await revertServerConversation(convId, lastUserIdx);
      if (detail) {
        setConversations((prev) => {
          const updated = {
            ...prev,
            [convId]: {
              ...summaryToConversation(detail.conversation, prev[convId]),
              messages: detail.messages || keptLocal,
              messagesLoaded: true,
            },
          };
          conversationsRef.current = updated;
          return updated;
        });
      }
    } catch (err) {
      console.error("Failed to revert before regenerating:", err);
      return;
    }

    await sendMessage(
      lastUser.content,
      lastUser.attachments,
      lastUser.documents,
      lastUser.referencedChats,
    );
  }, [activeConversationId, isLoading, selectedKeyId, sendMessage]);

  const compactActiveConversation = useCallback(async () => {
    const targetId = activeConversationId;
    if (!targetId || isLoading) return null;
    try {
      const res = await compactServerConversation(
        targetId,
        selectedKeyId || undefined,
      );
      if (res?.detail) {
        setConversations((prev) => ({
          ...prev,
          [targetId]: {
            ...summaryToConversation(res.detail!.conversation, prev[targetId]),
            messages: res.detail!.messages || prev[targetId]?.messages || [],
            messagesLoaded: true,
          },
        }));
      }
      return res ? { compacted: res.compacted, reason: res.reason } : null;
    } catch (err) {
      console.error("Error compacting conversation:", err);
      setError("Failed to compact context");
      return null;
    }
  }, [activeConversationId, isLoading, selectedKeyId]);

  const resetActiveContext = useCallback(async () => {
    const targetId = activeConversationId;
    if (!targetId || isLoading) return false;
    try {
      const res = await resetServerConversationContext(
        targetId,
        selectedKeyId || undefined,
      );
      if (res?.detail) {
        setConversations((prev) => ({
          ...prev,
          [targetId]: {
            ...summaryToConversation(res.detail!.conversation, prev[targetId]),
            messages: res.detail!.messages || prev[targetId]?.messages || [],
            messagesLoaded: true,
          },
        }));
        setLastUsage(null);
      }
      return Boolean(res?.reset);
    } catch (err) {
      console.error("Error resetting context:", err);
      setError("Failed to reset context");
      return false;
    }
  }, [activeConversationId, isLoading, selectedKeyId]);

  const clearHistory = useCallback(() => {
    if (activeConversationId) {
      archiveConversation(activeConversationId);
    }
  }, [activeConversationId, archiveConversation]);

  const appendImageMessage = useCallback(
    (
      convId: string,
      assets: Array<{
        assetId: string;
        url: string;
        width?: number | null;
        height?: number | null;
      }>,
    ) => {
      setConversations((prev) => {
        const conv = prev[convId];
        if (!conv) return prev;
        const next: ChatMessageItem = {
          role: "assistant",
          content: `Generated ${assets.length} image${assets.length === 1 ? "" : "s"}.`,
          timestamp: Date.now(),
          attachments: assets.map((a) => ({
            assetId: a.assetId,
            url: a.url,
            mimeType: "image/png",
            width: a.width ?? null,
            height: a.height ?? null,
          })),
        };
        return {
          ...prev,
          [convId]: { ...conv, messages: [...conv.messages, next] },
        };
      });
    },
    [],
  );

  const generateImageInline = useCallback(
    async (
      opts: {
        prompt: string;
        conversationId?: string;
        model?: string;
      } & Record<string, unknown>,
    ) => {
      const convId = opts.conversationId ?? activeConversationId;
      if (!convId) throw new Error("No active conversation");
      const res = await fetch("/api/images/generations", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...opts,
          ...(selectedKeyId ? { key_id: selectedKeyId } : {}),
          conversationId: convId,
        }),
      });
      if (!res.ok) {
        const t = await res.text().catch(() => "");
        throw new Error(`Image generation failed (${res.status}): ${t}`);
      }
      const data = (await res.json()) as any;
      appendImageMessage(convId, data.assets || []);
    },
    [activeConversationId, selectedKeyId, appendImageMessage],
  );

  const editImageInline = useCallback(
    async (
      opts: {
        images: any[];
        prompt: string;
        mask?: string;
        conversationId?: string;
      } & Record<string, unknown>,
    ) => {
      const convId = opts.conversationId ?? activeConversationId;
      if (!convId) throw new Error("No active conversation");
      const res = await fetch("/api/images/edits", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...opts,
          ...(selectedKeyId ? { key_id: selectedKeyId } : {}),
          conversationId: convId,
        }),
      });
      if (!res.ok) {
        const t = await res.text().catch(() => "");
        throw new Error(`Image edit failed (${res.status}): ${t}`);
      }
      const data = (await res.json()) as any;
      appendImageMessage(convId, data.assets || []);
    },
    [activeConversationId, selectedKeyId, appendImageMessage],
  );

  const attachFileToConversation = useCallback(
    async (file: File, conversationId?: string) => {
      const b64 = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onloadend = () => resolve(r.result as string);
        r.onerror = reject;
        r.readAsDataURL(file);
      });

      const res = await fetch("/api/media", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "upload",
          ...(conversationId ? { conversationId } : {}),
          mimeType: file.type || "image/png",
          filename: file.name,
          data: b64,
        }),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `Upload failed (${res.status})`);
      }
      const data = (await res.json()) as {
        assetId: string;
        url: string;
        mimeType: string;
        width: number | null;
        height: number | null;
      };
      return { ...data, name: file.name };
    },
    [],
  );

  const uploadDocumentToConversation = useCallback(
    async (file: File, conversationId?: string) => {
      return await uploadDocumentFile(file, conversationId);
    },
    [],
  );

  const abortCurrentRequest = useCallback(() => {
    const reqIdToCancel = activeRequestIdRef.current;
    activeRequestIdRef.current = null;
    setActiveRequestId(null);
    setHasFirstToken(false);

    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    if (reqIdToCancel) {
      fetch(
        `/api/flex-telemetry/jobs/${encodeURIComponent(reqIdToCancel)}/cancel`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        },
      ).catch(() => {});
    }
    setStreamingConversationId(null);
  }, []);

  const scrollState = useMemo<ChatScrollState>(
    () => ({ targetMessageIndex: 0, previousScrollTop: 0 }),
    [],
  );

  return (
    <ChatContext.Provider
      value={{
        conversations,
        activeConversationId,
        activeConversation,
        conversationsLoading,
        messages,
        isLoading,
        streamingConversationId,
        activeRequestId,
        hasFirstToken,
        error,
        lastUsage,
        estimatedContextTokens,
        maxContextTokens,
        apiKeys,
        apiKeyLoading,
        selectedKeyId,
        setSelectedApiKeyId,
        chatSettings,
        setChatSettings,
        availableModels,
        availableProfiles,
        inputContent,
        setInputContent,
        revertToMessage,
        regenerateLastResponse,
        forkConversation,
        sendMessage,
        uploadDocumentToConversation,
        generateImageInline,
        editImageInline,
        attachFileToConversation,
        createConversation,
        switchConversation,
        archiveConversation,
        unarchiveConversation,
        pinConversation,
        deleteConversation,
        renameConversation,
        refreshConversations,
        compactActiveConversation,
        resetActiveContext,
        clearHistory,
        setError,
        scrollState,
        abortCurrentRequest,
      }}
    >
      {children}
    </ChatContext.Provider>
  );
}

export const useChat = (): ChatContextType => {
  const context = useContext(ChatContext);
  if (!context) {
    throw new Error("useChat must be used within a ChatProvider");
  }
  return context;
};
