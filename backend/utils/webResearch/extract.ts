export interface ExtractionResult {
  title?: string;
  content: string;
  truncated: boolean;
}

const HTML_ENTITY_MAP: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,
    (match, entity: string) => {
      const lower = entity.toLowerCase();
      if (lower.startsWith("#x")) {
        const code = Number.parseInt(lower.slice(2), 16);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      if (lower.startsWith("#")) {
        const code = Number.parseInt(lower.slice(1), 10);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      return HTML_ENTITY_MAP[lower] ?? match;
    },
  );
}

export function stripHtmlToText(value: string): string {
  return decodeHtmlEntities(value.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function stripHtmlPreservingWhitespace(value: string): string {
  return decodeHtmlEntities(value.replace(/<[^>]*>/g, ""))
    .replace(/\r/g, "")
    .trim();
}

export function isSupportedContentType(contentType: string): boolean {
  const mime = contentType.split(";", 1)[0].trim().toLowerCase();
  if (!mime) return true;
  if (mime.startsWith("text/")) return true;
  if (
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/xhtml+xml"
  ) {
    return true;
  }
  return mime.endsWith("+json") || mime.endsWith("+xml");
}

function extractTitle(html: string): string | undefined {
  const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  return match ? stripHtmlToText(match[1]) || undefined : undefined;
}

function removeNonContent(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "")
    .replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, "")
    .replace(
      /<(script|style|noscript|template|svg|canvas|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi,
      "",
    );
}

function chooseContentContainer(html: string): {
  html: string;
  hasMainContainer: boolean;
} {
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const article = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  const candidate = [main?.[1], article?.[1]].find(
    (value) => value && stripHtmlToText(value).length > 200,
  );
  if (candidate) {
    return { html: candidate, hasMainContainer: true };
  }
  return { html, hasMainContainer: false };
}

function attributeValue(attributes: string, name: string): string | undefined {
  const match = attributes.match(
    new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"),
  );
  return match ? decodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? "") : undefined;
}

function resolveLink(href: string, baseUrl: string): string | undefined {
  if (/^\s*javascript:/i.test(href)) return undefined;
  try {
    const resolved = new URL(href, baseUrl);
    return resolved.protocol === "http:" || resolved.protocol === "https:"
      ? resolved.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

function truncateContent(content: string, maxChars: number): {
  content: string;
  truncated: boolean;
} {
  if (content.length <= maxChars) return { content, truncated: false };
  const prefix = content.slice(0, maxChars);
  const newline = prefix.lastIndexOf("\n");
  const end = newline > Math.floor(maxChars / 2) ? newline : prefix.length;
  return { content: prefix.slice(0, end).trimEnd(), truncated: true };
}

/** Convert the useful HTML subtree to readable Markdown or plain text. */
export function htmlToReadableText(
  sourceHtml: string,
  baseUrl: string,
  markdown: boolean,
): { title?: string; content: string } {
  const title = extractTitle(sourceHtml);
  let html = removeNonContent(sourceHtml);
  const container = chooseContentContainer(html);
  html = container.html;
  html = html.replace(/<(nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  if (container.hasMainContainer) {
    html = html.replace(/<header\b[^>]*>[\s\S]*?<\/header>/gi, "");
  }

  const placeholders: string[] = [];
  const putPlaceholder = (value: string): string => {
    const index = placeholders.push(value) - 1;
    return `\u0000W${index}\u0000`;
  };

  html = html.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_match, inner: string) => {
    const code = stripHtmlPreservingWhitespace(inner);
    return putPlaceholder(markdown ? `\`\`\`\n${code}\n\`\`\`` : code);
  });
  html = html.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_match, inner: string) => {
    const code = stripHtmlToText(inner);
    return putPlaceholder(markdown ? `\`${code.replace(/`/g, "\\`")}\`` : code);
  });
  html = html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_match, attributes: string, inner: string) => {
    const text = stripHtmlToText(inner);
    const href = attributeValue(attributes, "href");
    const target = href ? resolveLink(href, baseUrl) : undefined;
    return putPlaceholder(markdown && target ? `[${text}](${target})` : text);
  });
  html = html.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_match, level: string, inner: string) => {
    const text = stripHtmlToText(inner);
    return `\n${markdown ? "#".repeat(Number(level)) + " " : ""}${text}\n`;
  });
  html = html.replace(/<li\b[^>]*>/gi, markdown ? "\n- " : "\n- ");
  html = html.replace(/<(p|br|div|tr)\b[^>]*>/gi, "\n");
  html = html.replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n");
  html = html.replace(/<(td|th)\b[^>]*>/gi, " | ");
  html = html.replace(/<[^>]*>/g, "");

  let content = decodeHtmlEntities(html)
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  content = content.replace(/\u0000W(\d+)\u0000/g, (_match, index: string) => {
    return placeholders[Number(index)] ?? "";
  });

  if (sourceHtml.length > 5000 && stripHtmlToText(content).length < 100) {
    content += `${content ? "\n\n" : ""}[Page appears to require client-side JavaScript rendering; try a raw/docs URL or another search result.]`;
  }
  return { title, content };
}

export function extractWebContent(
  body: Buffer | string,
  contentType: string,
  baseUrl: string,
  maxChars: number,
  format: "markdown" | "text",
): ExtractionResult {
  const raw = Buffer.isBuffer(body) ? body.toString("utf8") : body;
  const mime = contentType.split(";", 1)[0].trim().toLowerCase();
  const isHtml = mime === "text/html" || mime === "application/xhtml+xml";
  const extracted = isHtml
    ? htmlToReadableText(raw, baseUrl, format === "markdown")
    : { content: raw };
  return {
    title: extracted.title,
    ...truncateContent(extracted.content, maxChars),
  };
}
