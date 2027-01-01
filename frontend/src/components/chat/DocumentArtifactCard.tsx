import React, { useEffect, useState } from "react";
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  IconButton,
  Menu,
  MenuItem,
  Tooltip,
  Typography,
} from "@mui/material";
import DescriptionIcon from "@mui/icons-material/Description";
import DownloadIcon from "@mui/icons-material/Download";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
import CodeIcon from "@mui/icons-material/Code";
import VisibilityIcon from "@mui/icons-material/Visibility";
import type { DocumentArtifactSummary } from "../../types/chat";
import { formatTokenCount } from "../../utils/format";
import InlineSvgPreview from "./InlineSvgPreview";

interface DocumentArtifactCardProps {
  documents: DocumentArtifactSummary[];
  variant: "upload" | "artifact";
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const DOWNLOAD_FORMATS: Array<{ key: string; label: string }> = [
  { key: "original", label: "Original file" },
  { key: "docx", label: "Word (.docx)" },
  { key: "pdf", label: "PDF (.pdf)" },
  { key: "xlsx", label: "Excel (.xlsx)" },
  { key: "md", label: "Markdown (.md)" },
  { key: "csv", label: "CSV (.csv)" },
  { key: "txt", label: "Plain Text (.txt)" },
];

const SingleArtifactItem: React.FC<{
  doc: DocumentArtifactSummary;
  variant: "upload" | "artifact";
}> = ({ doc, variant }) => {
  const [expanded, setExpanded] = useState(variant === "artifact");
  const [showSource, setShowSource] = useState(false);
  const [fullText, setFullText] = useState<string | null>(null);
  const [loadingFullText, setLoadingFullText] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const [copied, setCopied] = useState(false);

  const isScannedPdf = doc.metadata?.isScannedPdf === true;
  const pageCount =
    typeof doc.metadata?.pageCount === "number" ? doc.metadata.pageCount : null;
  const isHtml = doc.format === "html";
  const isSvg = doc.format === "svg";

  // `doc.previewText` is truncated (1200-4000 chars) by the server summary API.
  // For SVG and HTML artifacts, fetch the full untruncated file from `downloadUrl`
  // so large charts/pages render completely instead of cutting off mid-markup.
  const previewLooksTruncated = Boolean(
    (isSvg || isHtml) &&
      doc.downloadUrl &&
      (!doc.previewText ||
        doc.sizeBytes > doc.previewText.length ||
        (isSvg && !/<\/svg>\s*$/i.test(doc.previewText.trim()))),
  );

  useEffect(() => {
    if (!expanded || !previewLooksTruncated || fullText !== null) return;
    let cancelled = false;
    setLoadingFullText(true);
    fetch(doc.downloadUrl, { credentials: "include", cache: "no-store" })
      .then((res) => (res.ok ? res.text() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((text) => {
        if (!cancelled) setFullText(text);
      })
      .catch(() => {
        // fall back to previewText
      })
      .finally(() => {
        if (!cancelled) setLoadingFullText(false);
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, previewLooksTruncated, fullText, doc.downloadUrl]);

  const effectiveText = fullText ?? doc.previewText ?? "";

  const triggerDownload = (formatKey: string) => {
    const sep = doc.downloadUrl.includes("?") ? "&" : "?";
    const url =
      formatKey === "original"
        ? doc.downloadUrl
        : `${doc.downloadUrl}${sep}format=${encodeURIComponent(formatKey)}`;
    const link = document.createElement("a");
    link.href = url;
    link.download = doc.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setMenuAnchor(null);
  };

  const handleCopy = async () => {
    if (!effectiveText) return;
    try {
      await navigator.clipboard.writeText(effectiveText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  if (variant === "upload") {
    return (
      <Box
        sx={{
          display: "inline-flex",
          alignItems: "center",
          gap: 0.75,
          px: 1.25,
          py: 0.5,
          borderRadius: 1.5,
          border: "1px solid",
          borderColor: isScannedPdf ? "warning.main" : "divider",
          bgcolor: "action.hover",
          maxWidth: "100%",
        }}
      >
        <DescriptionIcon sx={{ fontSize: 16, opacity: 0.8 }} />
        <Typography
          variant="caption"
          sx={{
            fontWeight: 600,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            maxWidth: 220,
          }}
        >
          {doc.filename}
        </Typography>
        <Chip
          label={doc.format.toUpperCase()}
          size="small"
          sx={{ height: 18, fontSize: "0.625rem" }}
        />
        {doc.estimatedTokens > 0 && (
          <Typography variant="caption" sx={{ opacity: 0.65 }}>
            ~{formatTokenCount(doc.estimatedTokens)} tok
          </Typography>
        )}
        {pageCount !== null && (
          <Typography variant="caption" sx={{ opacity: 0.65 }}>
            {pageCount}p
          </Typography>
        )}
        {isScannedPdf && (
          <Tooltip title="Minimal extractable text detected (likely scanned PDF)">
            <WarningAmberIcon sx={{ fontSize: 15, color: "warning.main" }} />
          </Tooltip>
        )}
        <Tooltip title="Download original">
          <IconButton
            size="small"
            onClick={(e) => {
              e.stopPropagation();
              triggerDownload("original");
            }}
            sx={{ p: 0.25 }}
          >
            <DownloadIcon sx={{ fontSize: 15 }} />
          </IconButton>
        </Tooltip>
      </Box>
    );
  }

  return (
    <Box
      sx={{
        border: "1px solid",
        borderColor: "divider",
        borderRadius: 2,
        overflow: "hidden",
        my: 1,
        bgcolor: "background.paper",
        minWidth: 0,
        maxWidth: "100%",
      }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1,
          px: 1.5,
          py: 1,
          bgcolor: "action.hover",
          borderBottom: expanded && doc.previewText ? "1px solid" : "none",
          borderColor: "divider",
          flexWrap: "wrap",
        }}
      >
        <DescriptionIcon sx={{ fontSize: 18, color: "primary.main" }} />
        <Box sx={{ flex: 1, minWidth: 140 }}>
          <Typography variant="body2" sx={{ fontWeight: 600, lineHeight: 1.2 }}>
            {(doc.metadata?.title as string) || doc.filename}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {doc.filename} · {doc.format.toUpperCase()} · {formatBytes(doc.sizeBytes)}
          </Typography>
        </Box>
        {(isHtml || isSvg) && doc.previewText && (
          <Tooltip title={showSource ? "Show preview" : "Show source"}>
            <IconButton
              size="small"
              onClick={() => setShowSource((v) => !v)}
              aria-label={showSource ? "Show preview" : "Show source"}
            >
              {showSource ? (
                <VisibilityIcon fontSize="small" />
              ) : (
                <CodeIcon fontSize="small" />
              )}
            </IconButton>
          </Tooltip>
        )}
        {doc.previewText && (
          <Tooltip title={copied ? "Copied" : "Copy content"}>
            <IconButton size="small" onClick={handleCopy}>
              <ContentCopyIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
        <Button
          size="small"
          variant="outlined"
          startIcon={<DownloadIcon fontSize="small" />}
          onClick={(e) => {
            e.stopPropagation();
            setMenuAnchor(e.currentTarget);
          }}
          sx={{ textTransform: "none", fontSize: "0.75rem", py: 0.25 }}
        >
          Download
        </Button>
        <Menu
          anchorEl={menuAnchor}
          open={Boolean(menuAnchor)}
          onClose={() => setMenuAnchor(null)}
        >
          {DOWNLOAD_FORMATS.map((fmt) => (
            <MenuItem
              key={fmt.key}
              onClick={() => triggerDownload(fmt.key)}
              sx={{ fontSize: "0.8125rem" }}
            >
              {fmt.label}
            </MenuItem>
          ))}
        </Menu>
        {doc.previewText && (
          <IconButton size="small" onClick={() => setExpanded((v) => !v)}>
            {expanded ? (
              <ExpandLessIcon fontSize="small" />
            ) : (
              <ExpandMoreIcon fontSize="small" />
            )}
          </IconButton>
        )}
      </Box>

      {(effectiveText || loadingFullText) && (
        <Collapse in={expanded} unmountOnExit>
          {loadingFullText && previewLooksTruncated && !fullText ? (
            <Box sx={{ p: 3, display: "flex", justifyContent: "center" }}>
              <CircularProgress size={22} />
            </Box>
          ) : isSvg && !showSource ? (
            <InlineSvgPreview svgMarkup={effectiveText} />
          ) : isHtml && !showSource ? (
            <Box
              component="iframe"
              title={doc.filename}
              sandbox="allow-scripts"
              srcDoc={effectiveText}
              sx={{
                width: "100%",
                height: 280,
                border: "none",
                bgcolor: "#ffffff",
                display: "block",
              }}
            />
          ) : (
            <Box
              component="pre"
              sx={{
                m: 0,
                p: 1.5,
                maxHeight: 280,
                maxWidth: "100%",
                overflow: "auto",
                fontSize: "0.78rem",
                fontFamily:
                  '"Fira Code", "Cascadia Code", "Consolas", monospace',
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                wordBreak: "break-word",
              }}
            >
              {effectiveText}
            </Box>
          )}
        </Collapse>
      )}
    </Box>
  );
};

const DocumentArtifactCard: React.FC<DocumentArtifactCardProps> = ({
  documents,
  variant,
}) => {
  if (!documents || documents.length === 0) return null;

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: variant === "artifact" ? "column" : "row",
        flexWrap: variant === "upload" ? "wrap" : "nowrap",
        gap: 0.75,
        my: 0.75,
        minWidth: 0,
        maxWidth: "100%",
      }}
    >
      {documents.map((doc) => (
        <SingleArtifactItem key={doc.id} doc={doc} variant={variant} />
      ))}
    </Box>
  );
};

export default DocumentArtifactCard;
