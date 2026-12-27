import path from "path";
import ExcelJS from "exceljs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import {
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import { sanitizeFilename } from "./documentStore";

export type ExportFormat =
  | "md"
  | "txt"
  | "csv"
  | "json"
  | "html"
  | "docx"
  | "pdf"
  | "xlsx";

export interface ExportedFileResult {
  buffer: Buffer;
  mimeType: string;
  filename: string;
}

function replaceExtension(baseFilename: string, newExt: string): string {
  const safe = sanitizeFilename(baseFilename, `export.${newExt}`);
  const parsed = path.parse(safe);
  const stem = parsed.name || "export";
  return `${stem}.${newExt}`;
}

function parseCsvLine(line: string, delim = ","): string[] {
  const result: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      result.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

function extractTabularRows(content: string): string[][] {
  const trimmed = content.trim();
  if (!trimmed) return [["Content"], [""]];

  // 1. JSON array of objects or arrays
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.length > 0) {
        if (typeof parsed[0] === "object" && parsed[0] !== null && !Array.isArray(parsed[0])) {
          const headers = Array.from(
            new Set(parsed.flatMap((row: any) => (row && typeof row === "object" ? Object.keys(row) : []))),
          );
          const rows: string[][] = [headers];
          for (const item of parsed) {
            rows.push(
              headers.map((h) => {
                const v = item?.[h];
                return v === null || v === undefined
                  ? ""
                  : typeof v === "object"
                    ? JSON.stringify(v)
                    : String(v);
              }),
            );
          }
          return rows;
        }
        if (Array.isArray(parsed[0])) {
          return parsed.map((row: any[]) =>
            row.map((v) => (v === null || v === undefined ? "" : String(v))),
          );
        }
      }
    } catch {
      // fall through
    }
  }

  // 2. Markdown pipe table
  const lines = trimmed.split(/\r?\n/);
  const pipeLines = lines.filter((l) => l.trim().startsWith("|") && l.trim().endsWith("|"));
  if (pipeLines.length >= 2) {
    const tableRows: string[][] = [];
    for (const pl of pipeLines) {
      const inner = pl.trim().slice(1, -1);
      // Skip separator rows like --- | :---: | ---
      if (/^[\s|:-]+$/.test(inner)) continue;
      tableRows.push(inner.split("|").map((cell) => cell.trim()));
    }
    if (tableRows.length >= 2) return tableRows;
  }

  // 3. CSV / TSV lines
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length >= 2) {
    const delim = nonEmpty[0].includes("\t") && !nonEmpty[0].includes(",") ? "\t" : ",";
    const firstCols = parseCsvLine(nonEmpty[0], delim);
    if (firstCols.length >= 2) {
      return nonEmpty.map((l) => parseCsvLine(l, delim));
    }
  }

  // 4. Fallback: single-column text rows
  return [["Line"], ...nonEmpty.map((l) => [l])];
}

