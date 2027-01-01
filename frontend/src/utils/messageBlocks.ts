import type {
  ChatMessageBlock,
  ChatMessageItem,
  ToolCallItem,
} from "../types/chat";

function nextBlockId(blocks: ChatMessageBlock[]): string {
  return `blk-${blocks.length}`;
}

export function appendThinkingBlockDelta(
  blocks: ChatMessageBlock[] | undefined,
  delta: string,
): ChatMessageBlock[] {
  const list = blocks ? [...blocks] : [];
  if (!delta) return list;
  const last = list[list.length - 1];
  if (last && last.type === "thinking") {
    list[list.length - 1] = { ...last, content: last.content + delta };
    return list;
  }
  list.push({ type: "thinking", id: nextBlockId(list), content: delta });
  return list;
}

export function appendTextBlockDelta(
  blocks: ChatMessageBlock[] | undefined,
  delta: string,
): ChatMessageBlock[] {
  const list = blocks ? [...blocks] : [];
  if (!delta) return list;
  const last = list[list.length - 1];
  if (last && last.type === "text") {
    list[list.length - 1] = { ...last, content: last.content + delta };
    return list;
  }
  list.push({ type: "text", id: nextBlockId(list), content: delta });
  return list;
}

export function appendToolCallBlock(
  blocks: ChatMessageBlock[] | undefined,
  toolCall: ToolCallItem,
): ChatMessageBlock[] {
  const list = blocks ? [...blocks] : [];
  const last = list[list.length - 1];
  if (last && last.type === "tool_group") {
    list[list.length - 1] = {
      ...last,
      toolCalls: [...last.toolCalls, toolCall],
    };
    return list;
  }
  list.push({
    type: "tool_group",
    id: nextBlockId(list),
    toolCalls: [toolCall],
  });
  return list;
}

export function updateToolResultInBlocks(
  blocks: ChatMessageBlock[] | undefined,
  result: {
    id: string;
    ok: boolean;
    summary: string;
    output?: ToolCallItem["output"];
  },
): ChatMessageBlock[] | undefined {
  if (!blocks || blocks.length === 0) return blocks;
  let changed = false;
  const next = blocks.map((block) => {
    if (block.type !== "tool_group") return block;
    let groupChanged = false;
    const updatedCalls = block.toolCalls.map((tc) => {
      if (tc.id !== result.id) return tc;
      groupChanged = true;
      return {
        ...tc,
        status: (result.ok ? "done" : "error") as "done" | "error",
        ok: result.ok,
        summary: result.summary,
        ...(result.output ? { output: result.output } : {}),
      };
    });
    if (!groupChanged) return block;
    changed = true;
    return { ...block, toolCalls: updatedCalls };
  });
  return changed ? next : blocks;
}

/**
 * Resolves the chronological blocks to render for an assistant message.
 * - Uses `message.blocks` when available, or synthesizes the legacy order
 *   (`thinking` -> `tool_group` -> `text`) for older persisted messages.
 * - Honors `showThinkingBlocks`; when hidden, adjacent `tool_group` blocks
 *   that were only separated by hidden thinking are coalesced into a single
 *   bundle while preserving order around any interleaved text blocks.
 */
export function resolveRenderableBlocks(
  message: Pick<ChatMessageItem, "blocks" | "thinking" | "toolCalls" | "content">,
  showThinkingBlocks: boolean,
): ChatMessageBlock[] {
  const source: ChatMessageBlock[] = [];

  if (message.blocks && message.blocks.length > 0) {
    source.push(...message.blocks);
  } else {
    if (message.thinking) {
      source.push({
        type: "thinking",
        id: "legacy-thinking",
        content: message.thinking,
      });
    }
    if (message.toolCalls && message.toolCalls.length > 0) {
      source.push({
        type: "tool_group",
        id: "legacy-tools",
        toolCalls: message.toolCalls,
      });
    }
    if (message.content) {
      source.push({
        type: "text",
        id: "legacy-text",
        content: message.content,
      });
    }
  }

  const visible: ChatMessageBlock[] = [];
  for (const block of source) {
    if (block.type === "thinking") {
      if (!showThinkingBlocks || !block.content) continue;
      visible.push(block);
      continue;
    }
    if (block.type === "text") {
      if (!block.content) continue;
      visible.push(block);
      continue;
    }
    if (block.type === "tool_group") {
      if (!block.toolCalls || block.toolCalls.length === 0) continue;
      const prev = visible[visible.length - 1];
      if (prev && prev.type === "tool_group") {
        visible[visible.length - 1] = {
          ...prev,
          toolCalls: [...prev.toolCalls, ...block.toolCalls],
        };
      } else {
        visible.push(block);
      }
    }
  }

  return visible;
}
