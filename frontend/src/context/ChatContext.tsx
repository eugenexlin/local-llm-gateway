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
import { ApiKey } from "../models/ApiKey";
import { DEFAULT_SYSTEM_PROMPT } from "../utils/constants";
import { getItem, setItem } from "../utils/storage";

export interface ChatSettings {
  showThinkingBlocks: boolean;
  defaultThinkingCollapsed: boolean;
  displayMode: "markdown" | "monospace";
  thinkingDisplayMode: "markdown" | "monospace";
  systemPrompt: string;
  selectedModel: string;
}

export interface ModelOption {
  name: string;
  displayName?: string;
}

export interface ChatMessageItem {
  role: "user" | "assistant" | "system";
  content: string;
  thinking?: string;
  timestamp: number;
  streamStartMs?: number;
  promptTokens?: number;
  promptSeconds?: number;
  completionTokens?: number;
  completionSeconds?: number;
  attachments?: Array<{
    assetId: string;
    url: string;
    mimeType: string;
    width?: number | null;
    height?: number | null;
  }>;
}

export interface Conversation {
  id: string;
  title: string;
  customTitle?: string | null;
  model?: string;
  archived?: boolean;
  archivedAt?: number | null;
  pinned?: boolean;
  turnCount?: number;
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

interface ServerConversationSummary {
  id: string;
  title: string;
  customTitle: string | null;
  displayTitle: string;
  model: string;
  profileId: string;
  archived: boolean;
  archivedAt: number | null;
  pinned: boolean;
  turnCount: number;
  estimatedTokens: number;
  createdAt: number;
  updatedAt: number;
}

interface ChatContextType {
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
  includeReasoningInContext: boolean;
  setIncludeReasoningInContext: (b: boolean) => void;
  chatSettings: ChatSettings;
  setChatSettings: (settings: Partial<ChatSettings>) => void;
  availableModels: ModelOption[];
  sendMessage: (content: string, attachments?: ChatMessageItem["attachments"]) => void;
  generateImageInline: (opts: { prompt: string; conversationId?: string; model?: string } & Record<string, unknown>) => Promise<void>;
  editImageInline: (opts: { images: any[]; prompt: string; mask?: string; conversationId?: string } & Record<string, unknown>) => Promise<void>;
  attachFileToConversation: (file: File, conversationId: string) => Promise<{ assetId: string; url: string; mimeType: string; width: number | null; height: number | null }>;
  revertToMessage: (index: number) => void;
  forkConversation: (index: number) => string;
  createConversation: () => void;
  switchConversation: (id: string) => void;
  archiveConversation: (id: string) => void;
  unarchiveConversation: (id: string) => void;
  pinConversation: (id: string, pinned: boolean) => void;
  deleteConversation: (id: string) => void;
  renameConversation: (id: string, title: string) => void;
  refreshConversations: () => Promise<void>;
  clearHistory: () => void;
  setError: (error: string | null) => void;
  scrollState: ChatScrollState;
  abortCurrentRequest: () => void;
}

export interface ChatScrollState {
  targetMessageIndex: number;
  previousScrollTop: number;
}

const pubUrl = "";
const STORAGE_CONVERSATIONS_KEY = "llm_conversations";
const STORAGE_MIGRATED_KEY = "llm_conversations_migrated_v1";
const STORAGE_ACTIVE_KEY_KEY = "llm_active_conversation_id";
const STORAGE_REASONING_KEY = "llm_include_reasoning_in_context";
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

function truncateTitle(title: string, maxLength: number = 40): string {
  if (title.length <= maxLength) return title;
  const truncated = title.slice(0, maxLength);
  const lastSpace = truncated.lastIndexOf(" ");
  return lastSpace > 20
    ? truncated.slice(0, lastSpace) + "..."
    : truncated + "...";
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
    archived: s.archived,
    archivedAt: s.archivedAt,
    pinned: s.pinned,
    turnCount: s.turnCount,
    messagesLoaded: existing?.messagesLoaded ?? false,
    messages: existing?.messages ?? [],
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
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
  const streamStartTimeRef = useRef<number>(0);
  const firstTokenTimeRef = useRef<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const readerRef = useRef<ReadableStreamDefaultReader | null>(null);
  const conversationsRef = useRef<Record<string, Conversation>>(conversations);
  conversationsRef.current = conversations;

  const [lastUsage, setLastUsage] = useState<TokenUsage | null>(null);
  const [includeReasoningInContext, setIncludeReasoningInContextState] =
    useState<boolean>(() => {
      try {
        if (!userId) return false;
        const stored = getItem(userId, STORAGE_REASONING_KEY);
        return stored === "true";
      } catch {
        return false;
      }
    });

  const [availableModels, setAvailableModels] = useState<ModelOption[]>([]);
  const [modelInfo, setModelInfo] = useState<
    Record<string, { contextLength?: number | null }>
  >({});

  useEffect(() => {
    const fetchModels = async () => {
      try {
        const response = await fetch("/api/server-stats/config", {
          credentials: "include",
        });
        if (response.ok) {
          const data: Array<{
            name: string;
            models: Array<{
              name: string;
              displayName?: string;
              type?: string;
              loras?: string[];
              contextLength?: number | null;
            }>;
          }> = await response.json();
          const allModels = data.flatMap((s) => s.models);
          const chatModels = allModels
            .filter((m) => m.type !== "image")
            .map((m) => ({ name: m.name, displayName: m.displayName }));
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
        console.error("Error fetching models:", err);
      }
    };
    fetchModels();
  }, []);

  const [chatSettings, setChatSettingsState] = useState<ChatSettings>(() => {
    try {
      if (!userId) throw new Error("No user");
      const stored = getItem(userId, STORAGE_SETTINGS_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        return {
          showThinkingBlocks: parsed.showThinkingBlocks ?? true,
          defaultThinkingCollapsed: parsed.defaultThinkingCollapsed ?? false,
          displayMode: parsed.displayMode ?? "markdown",
          thinkingDisplayMode: parsed.thinkingDisplayMode ?? "monospace",
          systemPrompt: parsed.systemPrompt ?? DEFAULT_SYSTEM_PROMPT,
          selectedModel: parsed.selectedModel ?? "default",
        };
      }
    } catch {
      // ignore
    }
    return {
      showThinkingBlocks: true,
      defaultThinkingCollapsed: false,
      displayMode: "markdown",
      thinkingDisplayMode: "monospace",
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
      selectedModel: "default",
    };
  });

  const maxContextTokens =
    modelInfo[chatSettings.selectedModel]?.contextLength ?? 128000;

  const [inputContent, setInputContentState] = useState("");
  const setInputContent = useCallback((content: string) => {
    setInputContentState(content);
  }, []);

  const loadConversationMessages = useCallback(async (id: string) => {
    if (!id) return;
    try {
      const res = await fetch(
        `${pubUrl}/api/conversations/${encodeURIComponent(id)}?limit=500`,
        { credentials: "include", cache: "no-store" },
      );
      if (!res.ok) return;
      const detail: {
        conversation: ServerConversationSummary;
        messages: ChatMessageItem[];
      } = await res.json();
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
            const importRes = await fetch(
              `${pubUrl}/api/conversations/import`,
              {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ conversations: legacyList }),
              },
            );
            if (importRes.ok) {
              setItem(userId, STORAGE_MIGRATED_KEY, "true");
            }
          } else {
            setItem(userId, STORAGE_MIGRATED_KEY, "true");
          }
        }
      } catch {
        // Non-fatal: continue loading server conversations
      }

