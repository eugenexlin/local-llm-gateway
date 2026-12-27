import path from "path";
import ExcelJS from "exceljs";
import mammoth from "mammoth";
import type { DocumentFormat } from "./documentStore";

// Pure CommonJS legacy build of pdfjs-dist v3 for reliable Node + Jest execution
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pdfjsLib = require("pdfjs-dist/legacy/build/pdf.js");

const MAX_EXTRACTED_CHARS = 1_500_000;
const MAX_XLSX_ROWS_PER_SHEET = 5_000;
const SCANNED_PDF_CHARS_PER_PAGE_THRESHOLD = 30;

const CODE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".rs", ".go",
  ".cpp", ".cc", ".cxx", ".c", ".h", ".hpp", ".java", ".kt", ".cs",
  ".rb", ".php", ".sql", ".sh", ".bash", ".ps1", ".css", ".scss",
  ".xml", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".env",
  ".log", ".dockerfile", ".makefile",
]);

export interface ParsedDocumentResult {
  format: DocumentFormat;
  mimeType: string;
  extractedText: string;
  estimatedTokens: number;
  metadata: Record<string, unknown>;
}

export function estimateDocumentTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 3.5));
}

export function detectDocumentFormat(
  filename: string,
  mimeType?: string,
): { format: DocumentFormat; mimeType: string } | null {
  const ext = path.extname(filename || "").toLowerCase();
  const normMime = (mimeType || "").split(";")[0].trim().toLowerCase();

  if (ext === ".pdf" || normMime === "application/pdf") {
    return { format: "pdf", mimeType: "application/pdf" };
  }
  if (
    ext === ".docx" ||
    normMime ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    return {
      format: "docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    };
  }
  if (
    ext === ".xlsx" ||
    normMime ===
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ) {
    return {
      format: "xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    };
  }
  if (ext === ".csv" || normMime === "text/csv") {
    return { format: "csv", mimeType: "text/csv" };
  }
  if (ext === ".tsv" || normMime === "text/tab-separated-values") {
    return { format: "tsv", mimeType: "text/tab-separated-values" };
  }
  if (ext === ".json" || normMime === "application/json") {
    return { format: "json", mimeType: "application/json" };
  }
  if (ext === ".md" || ext === ".markdown" || normMime === "text/markdown") {
    return { format: "md", mimeType: "text/markdown" };
  }
  if (ext === ".html" || ext === ".htm" || normMime === "text/html") {
    return { format: "html", mimeType: "text/html" };
  }
  if (CODE_EXTENSIONS.has(ext)) {
    return { format: "code", mimeType: normMime || "text/plain" };
  }
  if (ext === ".txt" || normMime === "text/plain") {
    return { format: "txt", mimeType: "text/plain" };
  }
  if (normMime.startsWith("text/")) {
    return { format: "txt", mimeType: normMime };
  }
  return null;
}

export function parseBase64DocumentInput(
  rawData: string,
  fallbackMime?: string,
): { buffer: Buffer; mimeType: string | null } | null {
  const trimmed = (rawData || "").trim();
  if (!trimmed) return null;

  let mimeType: string | null =
    fallbackMime?.split(";")[0].trim().toLowerCase() || null;
  let b64 = trimmed;

  const dataUrlMatch = trimmed.match(/^data:([^;,\s]*);base64,(.+)$/s);
  if (dataUrlMatch) {
    if (dataUrlMatch[1]) mimeType = dataUrlMatch[1].trim().toLowerCase();
    b64 = dataUrlMatch[2].trim();
  }

  const compact = b64.replace(/\s+/g, "");
  if (!compact || !/^[A-Za-z0-9+/=_-]+$/.test(compact)) {
    return null;
  }

  try {
    return { buffer: Buffer.from(compact, "base64"), mimeType };
  } catch {
    return null;
  }
}

function isLikelyBinaryText(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 4096);
  let nullBytes = 0;
  for (let i = 0; i < sampleLen; i++) {
    if (buf[i] === 0x00) nullBytes++;
  }
  return nullBytes > 0;
}

function capText(raw: string): { text: string; truncated: boolean } {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (normalized.length <= MAX_EXTRACTED_CHARS) {
    return { text: normalized, truncated: false };
  }
  return {
    text: normalized.slice(0, MAX_EXTRACTED_CHARS),
    truncated: true,
  };
}

function cellValueToString(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (val instanceof Date) return val.toISOString();
  if (typeof val === "object") {
    const obj = val as Record<string, unknown>;
    if ("result" in obj && obj.result !== undefined) {
      return cellValueToString(obj.result);
    }
    if (Array.isArray(obj.richText)) {
      return obj.richText
        .map((r: any) => (typeof r?.text === "string" ? r.text : ""))
        .join("");
    }
    if (typeof obj.text === "string") return obj.text;
    if (typeof obj.hyperlink === "string") return obj.hyperlink;
    return JSON.stringify(val);
  }
  return String(val);
}

function escapeCsvCell(text: string): string {
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

async function parseXlsxBuffer(buf: Buffer): Promise<{
  text: string;
  metadata: Record<string, unknown>;
}> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buf as any);

  const sheetNames: string[] = [];
  const sections: string[] = [];
  let totalRows = 0;
  let truncatedRows = false;

  workbook.eachSheet((sheet) => {
    sheetNames.push(sheet.name);
    const lines: string[] = [`## Sheet: ${sheet.name}`];
    let sheetRows = 0;

    sheet.eachRow({ includeEmpty: false }, (row) => {
      if (sheetRows >= MAX_XLSX_ROWS_PER_SHEET) {
        truncatedRows = true;
        return;
      }
      const values = Array.isArray(row.values) ? row.values.slice(1) : [];
      const cells = values.map((v) => escapeCsvCell(cellValueToString(v)));
      lines.push(cells.join(","));
      sheetRows++;
      totalRows++;
    });

    sections.push(lines.join("\n"));
  });

  const capped = capText(sections.join("\n\n"));
  return {
    text: capped.text,
    metadata: {
      sheetNames,
      sheetCount: sheetNames.length,
      rowCount: totalRows,
      truncated: capped.truncated || truncatedRows,
    },
  };
}

