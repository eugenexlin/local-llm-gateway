const BLOCKED_SVG_TAGS = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "applet",
  "link",
  "meta",
  "base",
  "form",
  "input",
  "textarea",
  "button",
  "select",
  "audio",
  "video",
  "source",
  "track",
]);

const URL_ATTRS = new Set([
  "href",
  "xlink:href",
  "src",
  "action",
  "formaction",
  "poster",
]);

function isSafeSvgUrl(raw: string): boolean {
  const value = raw.trim();
  if (!value) return true;
  if (value.startsWith("#")) return true;
  if (/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(value)) return true;
  return false;
}

function sanitizeCssText(css: string, scopeAttr?: string): string {
  const cleaned = css
    .replace(/@import\b[^;]*;?/gi, "")
    .replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (match, _quote, target) => {
      return target.trim().startsWith("#") ? match : "none";
    })
    .replace(/expression\s*\(/gi, "invalid(");

  if (!scopeAttr) return cleaned;

  // Scope top-level selector rules to `[data-svg-scope="..."]` so SVG <style>
  // cannot leak into the rest of the chat UI.
  return cleaned.replace(
    /(^|})\s*([^@{}][^{]*)\{/g,
    (_full, prefix: string, selectors: string) => {
      const scoped = selectors
        .split(",")
        .map((sel) => sel.trim())
        .filter(Boolean)
        .map((sel) => `[data-svg-scope="${scopeAttr}"] ${sel}`)
        .join(", ");
      return `${prefix} ${scoped} {`;
    },
  );
}

function parseViewBoxDimensions(
  viewBoxValue: string | null,
): { width: number; height: number } | null {
  if (!viewBoxValue) return null;
  const nums = viewBoxValue
    .trim()
    .split(/[\s,]+/)
    .map((n) => parseFloat(n));
  if (nums.length !== 4 || nums.some((n) => !Number.isFinite(n))) return null;
  const [, , w, h] = nums;
  if (w <= 0 || h <= 0) return null;
  return { width: w, height: h };
}

/**
 * Sanitizes raw SVG markup using an inert DOMParser document so it can be
 * rendered directly inline in the regular DOM (no iframe, no shadow root)
 * with zero script execution, scoped CSS, and guaranteed non-zero sizing.
 */
export function sanitizeSvgForInlineRender(
  rawMarkup: string,
  scopeId?: string,
): string | null {
  if (typeof window === "undefined" || typeof DOMParser === "undefined") {
    return null;
  }

  const trimmed = rawMarkup.trim();
  if (!trimmed) return null;

  const parser = new DOMParser();
  const doc = parser.parseFromString(trimmed, "text/html");
  const svg = doc.querySelector("svg");
  if (!svg) return null;

  const walk = (el: Element) => {
    const children = Array.from(el.children);
    for (const child of children) {
      const tag = child.tagName.toLowerCase();
      if (BLOCKED_SVG_TAGS.has(tag)) {
        child.remove();
        continue;
      }

      if (tag === "set" || tag === "animate" || tag === "animatemotion") {
        const attrName = (child.getAttribute("attributeName") || "")
          .trim()
          .toLowerCase();
        if (
          attrName === "href" ||
          attrName === "xlink:href" ||
          attrName.startsWith("on")
        ) {
          child.remove();
          continue;
        }
      }

      if (tag === "style") {
        child.textContent = sanitizeCssText(child.textContent || "", scopeId);
      }

      for (const attr of Array.from(child.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith("on")) {
          child.removeAttribute(attr.name);
          continue;
        }
        if (URL_ATTRS.has(name) && !isSafeSvgUrl(attr.value)) {
          child.removeAttribute(attr.name);
          continue;
        }
        if (name === "style") {
          child.setAttribute(attr.name, sanitizeCssText(attr.value));
        }
      }

      walk(child);
    }
  };

  for (const attr of Array.from(svg.attributes)) {
    const name = attr.name.toLowerCase();
    if (name.startsWith("on")) {
      svg.removeAttribute(attr.name);
      continue;
    }
    if (URL_ATTRS.has(name) && !isSafeSvgUrl(attr.value)) {
      svg.removeAttribute(attr.name);
      continue;
    }
    if (name === "style") {
      svg.setAttribute(attr.name, sanitizeCssText(attr.value));
    }
  }

  walk(svg);

  // Normalize sizing so SVGs never collapse to 0x0 inside flex or MuiCollapse containers
  const rawW = svg.getAttribute("width")?.trim() || "";
  const rawH = svg.getAttribute("height")?.trim() || "";
  let vb = parseViewBoxDimensions(
    svg.getAttribute("viewBox") || svg.getAttribute("viewbox"),
  );

  const numW = rawW && !rawW.endsWith("%") ? parseFloat(rawW) : NaN;
  const numH = rawH && !rawH.endsWith("%") ? parseFloat(rawH) : NaN;

  if (!vb && Number.isFinite(numW) && Number.isFinite(numH) && numW > 0 && numH > 0) {
    svg.setAttribute("viewBox", `0 0 ${numW} ${numH}`);
    vb = { width: numW, height: numH };
  }

  const existingStyle = svg.getAttribute("style") || "";
  const sizingRules: string[] = [
    "display: block",
    "max-width: 100%",
    "margin: 0 auto",
  ];

  if (vb) {
    const targetMaxWidth =
      Number.isFinite(numW) && numW > 0 ? `${numW}px` : "100%";
    svg.setAttribute("width", "100%");
    svg.removeAttribute("height");
    sizingRules.push(
      `width: 100%`,
      `max-width: min(100%, ${targetMaxWidth})`,
      "height: auto",
      `aspect-ratio: ${vb.width} / ${vb.height}`,
    );
  } else {
    // No viewBox and no usable pixel dimensions: ensure non-zero fallback height
    if (!rawW || rawW === "100%") svg.setAttribute("width", "100%");
    if (!rawH || rawH === "100%") {
      svg.setAttribute("height", "320");
    }
  }

  const mergedStyle = [existingStyle.trim(), sizingRules.join("; ")]
    .filter(Boolean)
    .join("; ");
  svg.setAttribute("style", mergedStyle);

  return svg.outerHTML;
}
