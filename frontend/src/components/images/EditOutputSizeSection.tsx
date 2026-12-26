import React from "react";
import { Box, Typography } from "@mui/material";
import SizeSelectorControl from "./SizeSelectorControl";
import type { EditSizeMode, RefImageItem } from "./studioTools";

interface EditOutputSizeSectionProps {
  refImages: RefImageItem[];
  hasMask: boolean;
  editSizeMode: EditSizeMode;
  width: number;
  height: number;
  isMobile: boolean;
  onEditSizeModeChange: (mode: EditSizeMode) => void;
  onDimensionsChange: (width: number, height: number) => void;
}

/**
 * Output dimension controls for Reference Image edits:
 * - Locked to Image #1 when a painted mask is active (stitches at native resolution).
 * - Toggleable between Match #1 and Custom (full SizeSelectorControl) when unmasked.
 */
const EditOutputSizeSection: React.FC<EditOutputSizeSectionProps> = ({
  refImages,
  hasMask,
  editSizeMode,
  width,
  height,
  isMobile,
  onEditSizeModeChange,
  onDimensionsChange,
}) => {
  const ref0 = refImages[0];
  const refDims = ref0?.width && ref0?.height ? `${ref0.width} x ${ref0.height}` : null;

  if (hasMask) {
    return (
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          px: 1.5,
          py: 1,
          borderRadius: 1.5,
          border: "1px solid",
          borderColor: "divider",
          bgcolor: "action.hover",
        }}
      >
        <Box>
          <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600, display: "block" }}>
            Output size
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: "0.72rem" }}>
            {refDims
              ? `Locked to Image #1 (${refDims})`
              : "Locked to Image #1 (preserves original resolution)"}
          </Typography>
        </Box>
      </Box>
    );
  }

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
        <Box>
          <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600, display: "block" }}>
            Output size
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: "0.7rem" }}>
            {editSizeMode === "match_ref"
              ? refDims
                ? `Matches Image #1 (${refDims})`
                : "Matches Image #1 aspect ratio"
              : "Choose dimensions for the new scene"}
          </Typography>
        </Box>
        <Box
          role="group"
          aria-label="Output size mode"
          sx={{
            display: "inline-grid",
            gridTemplateColumns: "auto auto",
            p: "2px",
            borderRadius: "9999px",
            border: "1px solid",
            borderColor: "divider",
            bgcolor: "action.hover",
            flexShrink: 0,
          }}
        >
          {(
            [
              { id: "match_ref", label: "Match #1" },
              { id: "custom", label: "Custom" },
            ] as const
          ).map((opt) => {
            const active = editSizeMode === opt.id;
            return (
              <Box
                key={opt.id}
                component="button"
                type="button"
                aria-pressed={active}
                onClick={() => onEditSizeModeChange(opt.id)}
                sx={{
                  height: 26,
                  px: 1.25,
                  borderRadius: "9999px",
                  border: "none",
                  bgcolor: active ? "primary.main" : "transparent",
                  color: active ? "primary.contrastText" : "text.secondary",
                  cursor: "pointer",
                  fontSize: "0.74rem",
                  fontWeight: 600,
                  fontFamily: "inherit",
                  transition: "all 140ms ease",
                  whiteSpace: "nowrap",
                }}
              >
                {opt.label}
              </Box>
            );
          })}
        </Box>
      </Box>
      {editSizeMode === "custom" && (
        <SizeSelectorControl
          width={width}
          height={height}
          isMobile={isMobile}
          onChange={onDimensionsChange}
        />
      )}
    </Box>
  );
};

export default EditOutputSizeSection;
