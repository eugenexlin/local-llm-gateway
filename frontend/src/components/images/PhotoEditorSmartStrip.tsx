import React from "react";
import {
  Box,
  Button,
  CircularProgress,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import AddCircleOutlineIcon from "@mui/icons-material/AddCircleOutline";
import CheckIcon from "@mui/icons-material/Check";
import RemoveCircleOutlineIcon from "@mui/icons-material/RemoveCircleOutline";
import type { SegmentMaskScope } from "../../hooks/useImageApi";
import type { MaskToolMode } from "../../hooks/useMaskCanvas";

export type SelectionPolarity = "add" | "subtract";

interface PhotoEditorSmartStripProps {
  brushMode: MaskToolMode;
  polarity: SelectionPolarity;
  smartScope: SegmentMaskScope;
  promptCount: number;
  smartLoading: boolean;
  onPolarityChange: (p: SelectionPolarity) => void;
  onSmartScopeChange: (s: SegmentMaskScope) => void;
  onApplyPrompts: () => void;
}

export const PhotoEditorSmartStrip: React.FC<PhotoEditorSmartStripProps> = ({
  brushMode,
  polarity,
  smartScope,
  promptCount,
  smartLoading,
  onPolarityChange,
  onSmartScopeChange,
  onApplyPrompts,
}) => {
  if (brushMode !== "smart_select" && brushMode !== "lasso") return null;

  const isSmart = brushMode === "smart_select";

  return (
    <Box
      sx={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 1.25,
        px: 2,
        py: 0.6,
        bgcolor: "action.hover",
        borderBottom: "1px solid",
        borderColor: "divider",
        flexShrink: 0,
      }}
    >
      <ToggleButtonGroup
        size="small"
        exclusive
        value={polarity}
        onChange={(_, val: SelectionPolarity | null) => {
          if (val) onPolarityChange(val);
        }}
        sx={{
          "& .MuiToggleButton-root": {
            textTransform: "none",
            px: 1,
            py: 0.25,
            fontSize: "0.75rem",
            gap: 0.4,
          },
        }}
      >
        <ToggleButton value="add" color="success">
          <AddCircleOutlineIcon sx={{ fontSize: 15 }} />
          {isSmart ? "Include" : "Add"}
        </ToggleButton>
        <ToggleButton value="subtract" color="error">
          <RemoveCircleOutlineIcon sx={{ fontSize: 15 }} />
          {isSmart ? "Exclude" : "Subtract"}
        </ToggleButton>
      </ToggleButtonGroup>

      {isSmart && (
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
          <Typography variant="caption" color="text.secondary">
            Pin scope
          </Typography>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={smartScope}
            onChange={(_, val: SegmentMaskScope | null) => {
              if (val) onSmartScopeChange(val);
            }}
            sx={{
              "& .MuiToggleButton-root": {
                textTransform: "none",
                px: 0.9,
                py: 0.25,
                fontSize: "0.73rem",
              },
            }}
          >
            <ToggleButton value="whole">Whole</ToggleButton>
            <ToggleButton value="medium">Medium</ToggleButton>
            <ToggleButton value="part">Part</ToggleButton>
            <ToggleButton value="auto">Auto</ToggleButton>
          </ToggleButtonGroup>
        </Box>
      )}

      {isSmart && promptCount > 0 && (
        <Button
          size="small"
          variant="contained"
          color="primary"
          startIcon={<CheckIcon sx={{ fontSize: 15 }} />}
          onClick={onApplyPrompts}
          disabled={smartLoading}
          sx={{ textTransform: "none", fontSize: "0.75rem", py: 0.25, px: 1.1 }}
        >
          Apply ({promptCount})
        </Button>
      )}

      <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, ml: "auto" }}>
        {smartLoading && <CircularProgress size={14} />}
        <Typography variant="caption" color="text.secondary">
          {isSmart
            ? "Tap for pin · Drag for box · Click pin to delete · Alt/Ctrl flips +/-"
            : "Drag a freehand loop to add or erase · Alt/Ctrl flips +/-"}
        </Typography>
      </Box>
    </Box>
  );
};

export default PhotoEditorSmartStrip;
