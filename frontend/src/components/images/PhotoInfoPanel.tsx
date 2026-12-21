import React, { useState } from "react";
import {
  Box,
  Button,
  Divider,
  IconButton,
  Tooltip,
  Typography,
} from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import CheckIcon from "@mui/icons-material/Check";
import LockIcon from "@mui/icons-material/Lock";
import ReplayIcon from "@mui/icons-material/Replay";
import type { GalleryAsset } from "../../hooks/useImageApi";
import { formatTrashDaysLeft } from "../../utils/justifiedLayout";

interface PhotoInfoPanelProps {
  open: boolean;
  asset: GalleryAsset;
  isMobile: boolean;
  onClose: () => void;
  onReuseParams?: (asset: GalleryAsset) => void;
  onUseSeed?: (seed: number) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "Unknown";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const PhotoInfoPanel: React.FC<PhotoInfoPanelProps> = ({
  open,
  asset,
  isMobile,
  onClose,
  onReuseParams,
  onUseSeed,
}) => {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const meta = asset.metadata || {};
  const prompt = typeof meta.prompt === "string" ? meta.prompt : null;
  const negativePrompt =
    typeof meta.negative_prompt === "string" && meta.negative_prompt.trim()
      ? meta.negative_prompt
      : null;
  const timings =
    meta.timings_ms && typeof meta.timings_ms === "object"
      ? (meta.timings_ms as Record<string, number>)
      : null;

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 1400);
  };

  const rows: Array<{ label: string; value: string; copyKey?: string }> = [
    ...(typeof meta.model === "string" ? [{ label: "Model", value: meta.model }] : []),
    {
      label: "Dimensions",
      value:
        asset.width && asset.height ? `${asset.width} x ${asset.height}` : "Unknown",
    },
    { label: "File size", value: `${formatBytes(asset.sizeBytes)} (${asset.mimeType})` },
    { label: "Kind", value: asset.kind },
    ...(meta.seed !== undefined && meta.seed !== null
      ? [{ label: "Seed", value: String(meta.seed), copyKey: "seed" }]
      : []),
    ...(meta.steps !== undefined && meta.steps !== null
      ? [{ label: "Steps", value: String(meta.steps) }]
      : []),
    ...(meta.guidance_scale !== undefined && meta.guidance_scale !== null
      ? [{ label: "Guidance", value: String(meta.guidance_scale) }]
      : []),
    ...(typeof meta.lora === "string" && meta.lora
      ? [
          {
            label: "LoRA",
            value:
              meta.lora_scale !== undefined
                ? `${meta.lora} (${meta.lora_scale})`
                : meta.lora,
          },
        ]
      : []),
    {
      label: "Created",
      value: new Date(asset.createdAt).toLocaleString(),
    },
  ];

  const daysLeft = formatTrashDaysLeft(asset.deletedAt);

  const panelBody = (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        height: isMobile ? "auto" : "100%",
        bgcolor: "background.paper",
        color: "text.primary",
      }}
    >
      {/* Header */}
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          px: 2,
          py: 1.5,
          borderBottom: "1px solid",
          borderColor: "divider",
          flexShrink: 0,
        }}
      >
        <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
          Details
        </Typography>
        <IconButton size="small" onClick={onClose} aria-label="Close details">
          <CloseIcon fontSize="small" />
        </IconButton>
      </Box>

      {/* Scrollable Metadata */}
      <Box
        sx={{
          flex: isMobile ? "none" : 1,
          overflowY: isMobile ? "visible" : "auto",
          px: 2,
          py: 2,
          display: "flex",
          flexDirection: "column",
          gap: 2,
        }}
      >
        {prompt && (
          <Box>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 0.5 }}>
              <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em" }}>
                Prompt
              </Typography>
              <Tooltip title={copiedKey === "prompt" ? "Copied" : "Copy prompt"}>
                <IconButton size="small" onClick={() => copyText("prompt", prompt)}>
                  {copiedKey === "prompt" ? (
                    <CheckIcon sx={{ fontSize: 15 }} color="primary" />
                  ) : (
                    <ContentCopyIcon sx={{ fontSize: 15 }} />
                  )}
                </IconButton>
              </Tooltip>
            </Box>
            <Typography
              variant="body2"
              sx={{
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                p: 1.25,
                borderRadius: 1.5,
                bgcolor: "action.hover",
                lineHeight: 1.5,
              }}
            >
              {prompt}
            </Typography>
          </Box>
        )}

        {negativePrompt && (
          <Box>
            <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em", display: "block", mb: 0.5 }}>
              Negative Prompt
            </Typography>
            <Typography
              variant="body2"
              color="text.secondary"
              sx={{
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                p: 1.25,
                borderRadius: 1.5,
                bgcolor: "action.hover",
              }}
            >
              {negativePrompt}
            </Typography>
          </Box>
        )}

        <Divider />

        <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
          {rows.map((row) => (
            <Box
              key={row.label}
              sx={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 1.5,
              }}
            >
              <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
                {row.label}
              </Typography>
              <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, minWidth: 0 }}>
                <Typography
                  variant="body2"
                  sx={{
                    fontFamily: row.copyKey ? "monospace" : undefined,
                    fontSize: "0.82rem",
                    textAlign: "right",
                    wordBreak: "break-word",
                  }}
                >
                  {row.value}
                </Typography>
                {row.copyKey === "seed" && onUseSeed && !asset.deletedAt && (
                  <Tooltip title="Lock this seed in Advanced mode">
                    <IconButton
                      size="small"
                      onClick={() => onUseSeed(Number(row.value))}
                      aria-label="Use this seed"
                    >
                      <LockIcon sx={{ fontSize: 14 }} />
                    </IconButton>
                  </Tooltip>
                )}
                {row.copyKey && (
                  <IconButton
                    size="small"
                    onClick={() => copyText(row.copyKey!, row.value)}
                    aria-label={`Copy ${row.label}`}
                  >
                    {copiedKey === row.copyKey ? (
                      <CheckIcon sx={{ fontSize: 14 }} color="primary" />
                    ) : (
                      <ContentCopyIcon sx={{ fontSize: 14 }} />
                    )}
                  </IconButton>
                )}
              </Box>
            </Box>
          ))}
        </Box>

        {timings && typeof timings.total === "number" && (
          <>
            <Divider />
            <Box>
              <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em", display: "block", mb: 0.75 }}>
                Timings
              </Typography>
              <Typography variant="caption" sx={{ fontFamily: "monospace", color: "text.secondary" }}>
                {`total ${(timings.total / 1000).toFixed(1)}s`}
                {timings.text !== undefined ? ` | text ${Math.round(timings.text)}ms` : ""}
                {timings.dit !== undefined ? ` | dit ${Math.round(timings.dit)}ms` : ""}
                {timings.vae !== undefined ? ` | vae ${Math.round(timings.vae)}ms` : ""}
              </Typography>
            </Box>
          </>
        )}

        {asset.deletedAt && (
          <Box sx={{ p: 1.25, borderRadius: 1.5, bgcolor: "rgba(239, 68, 68, 0.12)" }}>
            <Typography variant="caption" color="error.main">
              In Trash ({daysLeft ? `${daysLeft} remaining` : "expiring soon"}). Permanent purge runs automatically after 7 days.
            </Typography>
          </Box>
        )}

        {prompt && onReuseParams && !asset.deletedAt && (
          <Button
            variant="outlined"
            color="primary"
            startIcon={<ReplayIcon />}
            onClick={() => onReuseParams(asset)}
            fullWidth
            sx={{ mt: 0.5 }}
          >
            Reuse prompt &amp; settings
          </Button>
        )}
      </Box>
    </Box>
  );

  if (isMobile) {
    if (!open) return null;
    return (
      <Box
        data-viewer-info-panel="true"
        sx={{
          width: "100%",
          height: "auto",
          flexShrink: 0,
          borderTop: "1px solid",
          borderColor: "divider",
          overflow: "visible",
          touchAction: "none",
          overscrollBehavior: "contain",
          bgcolor: "background.paper",
        }}
      >
        {panelBody}
      </Box>
    );
  }

  if (!open) return null;

  return (
    <Box
      onClick={(e) => e.stopPropagation()}
      sx={{
        width: 340,
        flexShrink: 0,
        height: "100%",
        borderLeft: "1px solid",
        borderColor: "divider",
        overflow: "hidden",
      }}
    >
      {panelBody}
    </Box>
  );
};

export default PhotoInfoPanel;
