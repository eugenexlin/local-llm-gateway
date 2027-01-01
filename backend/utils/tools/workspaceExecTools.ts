import path from "path";
import {
  DocumentFormat,
  sanitizeFilename,
  saveDocumentArtifact,
  toDocumentSummary,
} from "../documentStore";
import { estimateDocumentTokens } from "../documentParser";
import {
  applyScratchDelta,
  loadScratchSnapshot,
  normalizeScratchRelPath,
  readScratchFileBuffer,
  readScratchFileRaw,
  writeScratchBinaryFile,
} from "../scratchStore";
import { saveMediaAsset } from "../mediaStore";
import {
  buildReadOnlyUploadsSnapshot,
  executeInSandbox,
} from "../sandboxClient";
import { ToolDefinition } from "./registry";

const MAX_PUBLISH_BYTES = 2 * 1024 * 1024;

const PUBLISH_FORMAT_META: Record<
  string,
  { format: DocumentFormat; mimeType: string; ext: string }
> = {
  md: { format: "md", mimeType: "text/markdown; charset=utf-8", ext: ".md" },
  markdown: {
    format: "md",
    mimeType: "text/markdown; charset=utf-8",
    ext: ".md",
  },
  txt: { format: "txt", mimeType: "text/plain; charset=utf-8", ext: ".txt" },
  csv: { format: "csv", mimeType: "text/csv; charset=utf-8", ext: ".csv" },
  json: {
    format: "json",
    mimeType: "application/json; charset=utf-8",
    ext: ".json",
  },
  html: { format: "html", mimeType: "text/html; charset=utf-8", ext: ".html" },
  svg: { format: "svg", mimeType: "image/svg+xml; charset=utf-8", ext: ".svg" },
};

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

const MAX_TOOL_CARD_STDIO_CHARS = 4000;

function inferPublishFormat(
  filePath: string,
  explicitFormat?: string,
): { format: DocumentFormat; mimeType: string; ext: string } | null {
  if (explicitFormat && explicitFormat.trim()) {
    return PUBLISH_FORMAT_META[explicitFormat.trim().toLowerCase()] || null;
  }
  const ext = path.extname(filePath).toLowerCase().replace(/^\./, "");
  return PUBLISH_FORMAT_META[ext] || PUBLISH_FORMAT_META.txt;
}

