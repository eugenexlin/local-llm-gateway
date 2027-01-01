import type { Conversation } from "../types/chat";

function sanitizeExportStem(rawTitle: string): string {
  const cleaned = (rawTitle || "conversation")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return cleaned || "conversation";
}

function triggerBlobDownload(
  content: string,
  filename: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function formatConversationAsMarkdown(conv: Conversation): string {
  const lines: string[] = [];
  lines.push(`# ${conv.title || "Conversation"}`);
  lines.push("");
  lines.push(`- **Conversation ID:** \`${conv.id}\``);
  if (conv.model) lines.push(`- **Model:** \`${conv.model}\``);
  lines.push(`- **Exported:** ${new Date().toISOString()}`);
  lines.push("");
  lines.push("---");
  lines.push("");

  for (const msg of conv.messages) {
    const roleLabel =
      msg.role === "user"
        ? "User"
        : msg.role === "assistant"
          ? "Assistant"
          : "System";
    const timeStr = msg.timestamp
      ? new Date(msg.timestamp).toLocaleString()
      : "";

    lines.push(`## ${roleLabel}${timeStr ? ` (${timeStr})` : ""}`);
    lines.push("");

    if (msg.role === "assistant" && msg.blocks && msg.blocks.length > 0) {
      for (const block of msg.blocks) {
        if (block.type === "thinking" && block.content.trim()) {
          lines.push("<details>");
          lines.push("<summary>Thinking</summary>");
          lines.push("");
          lines.push(block.content.trim());
          lines.push("");
          lines.push("</details>");
          lines.push("");
        } else if (block.type === "tool_group" && block.toolCalls.length > 0) {
          lines.push(
            `> Tools: ${block.toolCalls
              .map((t) => `\`${t.name}\`${t.summary ? ` (${t.summary})` : ""}`)
              .join("; ")}`,
          );
          lines.push("");
        } else if (block.type === "text" && block.content.trim()) {
          lines.push(block.content.trim());
          lines.push("");
        }
      }
    } else {
      if (msg.thinking?.trim()) {
        lines.push("<details>");
        lines.push("<summary>Thinking</summary>");
        lines.push("");
        lines.push(msg.thinking.trim());
        lines.push("");
        lines.push("</details>");
        lines.push("");
      }
      if (msg.content.trim()) {
        lines.push(msg.content.trim());
        lines.push("");
      }
    }

    if (msg.artifacts && msg.artifacts.length > 0) {
      lines.push(
        `*Artifacts: ${msg.artifacts.map((a) => a.filename).join(", ")}*`,
      );
      lines.push("");
    }
  }

  return lines.join("\n");
}

export function exportConversationToFile(
  conv: Conversation,
  format: "md" | "json",
): void {
  const stem = sanitizeExportStem(conv.title);
  if (format === "json") {
    const payload = {
      id: conv.id,
      title: conv.title,
      model: conv.model,
      profileId: conv.profileId,
      createdAt: conv.createdAt,
      updatedAt: conv.updatedAt,
      exportedAt: Date.now(),
      messages: conv.messages,
    };
    triggerBlobDownload(
      JSON.stringify(payload, null, 2),
      `${stem}.json`,
      "application/json;charset=utf-8",
    );
    return;
  }

  const md = formatConversationAsMarkdown(conv);
  triggerBlobDownload(md, `${stem}.md`, "text/markdown;charset=utf-8");
}