      const res = await fetch(`${pubUrl}/api/conversations?filter=all`, {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data: { conversations: ServerConversationSummary[] } =
        await res.json();

      const nextMap: Record<string, Conversation> = {};
      const current = conversationsRef.current;
      for (const summary of data.conversations || []) {
        nextMap[summary.id] = summaryToConversation(
          summary,
          current[summary.id],
        );
      }
      setConversations(nextMap);

      setActiveConversationIdState((prevActive) => {
        if (prevActive && nextMap[prevActive]) return prevActive;
        const firstActive = (data.conversations || []).find((c) => !c.archived);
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

  // Lazy-load messages whenever activeConversationId points to an unloaded conversation
  useEffect(() => {
    if (!activeConversationId || !userId) return;
    const conv = conversations[activeConversationId];
    if (conv && !conv.messagesLoaded) {
      loadConversationMessages(activeConversationId);
    }
  }, [activeConversationId, conversations, userId, loadConversationMessages]);

  const persistMessagesToServer = useCallback(
    async (
      convId: string,
      msgs: ChatMessageItem[],
      title?: string,
      model?: string,
    ) => {
      try {
        const res = await fetch(
          `${pubUrl}/api/conversations/${encodeURIComponent(convId)}/messages`,
          {
            method: "PUT",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              messages: msgs,
              ...(title ? { title } : {}),
              ...(model ? { model } : {}),
            }),
          },
        );
        if (res.ok) {
          const summary: ServerConversationSummary = await res.json();
          setConversations((prev) => {
            const existing = prev[convId];
            if (!existing) return prev;
            return {
              ...prev,
              [convId]: {
                ...summaryToConversation(summary, existing),
                messages: existing.messages,
                messagesLoaded: true,
              },
            };
          });
        }
      } catch (err) {
        console.error("Error persisting conversation messages:", err);
      }
    },
    [],
  );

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
        if (endIndex === -1) {
          endIndex = index;
        }

        const updatedMessages = conv.messages.slice(0, endIndex);
        return {
          ...prev,
          [targetId]: {
            ...conv,
            messages: updatedMessages,
            updatedAt: Date.now(),
          },
        };
      });

