import {
  DocumentFormat,
  getDocumentForUser,
  sanitizeFilename,
  saveDocumentArtifact,
  toDocumentSummary,
} from "../documentStore";
import { estimateDocumentTokens } from "../documentParser";
import { ToolDefinition, ToolRegistry } from "./registry";
import {
  readConversationExcerptTool,
  searchConversationsTool,
} from "./archiveTools";
import {
  memoryForgetTool,
  memoryListTool,
  memorySaveTool,
} from "./memoryTools";
import {
  editImageTool,
  generateImageTool,
  listCapabilitiesTool,
} from "./localActionTools";
import {
  publishWorkspaceFileTool,
  publishWorkspaceImageTool,
  workspaceEditTool,
  workspaceListTool,
  workspaceReadTool,
  workspaceRunTool,
  workspaceWriteTool,
} from "./workspaceTools";
import { isSandboxExecutionEnabled } from "../sandboxClient";

const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024; // 2 MB text deliverable ceiling

const ARTIFACT_FORMAT_META: Record<
  string,
  { format: DocumentFormat; mimeType: string; ext: string }
> = {
  md: { format: "md", mimeType: "text/markdown; charset=utf-8", ext: ".md" },
  markdown: { format: "md", mimeType: "text/markdown; charset=utf-8", ext: ".md" },
  txt: { format: "txt", mimeType: "text/plain; charset=utf-8", ext: ".txt" },
  csv: { format: "csv", mimeType: "text/csv; charset=utf-8", ext: ".csv" },
  json: { format: "json", mimeType: "application/json; charset=utf-8", ext: ".json" },
  html: { format: "html", mimeType: "text/html; charset=utf-8", ext: ".html" },
  svg: { format: "svg", mimeType: "image/svg+xml; charset=utf-8", ext: ".svg" },
};

export const createArtifactTool: ToolDefinition = {
  name: "create_artifact",
  description:
    "Create a downloadable document artifact (Markdown, plain text, CSV, JSON, HTML, or SVG) saved to this conversation. Users can download it directly or convert it to DOCX, PDF, or XLSX from the UI.",
  parameters: {
    type: "object",
    properties: {
      filename: {
        type: "string",
        description: "Filename with extension, e.g. 'quarterly-summary.md', 'budget.csv', or 'chart.svg'.",
      },
      format: {
        type: "string",
        enum: ["md", "txt", "csv", "json", "html", "svg"],
        description: "Format of the authored content.",
      },
      content: {
        type: "string",
        description: "Full text content of the deliverable.",
      },
      title: {
        type: "string",
        description: "Optional human-readable title for the deliverable card.",
      },
    },
    required: ["filename", "format", "content"],
  },
  execute(ctx, args) {
    const rawFormat = typeof args.format === "string" ? args.format.trim().toLowerCase() : "md";
    const meta = ARTIFACT_FORMAT_META[rawFormat];
    if (!meta) {
      return {
        ok: false,
        summary: `Unsupported artifact format "${rawFormat}". Use md, txt, csv, json, or html.`,
        data: null,
      };
    }

    const content = typeof args.content === "string" ? args.content : "";
    if (!content.trim()) {
      return {
        ok: false,
        summary: "Artifact content cannot be empty.",
        data: null,
      };
    }

    const buf = Buffer.from(content, "utf8");
    if (buf.length > MAX_ARTIFACT_BYTES) {
      return {
        ok: false,
        summary: "Artifact content exceeds the 2 MB limit.",
        data: null,
      };
    }

    let filename = sanitizeFilename(
      typeof args.filename === "string" ? args.filename : `artifact${meta.ext}`,
      `artifact${meta.ext}`,
    );
    if (!filename.toLowerCase().endsWith(meta.ext)) {
      filename = `${filename}${meta.ext}`;
    }

    const title =
      typeof args.title === "string" && args.title.trim()
        ? args.title.trim().slice(0, 160)
        : undefined;

    const saved = saveDocumentArtifact({
      userId: ctx.userId,
      conversationId: ctx.conversationId,
      turnId: ctx.turnId,
      direction: "generated",
      filename,
      mimeType: meta.mimeType,
      format: meta.format,
      data: buf,
      extractedText: content,
      estimatedTokens: estimateDocumentTokens(content),
      metadata: {
        ...(title ? { title } : {}),
        charCount: content.length,
        lineCount: content.split("\n").length,
      },
    });

    const summaryObj = toDocumentSummary(saved, 4000);
    ctx.onArtifactCreated?.(summaryObj);

    return {
      ok: true,
      summary: `Created ${saved.filename} (${saved.sizeBytes} bytes)`,
      data: {
        artifactId: saved.id,
        filename: saved.filename,
        format: saved.format,
        sizeBytes: saved.sizeBytes,
        downloadUrl: saved.downloadUrl,
      },
    };
  },
};

