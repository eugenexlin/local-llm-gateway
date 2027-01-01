import React, { useMemo, useState } from "react";
import {
  Box,
  IconButton,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from "@mui/material";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import CheckIcon from "@mui/icons-material/Check";
import DownloadIcon from "@mui/icons-material/Download";
import CodeIcon from "@mui/icons-material/Code";
import VisibilityIcon from "@mui/icons-material/Visibility";
import ContrastIcon from "@mui/icons-material/Contrast";
import InlineSvgPreview from "./InlineSvgPreview";

interface CodeBlockProps {
  code: string;
  language?: string;
  isStreaming?: boolean;
}

const LANG_EXTENSION_MAP: Record<string, { ext: string; mime: string }> = {
  svg: { ext: "svg", mime: "image/svg+xml;charset=utf-8" },
  html: { ext: "html", mime: "text/html;charset=utf-8" },
  htm: { ext: "html", mime: "text/html;charset=utf-8" },
  xml: { ext: "xml", mime: "application/xml;charset=utf-8" },
  python: { ext: "py", mime: "text/x-python;charset=utf-8" },
  py: { ext: "py", mime: "text/x-python;charset=utf-8" },
  typescript: { ext: "ts", mime: "text/typescript;charset=utf-8" },
  ts: { ext: "ts", mime: "text/typescript;charset=utf-8" },
  tsx: { ext: "tsx", mime: "text/typescript;charset=utf-8" },
  javascript: { ext: "js", mime: "text/javascript;charset=utf-8" },
  js: { ext: "js", mime: "text/javascript;charset=utf-8" },
  jsx: { ext: "jsx", mime: "text/javascript;charset=utf-8" },
  json: { ext: "json", mime: "application/json;charset=utf-8" },
  csv: { ext: "csv", mime: "text/csv;charset=utf-8" },
  tsv: { ext: "tsv", mime: "text/tab-separated-values;charset=utf-8" },
  css: { ext: "css", mime: "text/css;charset=utf-8" },
  scss: { ext: "scss", mime: "text/x-scss;charset=utf-8" },
  sql: { ext: "sql", mime: "application/sql;charset=utf-8" },
  bash: { ext: "sh", mime: "text/x-shellscript;charset=utf-8" },
  sh: { ext: "sh", mime: "text/x-shellscript;charset=utf-8" },
  zsh: { ext: "sh", mime: "text/x-shellscript;charset=utf-8" },
  powershell: { ext: "ps1", mime: "text/plain;charset=utf-8" },
  ps1: { ext: "ps1", mime: "text/plain;charset=utf-8" },
  yaml: { ext: "yml", mime: "text/yaml;charset=utf-8" },
  yml: { ext: "yml", mime: "text/yaml;charset=utf-8" },
  toml: { ext: "toml", mime: "text/plain;charset=utf-8" },
  markdown: { ext: "md", mime: "text/markdown;charset=utf-8" },
  md: { ext: "md", mime: "text/markdown;charset=utf-8" },
  rust: { ext: "rs", mime: "text/plain;charset=utf-8" },
  rs: { ext: "rs", mime: "text/plain;charset=utf-8" },
  go: { ext: "go", mime: "text/plain;charset=utf-8" },
  cpp: { ext: "cpp", mime: "text/plain;charset=utf-8" },
  c: { ext: "c", mime: "text/plain;charset=utf-8" },
  java: { ext: "java", mime: "text/plain;charset=utf-8" },
  dockerfile: { ext: "Dockerfile", mime: "text/plain;charset=utf-8" },
};

export function looksLikeCompleteSvg(code: string): boolean {
  const trimmed = code.trim();
  const hasStart = /^(?:<\?xml[^>]*>\s*)?(?:<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(
    trimmed,
  );
  return hasStart && /<\/svg>\s*$/i.test(trimmed);
}

function detectVisualKind(
  language: string,
  code: string,
): "svg" | "html" | null {
  const lower = language.toLowerCase();
  if (lower === "svg") return "svg";
  if (looksLikeCompleteSvg(code)) return "svg";
  if (lower === "html" || lower === "htm") return "html";
  return null;
}

const CodeBlock: React.FC<CodeBlockProps> = ({
  code,
  language = "",
  isStreaming = false,
}) => {
  const normalizedLang = language.trim().toLowerCase();
  const visualKind = useMemo(
    () => detectVisualKind(normalizedLang, code),
    [normalizedLang, code],
  );
  const svgComplete = visualKind === "svg" && looksLikeCompleteSvg(code);

  // User override: null means auto (SVG defaults to preview once complete; HTML defaults to code)
  const [viewOverride, setViewOverride] = useState<"preview" | "code" | null>(
    null,
  );
  const [svgDarkBackdrop, setSvgDarkBackdrop] = useState(false);
  const [copied, setCopied] = useState(false);

  const effectiveView: "preview" | "code" =
    viewOverride ??
    (visualKind === "svg" && svgComplete && !isStreaming ? "preview" : "code");

  const displayLabel =
    visualKind === "svg"
      ? "SVG"
      : normalizedLang
        ? normalizedLang.toUpperCase()
        : "CODE";

  const handleCopy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      } else {
        const ta = document.createElement("textarea");
        ta.value = code;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleDownload = () => {
    const meta =
      LANG_EXTENSION_MAP[visualKind === "svg" ? "svg" : normalizedLang] || {
        ext: "txt",
        mime: "text/plain;charset=utf-8",
      };
    const filename =
      meta.ext === "Dockerfile" ? "Dockerfile" : `snippet.${meta.ext}`;
    const blob = new Blob([code], { type: meta.mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  return (
    <Box
      sx={{
        my: 1,
        borderRadius: 1.5,
        border: "1px solid var(--mui-palette-divider)",
        bgcolor: "color-mix(in oklab, var(--mui-palette-text-primary) 7%, var(--mui-palette-background-paper))",
        overflow: "hidden",
        maxWidth: "100%",
        minWidth: 0,
      }}
    >
      {/* Header bar */}
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          px: 1.25,
          py: 0.5,
          borderBottom: "1px solid var(--mui-palette-divider)",
          bgcolor: "color-mix(in oklab, var(--mui-palette-text-primary) 4%, var(--mui-palette-background-paper))",
          minWidth: 0,
        }}
      >
        <Typography
          variant="caption"
          sx={{
            fontFamily: '"Fira Code", "Cascadia Code", "Consolas", monospace',
            fontWeight: 600,
            fontSize: "0.7rem",
            letterSpacing: 0.4,
            opacity: 0.8,
          }}
        >
          {displayLabel}
        </Typography>

        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
          {visualKind && (
            <ToggleButtonGroup
              size="small"
              exclusive
              value={effectiveView}
              onChange={(_, next) => {
                if (next === "preview" || next === "code") {
                  setViewOverride(next);
                }
              }}
              sx={{
                height: 22,
                "& .MuiToggleButton-root": {
                  px: 0.75,
                  py: 0,
                  fontSize: "0.68rem",
                  textTransform: "none",
                  gap: 0.35,
                  lineHeight: 1.2,
                },
              }}
            >
              <ToggleButton value="preview" aria-label="Show rendered preview">
                <VisibilityIcon sx={{ fontSize: 13 }} />
                Preview
              </ToggleButton>
              <ToggleButton value="code" aria-label="Show source code">
                <CodeIcon sx={{ fontSize: 13 }} />
                Code
              </ToggleButton>
            </ToggleButtonGroup>
          )}

          {visualKind === "svg" && effectiveView === "preview" && (
            <Tooltip
              title={
                svgDarkBackdrop
                  ? "Switch to light canvas"
                  : "Switch to dark canvas"
              }
            >
              <IconButton
                size="small"
                onClick={() => setSvgDarkBackdrop((v) => !v)}
                sx={{ p: 0.35 }}
                aria-label="Toggle SVG canvas background"
              >
                <ContrastIcon sx={{ fontSize: 15 }} />
              </IconButton>
            </Tooltip>
          )}

          <Tooltip title={copied ? "Copied" : "Copy code"}>
            <IconButton
              size="small"
              onClick={handleCopy}
              sx={{ p: 0.35 }}
              aria-label="Copy code"
            >
              {copied ? (
                <CheckIcon sx={{ fontSize: 15, color: "success.main" }} />
              ) : (
                <ContentCopyIcon sx={{ fontSize: 15 }} />
              )}
            </IconButton>
          </Tooltip>

          <Tooltip title="Download file">
            <IconButton
              size="small"
              onClick={handleDownload}
              sx={{ p: 0.35 }}
              aria-label="Download code"
            >
              <DownloadIcon sx={{ fontSize: 15 }} />
            </IconButton>
          </Tooltip>
        </Box>
      </Box>

      {/* Body: Sanitized inline SVG preview (Shadow DOM), sandboxed HTML preview, or source code */}
      {effectiveView === "preview" && visualKind === "svg" ? (
        <InlineSvgPreview
          svgMarkup={code}
          darkBackdrop={svgDarkBackdrop}
        />
      ) : effectiveView === "preview" && visualKind === "html" ? (
        <Box
          component="iframe"
          title="HTML preview"
          sandbox="allow-scripts"
          srcDoc={code}
          sx={{
            width: "100%",
            height: 340,
            border: "none",
            display: "block",
            bgcolor: "#ffffff",
          }}
        />
      ) : (
        <Box
          component="pre"
          sx={{
            m: 0,
            p: 1.5,
            fontSize: "0.8125rem",
            fontFamily: '"Fira Code", "Cascadia Code", "Consolas", monospace',
            lineHeight: 1.5,
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            wordBreak: "break-word",
            overflowX: "auto",
            maxWidth: "100%",
          }}
        >
          <code
            style={{
              background: "transparent",
              padding: 0,
              display: "block",
              fontSize: "inherit",
            }}
          >
            {code}
          </code>
        </Box>
      )}
    </Box>
  );
};

export default CodeBlock;