export const workspaceRunTool: ToolDefinition = {
  name: "workspace_run",
  description:
    "Execute a Python 3 script from the private workspace inside an isolated, network-disabled ephemeral container. Uploaded conversation files are readable under uploads/. Any UTF-8 files created or modified by the script are saved back to the workspace.",
  parameters: {
    type: "object",
    properties: {
      scriptPath: {
        type: "string",
        description:
          "Relative path to a Python script in the workspace (e.g. 'analyze.py'). Write it first with workspace_write.",
      },
      args: {
        type: "array",
        items: { type: "string" },
        description: "Optional command-line arguments passed to the script.",
      },
      timeoutMs: {
        type: "integer",
        description:
          "Execution timeout in milliseconds (default 10000, max 30000).",
      },
    },
    required: ["scriptPath"],
  },
  async execute(ctx, args) {
    const rawScript =
      typeof args.scriptPath === "string" ? args.scriptPath.trim() : "";
    if (!rawScript) {
      return { ok: false, summary: "scriptPath is required.", data: null };
    }

    let scriptPath: string;
    try {
      scriptPath = normalizeScratchRelPath(rawScript);
    } catch (err: any) {
      return {
        ok: false,
        summary: err?.message || "Invalid scriptPath.",
        data: null,
      };
    }

    const { files, skipped } = loadScratchSnapshot(
      ctx.userId,
      ctx.conversationId,
    );
    if (!(scriptPath in files)) {
      return {
        ok: false,
        summary: `Script "${scriptPath}" not found in workspace. Write it first with workspace_write.`,
        data: null,
      };
    }

    const { readOnlyFiles } = buildReadOnlyUploadsSnapshot(
      ctx.userId,
      ctx.conversationId,
    );
    const scriptArgs = Array.isArray(args.args)
      ? args.args.slice(0, 32).map((a) => String(a))
      : [];
    const timeoutMs =
      typeof args.timeoutMs === "number"
        ? Math.max(500, Math.min(30_000, Math.floor(args.timeoutMs)))
        : 10_000;

    try {
      const result = await executeInSandbox(
        {
          userId: ctx.userId,
          scriptPath,
          args: scriptArgs,
          files,
          readOnlyFiles,
          timeoutMs,
        },
        ctx.signal,
      );

      const delta = applyScratchDelta(
        ctx.userId,
        ctx.conversationId,
        result.files,
        result.deletedPaths,
      );

      for (const [rawImgPath, b64] of Object.entries(result.binaryFiles || {})) {
        const ext = path.extname(rawImgPath).toLowerCase();
        if (!IMAGE_MIME_BY_EXT[ext] || typeof b64 !== "string") {
          delta.rejected.push(rawImgPath);
          continue;
        }
        try {
          const entry = writeScratchBinaryFile(
            ctx.userId,
            ctx.conversationId,
            rawImgPath,
            Buffer.from(b64, "base64"),
          );
          delta.written.push(entry.path);
        } catch {
          delta.rejected.push(rawImgPath);
        }
      }

      const warnings = [
        ...result.warnings,
        ...(skipped.length
          ? [
              `Skipped oversized workspace snapshot files: ${skipped.join(", ")}`,
            ]
          : []),
        ...(delta.rejected.length
          ? [
              `Rejected workspace outputs (quota/path): ${delta.rejected.join(", ")}`,
            ]
          : []),
      ];

      const summary = result.timedOut
        ? `${scriptPath} timed out after ${timeoutMs}ms`
        : result.ok
          ? `Ran ${scriptPath} (exit 0${delta.written.length ? `, wrote ${delta.written.length} file${delta.written.length === 1 ? "" : "s"}` : ""})`
          : `${scriptPath} exited with code ${result.exitCode}`;

      const cardStdout =
        result.stdout.length > MAX_TOOL_CARD_STDIO_CHARS
          ? result.stdout.slice(0, MAX_TOOL_CARD_STDIO_CHARS) + "\n... [truncated]"
          : result.stdout;
      const cardStderr =
        result.stderr.length > MAX_TOOL_CARD_STDIO_CHARS
          ? result.stderr.slice(0, MAX_TOOL_CARD_STDIO_CHARS) + "\n... [truncated]"
          : result.stderr;

      return {
        ok: result.ok,
        summary,
        output: {
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          ...(cardStdout ? { stdout: cardStdout } : {}),
          ...(cardStderr ? { stderr: cardStderr } : {}),
          ...(delta.written.length ? { writtenFiles: delta.written } : {}),
          ...(warnings.length ? { warnings } : {}),
        },
        data: {
          scriptPath,
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          stdout: result.stdout,
          stderr: result.stderr,
          stdoutTruncated: result.stdoutTruncated,
          stderrTruncated: result.stderrTruncated,
          writtenFiles: delta.written,
          deletedFiles: delta.deleted,
          ...(warnings.length ? { warnings } : {}),
        },
      };
    } catch (err: any) {
      return {
        ok: false,
        summary: err?.message || "Sandbox execution failed.",
        data: null,
      };
    }
  },
};