export async function exportToXlsxBuffer(
  content: string,
  sheetName = "Export",
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const safeSheet = sheetName.replace(/[\\/*?:[\]]/g, "_").slice(0, 31) || "Export";
  const sheet = workbook.addWorksheet(safeSheet);
  const rows = extractTabularRows(content);

  rows.forEach((row, idx) => {
    const added = sheet.addRow(row);
    if (idx === 0) {
      added.font = { bold: true };
    }
  });

  // Auto-size columns within sane bounds
  const colCount = Math.max(...rows.map((r) => r.length), 1);
  for (let c = 1; c <= colCount; c++) {
    let maxLen = 10;
    for (const r of rows) {
      const val = r[c - 1] || "";
      maxLen = Math.max(maxLen, Math.min(60, val.length + 2));
    }
    sheet.getColumn(c).width = maxLen;
  }

  const out = await workbook.xlsx.writeBuffer();
  return Buffer.from(out);
}

export async function exportToDocxBuffer(content: string): Promise<Buffer> {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const children: Array<Paragraph | Table> = [];

  let i = 0;
  let inCodeBlock = false;
  let codeLines: string[] = [];

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim().startsWith("```")) {
      if (inCodeBlock) {
        children.push(
          new Paragraph({
            children: [
              new TextRun({
                text: codeLines.join("\n"),
                font: "Consolas",
                size: 18,
              }),
            ],
            spacing: { before: 120, after: 120 },
          }),
        );
        codeLines = [];
        inCodeBlock = false;
      } else {
        inCodeBlock = true;
      }
      i++;
      continue;
    }

    if (inCodeBlock) {
      codeLines.push(line);
      i++;
      continue;
    }

    // Markdown pipe table block
    if (line.trim().startsWith("|") && line.trim().endsWith("|")) {
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith("|") && lines[i].trim().endsWith("|")) {
        tableLines.push(lines[i]);
        i++;
      }
      const parsedRows: string[][] = [];
      for (const tl of tableLines) {
        const inner = tl.trim().slice(1, -1);
        if (/^[\s|:-]+$/.test(inner)) continue;
        parsedRows.push(inner.split("|").map((c) => c.trim()));
      }
      if (parsedRows.length > 0) {
        children.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: parsedRows.map(
              (cells, rowIdx) =>
                new TableRow({
                  children: cells.map(
                    (cellText) =>
                      new TableCell({
                        children: [
                          new Paragraph({
                            children: [
                              new TextRun({
                                text: cellText,
                                bold: rowIdx === 0,
                              }),
                            ],
                          }),
                        ],
                      }),
                  ),
                }),
            ),
          }),
        );
      }
      continue;
    }

    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const levelMap = [
        HeadingLevel.HEADING_1,
        HeadingLevel.HEADING_2,
        HeadingLevel.HEADING_3,
        HeadingLevel.HEADING_4,
      ];
      const level = levelMap[Math.min(headingMatch[1].length - 1, 3)];
      children.push(
        new Paragraph({
          text: headingMatch[2].trim(),
          heading: level,
          spacing: { before: 200, after: 100 },
        }),
      );
      i++;
      continue;
    }

    const bulletMatch = line.match(/^\s*[-*+]\s+(.+)$/);
    if (bulletMatch) {
      children.push(
        new Paragraph({
          text: bulletMatch[1].trim(),
          bullet: { level: 0 },
          spacing: { after: 60 },
        }),
      );
      i++;
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    children.push(
      new Paragraph({
        text: line,
        spacing: { after: 100 },
      }),
    );
    i++;
  }

  if (codeLines.length > 0) {
    children.push(
      new Paragraph({
        children: [
          new TextRun({ text: codeLines.join("\n"), font: "Consolas", size: 18 }),
        ],
      }),
    );
  }

  if (children.length === 0) {
    children.push(new Paragraph({ text: "" }));
  }

  const doc = new Document({
    sections: [{ children }],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}

function toWinAnsiSafe(text: string): string {
  // StandardFonts use WinAnsi encoding (printable ASCII + Latin-1 subset).
  return text
    .replace(/\t/g, "  ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");
}

function wrapTextToWidth(
  text: string,
  maxWidth: number,
  measureWidth: (s: string) => number,
): string[] {
  const safe = toWinAnsiSafe(text);
  if (!safe) return [""];
  const words = safe.split(" ");
  const out: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (measureWidth(candidate) <= maxWidth) {
      line = candidate;
    } else {
      if (line) out.push(line);
      // Break overly long single tokens
      if (measureWidth(word) > maxWidth) {
        let rest = word;
        while (rest.length > 0) {
          let cut = rest.length;
          while (cut > 1 && measureWidth(rest.slice(0, cut)) > maxWidth) {
            cut--;
          }
          out.push(rest.slice(0, cut));
          rest = rest.slice(cut);
        }
        line = "";
      } else {
        line = word;
      }
    }
  }
  if (line) out.push(line);
  return out.length ? out : [""];
}

export async function exportToPdfBuffer(content: string): Promise<Buffer> {
  const pdfDoc = await PDFDocument.create();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const fontMono = await pdfDoc.embedFont(StandardFonts.Courier);

  const pageWidth = 612; // US Letter
  const pageHeight = 792;
  const margin = 50;
  const maxWidth = pageWidth - margin * 2;

  let page = pdfDoc.addPage([pageWidth, pageHeight]);
  let cursorY = pageHeight - margin;

  const ensureSpace = (lineHeight: number) => {
    if (cursorY - lineHeight < margin) {
      page = pdfDoc.addPage([pageWidth, pageHeight]);
      cursorY = pageHeight - margin;
    }
  };

  const drawWrapped = (
    text: string,
    font: typeof fontRegular,
    fontSize: number,
    extraAfter = 4,
  ) => {
    const lineHeight = fontSize * 1.35;
    const wrapped = wrapTextToWidth(text, maxWidth, (s) =>
      font.widthOfTextAtSize(s, fontSize),
    );
    for (const ln of wrapped) {
      ensureSpace(lineHeight);
      cursorY -= lineHeight;
      page.drawText(ln, { x: margin, y: cursorY, size: fontSize, font });
    }
    cursorY -= extraAfter;
  };

  const lines = content.replace(/\r\n/g, "\n").split("\n");
  let inCode = false;

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      inCode = !inCode;
      cursorY -= 4;
      continue;
    }

    if (inCode) {
      drawWrapped(line || " ", fontMono, 9, 1);
      continue;
    }

    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const sizes = [17, 14.5, 12.5, 11];
      const size = sizes[Math.min(headingMatch[1].length - 1, 3)];
      cursorY -= 6;
      drawWrapped(headingMatch[2].trim(), fontBold, size, 4);
      continue;
    }

    const bulletMatch = line.match(/^\s*[-*+]\s+(.+)$/);
    if (bulletMatch) {
      drawWrapped(`  - ${bulletMatch[1].trim()}`, fontRegular, 10.5, 2);
      continue;
    }

    if (!line.trim()) {
      cursorY -= 6;
      continue;
    }

    drawWrapped(line, fontRegular, 10.5, 3);
  }

  const bytes = await pdfDoc.save({ useObjectStreams: false });
  return Buffer.from(bytes);
}

export async function convertContentToExportFormat(
  content: string,
  format: ExportFormat,
  baseFilename = "document",
): Promise<ExportedFileResult> {
  switch (format) {
    case "docx":
      return {
        buffer: await exportToDocxBuffer(content),
        mimeType:
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        filename: replaceExtension(baseFilename, "docx"),
      };
    case "pdf":
      return {
        buffer: await exportToPdfBuffer(content),
        mimeType: "application/pdf",
        filename: replaceExtension(baseFilename, "pdf"),
      };
    case "xlsx":
      return {
        buffer: await exportToXlsxBuffer(content, path.parse(baseFilename).name || "Export"),
        mimeType:
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename: replaceExtension(baseFilename, "xlsx"),
      };
    case "csv": {
      const rows = extractTabularRows(content);
      const csvText = rows
        .map((r) =>
          r
            .map((cell) =>
              /[",\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell,
            )
            .join(","),
        )
        .join("\n");
      return {
        buffer: Buffer.from(csvText, "utf8"),
        mimeType: "text/csv; charset=utf-8",
        filename: replaceExtension(baseFilename, "csv"),
      };
    }
    case "json":
      return {
        buffer: Buffer.from(content, "utf8"),
        mimeType: "application/json; charset=utf-8",
        filename: replaceExtension(baseFilename, "json"),
      };
    case "html":
      return {
        buffer: Buffer.from(content, "utf8"),
        mimeType: "text/html; charset=utf-8",
        filename: replaceExtension(baseFilename, "html"),
      };
    case "md":
      return {
        buffer: Buffer.from(content, "utf8"),
        mimeType: "text/markdown; charset=utf-8",
        filename: replaceExtension(baseFilename, "md"),
      };
    case "txt":
    default:
      return {
        buffer: Buffer.from(content, "utf8"),
        mimeType: "text/plain; charset=utf-8",
        filename: replaceExtension(baseFilename, "txt"),
      };
  }
}
