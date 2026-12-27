import express, { Response } from "express";
import fs from "fs";
import * as database from "../database";
import { requireAuth, SessionRequest } from "../middleware/auth";
import {
  deleteDocumentForUser,
  DocumentDirection,
  getDocumentForUser,
  listDocumentsForUser,
  sanitizeFilename,
  saveDocumentArtifact,
  toDocumentSummary,
} from "../utils/documentStore";
import {
  parseBase64DocumentInput,
  parseUploadedDocument,
} from "../utils/documentParser";
import {
  convertContentToExportFormat,
  ExportFormat,
} from "../utils/documentExporter";

const router = express.Router();

const MAX_DOCUMENT_UPLOAD_BYTES =
  Math.max(1, parseInt(process.env.MAX_DOCUMENT_UPLOAD_MB || "25", 10) || 25) *
  1024 *
  1024;

const VALID_EXPORT_FORMATS = new Set<ExportFormat>([
  "md",
  "txt",
  "csv",
  "json",
  "html",
  "docx",
  "pdf",
  "xlsx",
]);

const getQueryString = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return undefined;
};

const getParamString = (value: string | string[] | undefined): string => {
  if (Array.isArray(value)) return value[0] || "";
  return value || "";
};

router.get("/", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const userId = req.user.id;
    const conversationId = getQueryString(req.query.conversationId);
    const rawDir = getQueryString(req.query.direction);
    const direction: DocumentDirection | undefined =
      rawDir === "upload" || rawDir === "generated" ? rawDir : undefined;
    const limitRaw = getQueryString(req.query.limit);
    const limit = limitRaw ? parseInt(limitRaw, 10) : undefined;

    const docs = listDocumentsForUser(userId, {
      conversationId,
      direction,
      limit: limit && !isNaN(limit) ? limit : undefined,
    });

    return res.json({ documents: docs.map((d) => toDocumentSummary(d)) });
  } catch (error) {
    console.error("Error listing documents:", error);
    return res.status(500).json({ error: "Failed to list documents" });
  }
});

router.post("/upload", requireAuth, async (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user.id;
    const {
      filename: rawFilename,
      mimeType: rawMimeType,
      data,
      conversationId,
    } = req.body || {};

    if (typeof rawFilename !== "string" || !rawFilename.trim()) {
      return res.status(400).json({ error: "'filename' is required" });
    }
    if (typeof data !== "string" || !data.trim()) {
      return res
        .status(400)
        .json({ error: "'data' (base64 or data URL) is required" });
    }

    const parsedInput = parseBase64DocumentInput(
      data,
      typeof rawMimeType === "string" ? rawMimeType : undefined,
    );
    if (!parsedInput || parsedInput.buffer.length === 0) {
      return res.status(400).json({ error: "Invalid base64 document payload" });
    }

    if (parsedInput.buffer.length > MAX_DOCUMENT_UPLOAD_BYTES) {
      return res.status(413).json({
        error: `Document exceeds maximum allowed size of ${Math.round(MAX_DOCUMENT_UPLOAD_BYTES / (1024 * 1024))} MB`,
      });
    }

    let validatedConversationId: string | null = null;
    if (typeof conversationId === "string" && conversationId.trim()) {
      const db = database.getDb();
      const owned = db
        ?.prepare(`SELECT id FROM conversations WHERE id = ? AND user_id = ?`)
        .get(conversationId.trim(), userId);
      if (!owned) {
        return res.status(404).json({ error: "Conversation not found" });
      }
      validatedConversationId = conversationId.trim();
    }

    const safeName = sanitizeFilename(rawFilename);
    let parsedDoc;
    try {
      parsedDoc = await parseUploadedDocument(
        parsedInput.buffer,
        safeName,
        parsedInput.mimeType || undefined,
      );
    } catch (parseErr: any) {
      return res
        .status(415)
        .json({ error: parseErr?.message || "Unsupported or unreadable document" });
    }

    const saved = saveDocumentArtifact({
      userId,
      conversationId: validatedConversationId,
      direction: "upload",
      filename: safeName,
      mimeType: parsedDoc.mimeType,
      format: parsedDoc.format,
      data: parsedInput.buffer,
      extractedText: parsedDoc.extractedText,
      estimatedTokens: parsedDoc.estimatedTokens,
      metadata: parsedDoc.metadata,
    });

    return res.status(201).json(toDocumentSummary(saved));
  } catch (error) {
    console.error("Error uploading document:", error);
    return res.status(500).json({ error: "Failed to upload document" });
  }
});