export const publishWorkspaceFileTool: ToolDefinition = {
  name: "publish_workspace_file",
  description:
    "Promote a finished file from the private workspace into a user-visible downloadable artifact card (Markdown, plain text, CSV, JSON, HTML, or SVG). Prefer this over create_artifact when the file was generated in the workspace.",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description:
          "Relative path to the workspace file to publish (e.g. 'out/report.csv' or 'out/chart.svg').",
      },
      filename: {
        type: "string",
        description: "Optional downloadable filename override.",
      },
      format: {
        type: "string",
        enum: ["md", "txt", "csv", "json", "html", "svg"],
        description:
          "Optional format override (inferred from file extension if omitted).",
      },
      title: {
        type: "string",
        description: "Optional human-readable title for the deliverable card.",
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
      const raw = readScratchFileRaw(ctx.userId, ctx.conversationId, rawPath);
      if (!raw.content.trim()) {
        return {
          ok: false,
          summary: `Workspace file "${raw.path}" is empty and cannot be published.`,
          data: null,
        };
      }
      if (raw.sizeBytes > MAX_PUBLISH_BYTES) {
        return {
          ok: false,
          summary: `Workspace file "${raw.path}" exceeds the 2 MB artifact limit.`,
          data: null,
        };
      }

      const explicitFormat =
        typeof args.format === "string" ? args.format : undefined;
      const meta = inferPublishFormat(
        typeof args.filename === "string" && args.filename.trim()
          ? args.filename.trim()
          : raw.path,
        explicitFormat,
      );
      if (!meta) {
        return {
          ok: false,
          summary: `Unsupported publish format "${explicitFormat}". Use md, txt, csv, json, or html.`,
          data: null,
        };
      }

      const defaultName = path.basename(raw.path);
      let filename = sanitizeFilename(
        typeof args.filename === "string" && args.filename.trim()
          ? args.filename.trim()
          : defaultName,
        `artifact${meta.ext}`,
      );
      if (!filename.toLowerCase().endsWith(meta.ext)) {
        filename = `${filename}${meta.ext}`;
      }

      const title =
        typeof args.title === "string" && args.title.trim()
          ? args.title.trim().slice(0, 160)
          : undefined;

      const buf = Buffer.from(raw.content, "utf8");
      const saved = saveDocumentArtifact({
        userId: ctx.userId,
        conversationId: ctx.conversationId,
        turnId: ctx.turnId,
        direction: "generated",
        filename,
        mimeType: meta.mimeType,
        format: meta.format,
        data: buf,
        extractedText: raw.content,
        estimatedTokens: estimateDocumentTokens(raw.content),
        metadata: {
          ...(title ? { title } : {}),
          sourceWorkspacePath: raw.path,
          charCount: raw.content.length,
          lineCount: raw.content.split("\n").length,
        },
      });

      const summaryObj = toDocumentSummary(saved, 4000);
      ctx.onArtifactCreated?.(summaryObj);

      return {
        ok: true,
        summary: `Published ${saved.filename} (${saved.sizeBytes} bytes)`,
        data: {
          artifactId: saved.id,
          filename: saved.filename,
          format: saved.format,
          sizeBytes: saved.sizeBytes,
          downloadUrl: saved.downloadUrl,
        },
      };
    } catch (err: any) {
      return {
        ok: false,
        summary: err?.message || "Failed to publish workspace file.",
        data: null,
      };
    }
  },
};

export const publishWorkspaceImageTool: ToolDefinition = {
  name: "publish_workspace_image",
  description:
    "Promote a generated PNG, JPEG, or WebP image (e.g. a rendered chart) from the private workspace into an inline image in the chat.",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Relative workspace path to a PNG/JPEG/WebP image (e.g. 'out/chart.png').",
      },
      title: {
        type: "string",
        description: "Optional short title or caption stored in image metadata.",
      },
    },
    required: ["path"],
  },
  execute(ctx, args) {
    const rawPath = typeof args.path === "string" ? args.path.trim() : "";
    if (!rawPath) {
      return { ok: false, summary: "path is required.", data: null };
    }
    const ext = path.extname(rawPath).toLowerCase();
    const mimeType = IMAGE_MIME_BY_EXT[ext];
    if (!mimeType) {
      return {
        ok: false,
        summary: "Only .png, .jpg, .jpeg, and .webp images can be published with publish_workspace_image. For .svg files, use publish_workspace_file.",
        data: null,
      };
    }
    try {
      const { path: relPath, data, sizeBytes } = readScratchFileBuffer(
        ctx.userId,
        ctx.conversationId,
        rawPath,
      );
      if (sizeBytes === 0) {
        return { ok: false, summary: `Image "${relPath}" is empty.`, data: null };
      }
      if (sizeBytes > MAX_PUBLISH_BYTES) {
        return {
          ok: false,
          summary: `Image "${relPath}" exceeds the 2 MB limit.`,
          data: null,
        };
      }
      const title =
        typeof args.title === "string" && args.title.trim()
          ? args.title.trim().slice(0, 160)
          : path.basename(relPath);

      const saved = saveMediaAsset({
        userId: ctx.userId,
        conversationId: ctx.conversationId,
        kind: "generated",
        mimeType,
        data,
        width: null,
        height: null,
        metadata: {
          sourceWorkspacePath: relPath,
          filename: path.basename(relPath),
          title,
        },
      });

      ctx.onImageCreated?.({
        assetId: saved.id,
        url: saved.url,
        thumbUrl: saved.thumbUrl,
        mimeType: saved.mimeType,
        width: saved.width,
        height: saved.height,
        kind: "generated",
        metadata: saved.metadata,
      });

      return {
        ok: true,
        summary: `Published image ${path.basename(relPath)} (${sizeBytes} bytes)`,
        data: {
          assetId: saved.id,
          url: saved.url,
          mimeType: saved.mimeType,
          sizeBytes,
        },
      };
    } catch (err: any) {
      return {
        ok: false,
        summary: err?.message || "Failed to publish workspace image.",
        data: null,
      };
    }
  },
};