export const searchDocumentTool: ToolDefinition = {
  name: "search_document",
  description:
    "Search an attached user-uploaded document for matching keywords or phrases and return bounded snippets with character offsets.",
  parameters: {
    type: "object",
    properties: {
      documentId: {
        type: "string",
        description: "The document ID from the attached document manifest (e.g. 'doc-...').",
      },
      query: {
        type: "string",
        description: "Keyword or phrase to search for (case-insensitive).",
      },
      maxMatches: {
        type: "integer",
        description: "Maximum number of snippet matches to return (1-20, default 8).",
      },
    },
    required: ["documentId", "query"],
  },
  execute(ctx, args) {
    const documentId = typeof args.documentId === "string" ? args.documentId.trim() : "";
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (!documentId || !query) {
      return {
        ok: false,
        summary: "Both documentId and query are required.",
        data: null,
      };
    }

    const found = getDocumentForUser(documentId, ctx.userId);
    if (!found) {
      return {
        ok: false,
        summary: `Document "${documentId}" not found.`,
        data: null,
      };
    }

    const text = found.doc.extractedText || "";
    const lowerText = text.toLowerCase();
    const lowerQuery = query.toLowerCase();
    const maxMatches = Math.min(
      20,
      Math.max(1, typeof args.maxMatches === "number" ? Math.floor(args.maxMatches) : 8),
    );

    const matches: Array<{ offset: number; snippet: string }> = [];
    let searchFrom = 0;
    while (matches.length < maxMatches) {
      const idx = lowerText.indexOf(lowerQuery, searchFrom);
      if (idx === -1) break;
      const start = Math.max(0, idx - 180);
      const end = Math.min(text.length, idx + query.length + 220);
      matches.push({
        offset: idx,
        snippet: text.slice(start, end),
      });
      searchFrom = idx + Math.max(1, query.length);
    }

    return {
      ok: true,
      summary: `Found ${matches.length} match${matches.length === 1 ? "" : "es"} in ${found.doc.filename}`,
      data: {
        documentId: found.doc.id,
        filename: found.doc.filename,
        totalChars: text.length,
        matchCount: matches.length,
        matches,
      },
    };
  },
};

export const readDocumentSectionTool: ToolDefinition = {
  name: "read_document_section",
  description:
    "Read a bounded character range from an attached user-uploaded document (useful when a document was too large to inject in full).",
  parameters: {
    type: "object",
    properties: {
      documentId: {
        type: "string",
        description: "The document ID from the attached document manifest (e.g. 'doc-...').",
      },
      startOffset: {
        type: "integer",
        description: "0-based character offset to start reading from (default 0).",
      },
      maxChars: {
        type: "integer",
        description: "Number of characters to read (default 8000, max 16000).",
      },
    },
    required: ["documentId"],
  },
  execute(ctx, args) {
    const documentId = typeof args.documentId === "string" ? args.documentId.trim() : "";
    if (!documentId) {
      return { ok: false, summary: "documentId is required.", data: null };
    }

    const found = getDocumentForUser(documentId, ctx.userId);
    if (!found) {
      return {
        ok: false,
        summary: `Document "${documentId}" not found.`,
        data: null,
      };
    }

    const text = found.doc.extractedText || "";
    const startOffset = Math.min(
      text.length,
      Math.max(0, typeof args.startOffset === "number" ? Math.floor(args.startOffset) : 0),
    );
    const maxChars = Math.min(
      16_000,
      Math.max(500, typeof args.maxChars === "number" ? Math.floor(args.maxChars) : 8_000),
    );
    const endOffset = Math.min(text.length, startOffset + maxChars);
    const slice = text.slice(startOffset, endOffset);

    return {
      ok: true,
      summary: `Read chars ${startOffset}-${endOffset} of ${found.doc.filename}`,
      data: {
        documentId: found.doc.id,
        filename: found.doc.filename,
        totalChars: text.length,
        startOffset,
        endOffset,
        hasMore: endOffset < text.length,
        text: slice,
      },
    };
  },
};

export function buildDefaultHarnessToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register(createArtifactTool);
  registry.register(searchDocumentTool);
  registry.register(readDocumentSectionTool);
  registry.register(searchConversationsTool);
  registry.register(readConversationExcerptTool);
  registry.register(memoryListTool);
  registry.register(memorySaveTool);
  registry.register(memoryForgetTool);
  registry.register(listCapabilitiesTool);
  registry.register(generateImageTool);
  registry.register(editImageTool);
  registry.register(workspaceListTool);
  registry.register(workspaceReadTool);
  registry.register(workspaceWriteTool);
  registry.register(workspaceEditTool);
  if (isSandboxExecutionEnabled()) {
    registry.register(workspaceRunTool);
    registry.register(publishWorkspaceImageTool);
  }
  registry.register(publishWorkspaceFileTool);
  return registry;
}