async function parsePdfBuffer(buf: Buffer): Promise<{
  text: string;
  metadata: Record<string, unknown>;
}> {
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buf),
    useSystemFonts: true,
    disableFontFace: true,
    isEvalSupported: false,
    verbosity: 0,
  });
  const pdfDoc = await loadingTask.promise;
  try {
    const pageCount: number = pdfDoc.numPages || 0;
    const pageTexts: string[] = [];
    let meaningfulChars = 0;

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await pdfDoc.getPage(pageNum);
      const textContent = await page.getTextContent();
      const pageLines: string[] = [];
      let currentLine = "";

      for (const item of textContent.items as Array<{
        str?: string;
        hasEOL?: boolean;
      }>) {
        if (typeof item.str === "string") {
          currentLine += item.str;
          if (item.hasEOL) {
            pageLines.push(currentLine.trimEnd());
            currentLine = "";
          } else if (item.str.length > 0 && !item.str.endsWith(" ")) {
            currentLine += " ";
          }
        }
      }
      if (currentLine.trim()) {
        pageLines.push(currentLine.trimEnd());
      }

      const joined = pageLines.join("\n").trim();
      meaningfulChars += joined.length;
      if (joined) {
        pageTexts.push(
          pageCount > 1 ? `--- Page ${pageNum} ---\n${joined}` : joined,
        );
      }
    }

    const avgCharsPerPage =
      pageCount > 0 ? meaningfulChars / pageCount : meaningfulChars;
    const isScannedPdf =
      pageCount > 0 && avgCharsPerPage < SCANNED_PDF_CHARS_PER_PAGE_THRESHOLD;

    const capped = capText(pageTexts.join("\n\n"));
    return {
      text: capped.text,
      metadata: {
        pageCount,
        isScannedPdf,
        avgCharsPerPage: Math.round(avgCharsPerPage),
        truncated: capped.truncated,
      },
    };
  } finally {
    await pdfDoc.destroy().catch(() => {});
  }
}

export async function parseUploadedDocument(
  buf: Buffer,
  filename: string,
  mimeType?: string,
): Promise<ParsedDocumentResult> {
  const detected = detectDocumentFormat(filename, mimeType);
  if (!detected) {
    throw new Error(
      `Unsupported document format for "${filename}". Supported: PDF, DOCX, XLSX, CSV, TSV, TXT, MD, JSON, HTML, and code files.`,
    );
  }

  const { format, mimeType: canonicalMime } = detected;

  if (format === "pdf") {
    const parsed = await parsePdfBuffer(buf);
    return {
      format,
      mimeType: canonicalMime,
      extractedText: parsed.text,
      estimatedTokens: estimateDocumentTokens(parsed.text),
      metadata: parsed.metadata,
    };
  }

  if (format === "docx") {
    const res = await mammoth.extractRawText({ buffer: buf });
    const capped = capText((res.value || "").trim());
    return {
      format,
      mimeType: canonicalMime,
      extractedText: capped.text,
      estimatedTokens: estimateDocumentTokens(capped.text),
      metadata: {
        charCount: capped.text.length,
        truncated: capped.truncated,
      },
    };
  }

  if (format === "xlsx") {
    const parsed = await parseXlsxBuffer(buf);
    return {
      format,
      mimeType: canonicalMime,
      extractedText: parsed.text,
      estimatedTokens: estimateDocumentTokens(parsed.text),
      metadata: parsed.metadata,
    };
  }

  if (isLikelyBinaryText(buf)) {
    throw new Error(
      `File "${filename}" appears to be binary rather than valid text.`,
    );
  }

  const rawText = buf.toString("utf8");
  const capped = capText(rawText);
  const metadata: Record<string, unknown> = {
    lineCount: capped.text ? capped.text.split("\n").length : 0,
    charCount: capped.text.length,
    truncated: capped.truncated,
  };

  if (format === "csv" || format === "tsv") {
    const firstLine = capped.text.split("\n")[0] || "";
    const delim = format === "tsv" ? "\t" : ",";
    metadata.columns = firstLine
      .split(delim)
      .map((c) => c.trim().replace(/^"|"$/g, ""))
      .filter(Boolean)
      .slice(0, 50);
  }

  return {
    format,
    mimeType: canonicalMime,
    extractedText: capped.text,
    estimatedTokens: estimateDocumentTokens(capped.text),
    metadata,
  };
}