// Deterministic one-click export of any assistant message or raw text into a downloadable file
router.post("/export", requireAuth, async (req: SessionRequest, res: Response) => {
  try {
    const { content, format: rawFormat, filename } = req.body || {};
    if (typeof content !== "string" || !content.trim()) {
      return res.status(400).json({ error: "'content' is required" });
    }
    const format = (typeof rawFormat === "string" ? rawFormat.trim().toLowerCase() : "md") as ExportFormat;
    if (!VALID_EXPORT_FORMATS.has(format)) {
      return res.status(400).json({
        error: `Unsupported export format "${format}". Allowed: md, txt, csv, json, html, docx, pdf, xlsx.`,
      });
    }

    const exported = await convertContentToExportFormat(
      content,
      format,
      typeof filename === "string" && filename.trim() ? filename.trim() : "assistant-export",
    );

    res.setHeader("Content-Type", exported.mimeType);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${exported.filename}"`,
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    return res.send(exported.buffer);
  } catch (error) {
    console.error("Error exporting content:", error);
    return res.status(500).json({ error: "Failed to export document" });
  }
});

router.get("/:id", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    res.setHeader("Cache-Control", "no-store");
    const userId = req.user.id;
    const id = getParamString(req.params.id);
    const found = getDocumentForUser(id, userId);
    if (!found) {
      return res.status(404).json({ error: "Document not found" });
    }
    return res.json({
      ...toDocumentSummary(found.doc, 20000),
      extractedText: found.doc.extractedText,
    });
  } catch (error) {
    console.error("Error fetching document:", error);
    return res.status(500).json({ error: "Failed to load document" });
  }
});

router.get(
  "/:id/download",
  requireAuth,
  async (req: SessionRequest, res: Response) => {
    try {
      const userId = req.user.id;
      const id = getParamString(req.params.id);
      const found = getDocumentForUser(id, userId);
      if (!found || !fs.existsSync(found.diskPath)) {
        return res.status(404).json({ error: "Document not found" });
      }

      const rawFormat = (getQueryString(req.query.format) || "original")
        .trim()
        .toLowerCase();

      if (rawFormat === "original" || rawFormat === found.doc.format) {
        const safeName = sanitizeFilename(found.doc.filename);
        res.setHeader("Content-Type", found.doc.mimeType);
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${safeName}"`,
        );
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "private, no-store");
        return fs.createReadStream(found.diskPath).pipe(res);
      }

      if (!VALID_EXPORT_FORMATS.has(rawFormat as ExportFormat)) {
        return res.status(400).json({
          error: `Unsupported download format "${rawFormat}"`,
        });
      }

      const sourceText =
        found.doc.extractedText ?? fs.readFileSync(found.diskPath, "utf8");
      const exported = await convertContentToExportFormat(
        sourceText,
        rawFormat as ExportFormat,
        found.doc.filename,
      );

      res.setHeader("Content-Type", exported.mimeType);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${exported.filename}"`,
      );
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, no-store");
      return res.send(exported.buffer);
    } catch (error) {
      console.error("Error downloading document:", error);
      return res.status(500).json({ error: "Failed to download document" });
    }
  },
);

router.delete("/:id", requireAuth, (req: SessionRequest, res: Response) => {
  try {
    const userId = req.user.id;
    const id = getParamString(req.params.id);
    const deleted = deleteDocumentForUser(id, userId);
    if (!deleted) {
      return res.status(404).json({ error: "Document not found" });
    }
    return res.json({ deleted: true });
  } catch (error) {
    console.error("Error deleting document:", error);
    return res.status(500).json({ error: "Failed to delete document" });
  }
});

export default router;
