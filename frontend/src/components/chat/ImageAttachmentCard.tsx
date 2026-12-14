import React, { useState } from "react";
import { Box, Chip, IconButton, Tooltip, Typography } from "@mui/material";
import EditIcon from "@mui/icons-material/Edit";
import ImageLightbox from "../images/ImageLightbox";

export interface AttachmentLike {
  assetId: string;
  url: string;
  mimeType?: string;
  width?: number | null;
  height?: number | null;
  /** Optional params popover payload for generated/edited images. */
  metadata?: Record<string, unknown>;
  /** "upload" | "mask" | "generated" | "edited" — used for chip label. */
  kind?: string;
}

interface Props {
  attachments: AttachmentLike[];
  onEdit?: (attachment: AttachmentLike) => void;
  variant?: "inline" | "artifact";
}

const paramChip = (label: string, value: unknown) => {
  if (value === undefined || value === null || value === "") return null;
  return (
    <Tooltip key={label} title={String(value)}>
      <Chip size="small" label={`${label}: ${String(value)}`} sx={{ height: 18, fontSize: 10 }} />
    </Tooltip>
  );
};

const ImageAttachmentCard: React.FC<Props> = ({ attachments, onEdit, variant = "inline" }) => {
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);
  if (!attachments?.length) return null;

  return (
    <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap", my: variant === "artifact" ? 1 : 0.5 }}>
      {attachments.map((a, i) => (
        <Box key={a.assetId || i} sx={{ position: "relative" }}>
          <Tooltip title="Click to enlarge">
            <Box
              component="img"
              src={a.url}
              onClick={() => setLightboxSrc(a.url)}
              loading="lazy"
              sx={{
                height: variant === "artifact" ? 180 : 72,
                maxWidth: 260,
                borderRadius: 1,
                border: "1px solid",
                borderColor: "divider",
                cursor: "zoom-in",
                display: "block",
                objectFit: "cover",
              }}
            />
          </Tooltip>
          {onEdit && (
            <IconButton
              size="small"
              onClick={(e) => {
                e.stopPropagation();
                onEdit(a);
              }}
              sx={{ position: "absolute", top: 2, right: 2, bgcolor: "rgba(0,0,0,0.5)", color: "#fff" }}
            >
              <EditIcon fontSize="inherit" />
            </IconButton>
          )}
          {(a.metadata || a.kind === "generated" || a.kind === "edited") && (
            <Box sx={{ display: "flex", gap: 0.3, flexWrap: "wrap", mt: 0.25 }}>
              {paramChip("seed", (a.metadata as any)?.seed)}
              {paramChip("steps", (a.metadata as any)?.steps)}
              {paramChip(
                "total",
                typeof (a.metadata as any)?.timings_ms?.total === "number"
                  ? `${((a.metadata as any).timings_ms.total / 1000).toFixed(1)}s`
                  : undefined,
              )}
            </Box>
          )}
          {(a.width || a.height) && (
            <Typography variant="caption" sx={{ display: "block", opacity: 0.6 }}>
              {a.width}x{a.height}
            </Typography>
          )}
        </Box>
      ))}
      <ImageLightbox open={!!lightboxSrc} src={lightboxSrc || ""} onClose={() => setLightboxSrc(null)} />
    </Box>
  );
};

export default ImageAttachmentCard;
