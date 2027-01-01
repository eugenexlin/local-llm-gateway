import {
  editScratchFile,
  listScratchFiles,
  normalizeScratchRelPath,
  readScratchFile,
  writeScratchFile,
} from "../scratchStore";
import { buildReadOnlyUploadsSnapshot } from "../sandboxClient";
import { ToolDefinition } from "./registry";

export {
  publishWorkspaceFileTool,
  publishWorkspaceImageTool,
  workspaceRunTool,
} from "./workspaceExecTools";

export const workspaceListTool: ToolDefinition = {
  name: "workspace_list",
  description:
    "List files in this conversation's private server-side scratch workspace along with read-only uploaded files available under uploads/.",
  parameters: {
    type: "object",
    properties: {},
  },
  execute(ctx) {
    const scratchFiles = listScratchFiles(ctx.userId, ctx.conversationId);
    const { manifest: uploads } = buildReadOnlyUploadsSnapshot(
      ctx.userId,
      ctx.conversationId,
    );

    const totalScratchBytes = scratchFiles.reduce(
      (sum, f) => sum + f.sizeBytes,
      0,
    );
    return {
      ok: true,
      summary: `${scratchFiles.length} workspace file${scratchFiles.length === 1 ? "" : "s"}, ${uploads.length} upload${uploads.length === 1 ? "" : "s"}`,
      data: {
        files: scratchFiles.map((f) => ({
          path: f.path,
          sizeBytes: f.sizeBytes,
        })),
        uploads: uploads.map((u) => ({
          path: u.virtualPath,
          originalFilename: u.originalFilename,
          format: u.format,
          sizeBytes: u.sizeBytes,
          extracted: u.extracted,
        })),
        totalScratchBytes,
      },
    };
  },
};

export const workspaceReadTool: ToolDefinition = {
  name: "workspace_read",
  description:
    "Read a bounded line range from a file in the private conversation workspace or a read-only file under uploads/.",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description:
          "Relative path inside the workspace (e.g. 'notes.md', 'out/summary.csv', or 'uploads/data.csv').",
      },
      startLine: {
        type: "integer",
        description: "1-based line number to start reading from (default 1).",
      },
      maxLines: {
        type: "integer",
        description: "Maximum lines to read (1-500, default 200).",
      },
    },
    required: ["path"],
  },
  execute(ctx, args) {
    const rawPath = typeof args.path === "string" ? args.path.trim() : "";
    if (!rawPath) {
      return { ok: false, summary: "path is required.", data: null };
    }

    try {
      const normalized = normalizeScratchRelPath(rawPath, {
        allowUploadsPrefix: true,
      });

      if (normalized.toLowerCase().startsWith("uploads/")) {
        const { readOnlyFiles } = buildReadOnlyUploadsSnapshot(
          ctx.userId,
          ctx.conversationId,
        );
        const matchKey = Object.keys(readOnlyFiles).find(
          (k) => k.toLowerCase() === normalized.toLowerCase(),
        );
        if (!matchKey) {
          return {
            ok: false,
            summary: `Upload file "${normalized}" not found.`,
            data: null,
          };
        }
        const rawText = readOnlyFiles[matchKey];
        const lines = rawText.split(/\r?\n/);
        const totalLines = lines.length;
        const startLine = Math.max(
          1,
          Math.min(
            totalLines,
            typeof args.startLine === "number" ? Math.floor(args.startLine) : 1,
          ),
        );
        const maxLines = Math.max(
          1,
          Math.min(
            500,
            typeof args.maxLines === "number" ? Math.floor(args.maxLines) : 200,
          ),
        );
        const slice = lines.slice(startLine - 1, startLine - 1 + maxLines);
        let content = slice.join("\n");
        let truncated = false;
        if (content.length > 16_000) {
          content = content.slice(0, 16_000);
          truncated = true;
        }
        const endLine = startLine + slice.length - 1;
        return {
          ok: true,
          summary: `Read lines ${startLine}-${endLine} of ${matchKey}`,
          data: {
            path: matchKey,
            readOnly: true,
            totalLines,
            totalChars: rawText.length,
            startLine,
            endLine,
            hasMore: endLine < totalLines || truncated,
            content,
          },
        };
      }

      const result = readScratchFile(ctx.userId, ctx.conversationId, normalized, {
        startLine: typeof args.startLine === "number" ? args.startLine : 1,
        maxLines: typeof args.maxLines === "number" ? args.maxLines : 200,
      });
      return {
        ok: true,
        summary: `Read lines ${result.startLine}-${result.endLine} of ${result.path}`,
        data: result,
      };
    } catch (err: any) {
      return {
        ok: false,
        summary: err?.message || "Failed to read workspace file.",
        data: null,
      };
    }
  },
};

export const workspaceWriteTool: ToolDefinition = {
  name: "workspace_write",
  description:
    "Create or overwrite a UTF-8 file in this conversation's private server-side scratch workspace (e.g. Python scripts, working notes, AGENTS.md, or intermediate data). Users cannot see workspace files directly; use publish_workspace_file to share a final deliverable.",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description:
          "Relative file path inside the workspace (e.g. 'analyze.py', 'data/clean.csv', 'AGENTS.md').",
      },
      content: {
        type: "string",
        description: "Full UTF-8 text content to write.",
      },
    },
    required: ["path", "content"],
  },
  execute(ctx, args) {
    const rawPath = typeof args.path === "string" ? args.path.trim() : "";
    const content = typeof args.content === "string" ? args.content : "";
    if (!rawPath) {
      return { ok: false, summary: "path is required.", data: null };
    }

    try {
      const entry = writeScratchFile(
        ctx.userId,
        ctx.conversationId,
        rawPath,
        content,
      );
      return {
        ok: true,
        summary: `Wrote ${entry.path} (${entry.sizeBytes} bytes)`,
        data: { path: entry.path, sizeBytes: entry.sizeBytes },
      };
    } catch (err: any) {
      return {
        ok: false,
        summary: err?.message || "Failed to write workspace file.",
        data: null,
      };
    }
  },
};

export const workspaceEditTool: ToolDefinition = {
  name: "workspace_edit",
  description:
    "Apply a targeted exact search-and-replace edit to an existing file in the private conversation workspace.",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Relative path to the existing workspace file.",
      },
      target: {
        type: "string",
        description: "Exact existing text to replace.",
      },
      replacement: {
        type: "string",
        description: "Replacement text.",
      },
      replaceAll: {
        type: "boolean",
        description:
          "Replace every occurrence instead of only the first (default false).",
      },
    },
    required: ["path", "target", "replacement"],
  },
  execute(ctx, args) {
    const rawPath = typeof args.path === "string" ? args.path.trim() : "";
    const target = typeof args.target === "string" ? args.target : "";
    const replacement =
      typeof args.replacement === "string" ? args.replacement : "";
    if (!rawPath || !target) {
      return {
        ok: false,
        summary: "Both path and non-empty target are required.",
        data: null,
      };
    }

    try {
      const { entry, replacements } = editScratchFile(
        ctx.userId,
        ctx.conversationId,
        rawPath,
        { target, replacement, replaceAll: Boolean(args.replaceAll) },
      );
      return {
        ok: true,
        summary: `Updated ${entry.path} (${replacements} replacement${replacements === 1 ? "" : "s"})`,
        data: {
          path: entry.path,
          sizeBytes: entry.sizeBytes,
          replacements,
        },
      };
    } catch (err: any) {
      return {
        ok: false,
        summary: err?.message || "Failed to edit workspace file.",
        data: null,
      };
    }
  },
};