      fetch(`${pubUrl}/api/conversations/${encodeURIComponent(targetId)}/revert`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ index }),
      }).catch((err) => console.error("Error reverting conversation:", err));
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
      const forkedTitle = `Fork of ${source.title}`;

      const optimisticFork: Conversation = {
        id: tempId,
        title: forkedTitle,
        model: source.model || chatSettings.selectedModel,
        archived: false,
        pinned: false,
        messagesLoaded: true,
        messages: forkedMessages,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      setConversations((prev) => ({
        ...prev,
        [tempId]: optimisticFork,
      }));
      setActiveConversationIdState(tempId);
      setLastUsage(null);

      fetch(`${pubUrl}/api/conversations/${encodeURIComponent(sourceId)}/fork`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ index }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then(
          (
            detail: {
              conversation: ServerConversationSummary;
              messages: ChatMessageItem[];
            } | null,
          ) => {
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
          },
        )
        .catch((err) => console.error("Error forking conversation:", err));

      return tempId;
    },
    [activeConversationId, chatSettings.selectedModel],
  );

  const activeConversation = conversations[activeConversationId] || null;
  const messages = activeConversation?.messages || [];

  const estimatedContextTokens = useMemo(() => {
    let totalChars = 0;
    for (const msg of messages) {
      totalChars += msg.content.length;
      if (includeReasoningInContext && msg.thinking) {
        totalChars += msg.thinking.length;
      }
    }
    return Math.max(0, Math.round(totalChars / 4));
  }, [messages, includeReasoningInContext]);

  useEffect(() => {
    if (activeConversationId && userId) {
      try {
        setItem(userId, STORAGE_ACTIVE_KEY_KEY, activeConversationId);
      } catch {
        // Storage unavailable
      }
    }
  }, [activeConversationId, userId]);

  useEffect(() => {
    if (userId) {
      try {
        setItem(
          userId,
          STORAGE_REASONING_KEY,
          String(includeReasoningInContext),
        );
      } catch {
        // Storage unavailable
      }
    }
  }, [includeReasoningInContext, userId]);

  useEffect(() => {
    if (userId) {
      try {
        setItem(userId, STORAGE_SETTINGS_KEY, JSON.stringify(chatSettings));
      } catch {
        // Storage unavailable
      }
    }
  }, [chatSettings, userId]);

  const setIncludeReasoningInContext = useCallback((val: boolean) => {
    setIncludeReasoningInContextState(val);
  }, []);

  const setChatSettings = useCallback((partial: Partial<ChatSettings>) => {
    setChatSettingsState((prev) => ({ ...prev, ...partial }));
  }, []);

  const createConversationOnServer = useCallback(
    async (title = "New Chat"): Promise<Conversation> => {
      const res = await fetch(`${pubUrl}/api/conversations`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title,
          model: chatSettings.selectedModel,
        }),
      });
      if (!res.ok) {
        throw new Error(`Failed to create conversation (HTTP ${res.status})`);
      }
      const summary: ServerConversationSummary = await res.json();
      return {
        ...summaryToConversation(summary),
        messages: [],
        messagesLoaded: true,
      };
    },
    [chatSettings.selectedModel],
  );

  const createConversation = useCallback(() => {
    createConversationOnServer("New Chat")
      .then((created) => {
        setConversations((prev) => ({
          ...prev,
          [created.id]: created,
        }));
        setActiveConversationIdState(created.id);
        setLastUsage(null);
      })
      .catch((err) => {
        console.error("Error creating conversation:", err);
        setError("Failed to create conversation");
      });
  }, [createConversationOnServer]);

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
        const remainingActive = Object.values(conversationsRef.current)
          .filter((c) => c.id !== id && !c.archived)
          .sort((a, b) => b.updatedAt - a.updatedAt);
        setActiveConversationIdState(remainingActive[0]?.id || "");
        setLastUsage(null);
      }

      fetch(`${pubUrl}/api/conversations/${encodeURIComponent(id)}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: true }),
      }).catch((err) => console.error("Error archiving conversation:", err));
    },
    [activeConversationId],
  );

  const unarchiveConversation = useCallback((id: string) => {
    setConversations((prev) => {
      const conv = prev[id];
      if (!conv) return prev;
      return {
        ...prev,
        [id]: {
          ...conv,
          archived: false,
          archivedAt: null,
          updatedAt: Date.now(),
        },
      };
    });

    fetch(`${pubUrl}/api/conversations/${encodeURIComponent(id)}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ archived: false }),
    }).catch((err) => console.error("Error restoring conversation:", err));
  }, []);

  const pinConversation = useCallback((id: string, pinned: boolean) => {
    setConversations((prev) => {
      const conv = prev[id];
      if (!conv) return prev;
      return {
        ...prev,
        [id]: {
          ...conv,
          pinned,
        },
      };
    });

    fetch(`${pubUrl}/api/conversations/${encodeURIComponent(id)}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned }),
    }).catch((err) => console.error("Error pinning conversation:", err));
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

      const purgeParams = selectedKeyId
        ? `?purgeCache=true&keyId=${encodeURIComponent(selectedKeyId)}`
        : "";
      fetch(
        `${pubUrl}/api/conversations/${encodeURIComponent(id)}${purgeParams}`,
        {
          method: "DELETE",
          credentials: "include",
        },
      ).catch((err) => console.error("Error deleting conversation:", err));
    },
    [activeConversationId, selectedKeyId],
  );

  const renameConversation = useCallback((id: string, title: string) => {
    setConversations((prev) => {
      const conv = prev[id];
      if (!conv) return prev;
      return {
        ...prev,
        [id]: {
          ...conv,
          title,
          customTitle: title,
          updatedAt: Date.now(),
        },
      };
    });

    fetch(`${pubUrl}/api/conversations/${encodeURIComponent(id)}`, {
      method: "PATCH",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ customTitle: title }),
    }).catch((err) => console.error("Error renaming conversation:", err));
  }, []);

  const sendMessage = useCallback(
    async (content: string, attachments?: ChatMessageItem["attachments"]) => {
      if (!content.trim() || isLoading || !selectedKeyId) {
        return;
      }

      const userMessage: ChatMessageItem = {
        role: "user",
        content: content.trim(),
        timestamp: Date.now(),
        ...(attachments?.length ? { attachments } : {}),
      };

      let convId = activeConversationId;
      let existingConv = convId ? conversationsRef.current[convId] : undefined;

      if (!convId || !existingConv) {
        try {
          const created = await createConversationOnServer(
            truncateTitle(content.trim(), 35),
          );
          convId = created.id;
          existingConv = created;
          setConversations((prev) => ({
            ...prev,
            [created.id]: created,
          }));
          setActiveConversationIdState(created.id);
        } catch (err) {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to create conversation",
          );
          return;
        }
      } else if (existingConv.archived) {
        // Replying to an archived conversation restores it automatically
        unarchiveConversation(convId);
      }

      const assistantMessage: ChatMessageItem = {
        role: "assistant",
        content: "",
        timestamp: Date.now(),
        streamStartMs: Date.now(),
      };

      const shouldAutoName =
        !existingConv.customTitle &&
        existingConv.title === "New Chat" &&
        existingConv.messages.length === 0;
      const nextTitle = shouldAutoName
        ? truncateTitle(content.trim(), 35)
        : existingConv.title;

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
            title: nextTitle,
            archived: false,
            messagesLoaded: true,
            messages: workingMessages,
            updatedAt: Date.now(),
          },
        };
      });

      setStreamingConversationId(convId);
      streamStartTimeRef.current = Date.now();
      firstTokenTimeRef.current = 0;
      setError(null);

      const conversationHistory = [...baseMessages, userMessage];

      try {
        const formatMessages = (msgs: typeof conversationHistory) => {
          return msgs.map((m) => {
            if (
              m.role === "assistant" &&
              m.thinking &&
              includeReasoningInContext
            ) {
              return {
                role: m.role,
                content: `<think>${m.thinking}</think>${m.content}`,
              };
            }
            return {
              role: m.role,
              content: m.content,
            };
          });
        };

        const messagesToSend = [
          { role: "system" as const, content: chatSettings.systemPrompt },
          ...formatMessages(conversationHistory),
        ];

        const abortController = new AbortController();
        abortControllerRef.current = abortController;

        const clientReqId = createClientRequestId();
        activeRequestIdRef.current = clientReqId;
        setActiveRequestId(clientReqId);
        setHasFirstToken(false);

        const response = await fetch(`${pubUrl}/api/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Request-ID": clientReqId,
            "X-Session-ID": convId,
          },
          credentials: "include",
          body: JSON.stringify({
            key_id: selectedKeyId,
            model: chatSettings.selectedModel,
            messages: messagesToSend,
            stream: true,
          }),
          signal: abortController.signal,
        });

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          throw new Error(
            errorData.error?.message || `Request failed: ${response.status}`,
          );
        }

        const reader = response.body?.getReader();
        if (!reader) {
          throw new Error("Streaming not supported");
        }
        readerRef.current = reader;

        const decoder = new TextDecoder();
        let buffer = "";
        let usageParsed = false;
        let lastUsageData: {
          prompt_tokens: number;
          completion_tokens: number;
          total_tokens: number;
        } | null = null;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data: ")) continue;
            const data = trimmed.slice(6);
            if (data === "[DONE]") continue;

            if (!usageParsed && data.includes('"usage"')) {
              try {
                const parsed = JSON.parse(data);
                const usage = parsed.usage;
                if (usage) {
                  lastUsageData = {
                    prompt_tokens: usage.prompt_tokens || 0,
                    completion_tokens: usage.completion_tokens || 0,
                    total_tokens: usage.total_tokens || 0,
                  };
                  setLastUsage({
                    promptTokens: lastUsageData.prompt_tokens,
                    completionTokens: lastUsageData.completion_tokens,
                    totalTokens: lastUsageData.total_tokens,
                  });
                  usageParsed = true;
                }
              } catch {
                // Not a usage line, continue
              }
            }

            try {
              const parsed = JSON.parse(data);
              const delta = parsed.choices?.[0]?.delta;
              if (!delta) continue;

              const reasoning = delta.reasoning || delta.reasoning_content;
              const contentDelta = delta.content;

              if (reasoning || contentDelta) {
                if (firstTokenTimeRef.current === 0) {
                  firstTokenTimeRef.current = Date.now();
                  setHasFirstToken(true);
                }
                const lastIdx = workingMessages.length - 1;
                const msg = workingMessages[lastIdx];

                let newContent = msg.content;
                let newThinking = msg.thinking || "";

                if (contentDelta) {
                  const thinkStart = contentDelta.indexOf("<think>");
                  const thinkEnd = contentDelta.lastIndexOf("</think>");

                  if (
                    thinkStart !== -1 &&
                    thinkEnd !== -1 &&
                    thinkEnd > thinkStart
                  ) {
                    const beforeThinking = contentDelta.slice(0, thinkStart);
                    const thinkingContent = contentDelta.slice(
                      thinkStart + 7,
                      thinkEnd,
                    );
                    const afterThinking = contentDelta.slice(thinkEnd + 8);

                    if (beforeThinking) {
                      newContent = newContent + beforeThinking;
                    }
                    if (thinkingContent) {
                      newThinking = newThinking + thinkingContent;
                    }
                    if (afterThinking) {
                      newContent = newContent + afterThinking;
                    }
                  } else {
                    newContent = newContent + contentDelta;
                  }
                }

                if (reasoning) {
                  newThinking = newThinking + reasoning;
                }

                const estimatedCompletionTokens = Math.max(
                  0,
                  Math.round(
                    (newContent.length + (newThinking?.length || 0)) / 4,
                  ),
                );

                workingMessages[lastIdx] = {
                  ...msg,
                  content: newContent,
                  thinking: newThinking || undefined,
                  completionTokens: estimatedCompletionTokens,
                };

                const snapshotMsgs = [...workingMessages];
                setConversations((prev) => {
                  const conv = prev[convId];
                  if (!conv) return prev;
                  return {
                    ...prev,
                    [convId]: {
                      ...conv,
                      messages: snapshotMsgs,
                      updatedAt: Date.now(),
                    },
                  };
                });
              }
            } catch {
              // Skip malformed JSON
            }
          }
        }

        // Finalize the message
        const endTime = Date.now();
        const promptSeconds =
          firstTokenTimeRef.current > 0
            ? Math.round(
                ((firstTokenTimeRef.current - streamStartTimeRef.current) /
                  1000) *
                  10,
              ) / 10
            : undefined;
        const completionSeconds =
          firstTokenTimeRef.current > 0
            ? Math.round(((endTime - firstTokenTimeRef.current) / 1000) * 10) /
              10
            : undefined;

        const lastIdx = workingMessages.length - 1;
        workingMessages[lastIdx] = {
          ...workingMessages[lastIdx],
          promptTokens: lastUsageData?.prompt_tokens || 0,
          completionTokens:
            lastUsageData?.completion_tokens ||
            workingMessages[lastIdx].completionTokens ||
            0,
          promptSeconds,
          completionSeconds,
        };

        const finalMsgs = [...workingMessages];
        setConversations((prev) => {
          const conv = prev[convId];
          if (!conv) return prev;
          return {
            ...prev,
            [convId]: {
              ...conv,
              title: nextTitle,
              messages: finalMsgs,
              updatedAt: Date.now(),
            },
          };
        });

        await persistMessagesToServer(
          convId,
          finalMsgs,
          nextTitle,
          chatSettings.selectedModel,
        );

        firstTokenTimeRef.current = 0;
        streamStartTimeRef.current = 0;
      } catch (e: any) {
        const lastIdx = workingMessages.length - 1;
        if (e.name === "AbortError") {
          if (
            workingMessages[lastIdx]?.role === "assistant" &&
            !workingMessages[lastIdx].content
          ) {
            workingMessages[lastIdx] = {
              ...workingMessages[lastIdx],
              content: "Generation cancelled.",
            };
          }
        } else {
          setError(e.message || "Failed to send message");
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

        const finalMsgs = [...workingMessages];
        setConversations((prev) => {
          const conv = prev[convId];
          if (!conv) return prev;
          return {
            ...prev,
            [convId]: {
              ...conv,
              messages: finalMsgs,
              updatedAt: Date.now(),
            },
          };
        });
        await persistMessagesToServer(
          convId,
          finalMsgs,
          nextTitle,
          chatSettings.selectedModel,
        );
      } finally {
        abortControllerRef.current = null;
        readerRef.current = null;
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
      chatSettings.systemPrompt,
      includeReasoningInContext,
      createConversationOnServer,
      unarchiveConversation,
      persistMessagesToServer,
    ],
  );

  const clearHistory = useCallback(() => {
    if (activeConversationId) {
      archiveConversation(activeConversationId);
    }
  }, [activeConversationId, archiveConversation]);

  /** Appends an assistant message with attached images to the active conv. */
  const appendImageMessage = useCallback(
    (convId: string, assets: Array<{ assetId: string; url: string; width?: number | null; height?: number | null }>) => {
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
        return { ...prev, [convId]: { ...conv, messages: [...conv.messages, next] } };
      });
    },
    [],
  );

  /**
   * P4.4 — Fire a text-to-image request against /api/images/generations with
   * the current conversationId so the backend appends an `image_artifact`
   * event. The returned assets are appended to the thread locally.
   */
  const generateImageInline = useCallback(
    async (opts: { prompt: string; conversationId?: string; model?: string } & Record<string, unknown>) => {
      const convId = opts.conversationId ?? activeConversationId;
      if (!convId) throw new Error("No active conversation");
      const res = await fetch(`${pubUrl}/api/images/generations`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...opts, conversationId: convId }),
      });
      if (!res.ok) {
        const t = await res.text().catch(() => "");
        throw new Error(`Image generation failed (${res.status}): ${t}`);
      }
      const data = (await res.json()) as any;
      appendImageMessage(convId, data.assets || []);
    },
    [activeConversationId],
  );

  /**
   * P4.4 — Same as generateImageInline but calls /api/images/edits.
   */
  const editImageInline = useCallback(
    async (opts: { images: any[]; prompt: string; mask?: string; conversationId?: string } & Record<string, unknown>) => {
      const convId = opts.conversationId ?? activeConversationId;
      if (!convId) throw new Error("No active conversation");
      const res = await fetch(`${pubUrl}/api/images/edits`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...opts, conversationId: convId }),
      });
      if (!res.ok) {
        const t = await res.text().catch(() => "");
        throw new Error(`Image edit failed (${res.status}): ${t}`);
      }
      const data = (await res.json()) as any;
      appendImageMessage(convId, data.assets || []);
    },
    [activeConversationId],
  );

  /** Upload a File via POST /api/media and return its asset descriptor. */
  const attachFileToConversation = useCallback(
    async (file: File, conversationId: string) => {
      const b64 = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onloadend = () => resolve(r.result as string);
        r.onerror = reject;
        r.readAsDataURL(file);
      });

      const res = await fetch(`${pubUrl}/api/media`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "upload",
          conversationId,
          mimeType: file.type || "image/png",
          data: b64,
        }),
      });
      if (!res.ok) throw new Error(`Upload failed (${res.status})`);
      return (await res.json()) as { assetId: string; url: string; mimeType: string; width: number | null; height: number | null };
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
    if (readerRef.current) {
      readerRef.current.releaseLock();
      readerRef.current = null;
    }
    if (reqIdToCancel) {
      fetch(
        `${pubUrl}/api/flex-telemetry/jobs/${encodeURIComponent(reqIdToCancel)}/cancel`,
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

  const scrollState: ChatScrollState = {
    targetMessageIndex: 0,
    previousScrollTop: 0,
  };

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
        includeReasoningInContext,
        setIncludeReasoningInContext,
        chatSettings,
        setChatSettings,
        availableModels,
        inputContent,
        setInputContent,
        revertToMessage,
        forkConversation,
        sendMessage,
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
