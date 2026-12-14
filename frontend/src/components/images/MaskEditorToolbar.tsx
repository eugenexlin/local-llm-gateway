import React from "react";
import { Box, IconButton, Slider, Tooltip, Typography } from "@mui/material";
import BrushIcon from "@mui/icons-material/Brush";
import CleaningServicesIcon from "@mui/icons-material/CleaningServices";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import FitScreenIcon from "@mui/icons-material/FitScreen";
import InvertColorsIcon from "@mui/icons-material/InvertColors";
import PanToolIcon from "@mui/icons-material/PanTool";
import RedoIcon from "@mui/icons-material/Redo";
import UndoIcon from "@mui/icons-material/Undo";
import VisibilityIcon from "@mui/icons-material/Visibility";
import ZoomInIcon from "@mui/icons-material/ZoomIn";
import ZoomOutIcon from "@mui/icons-material/ZoomOut";
import type { MaskToolMode } from "../../hooks/useMaskCanvas";

interface MaskEditorHeaderToolsProps {
  tool: MaskToolMode;
  canUndo: boolean;
  canRedo: boolean;
  previewMaskOnly: boolean;
  onToolChange: (tool: MaskToolMode) => void;
  onUndo: () => void;
  onRedo: () => void;
  onInvert: () => void;
  onClear: () => void;
  onTogglePreview: () => void;
}

export const MaskEditorHeaderTools: React.FC<MaskEditorHeaderToolsProps> = ({
  tool,
  canUndo,
  canRedo,
  previewMaskOnly,
  onToolChange,
  onUndo,
  onRedo,
  onInvert,
  onClear,
  onTogglePreview,
}) => (
  <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
    <Tooltip title="Brush (paint area to regenerate)">
      <IconButton
        size="small"
        color={tool === "brush" ? "primary" : "default"}
        onClick={() => onToolChange("brush")}
        aria-label="Brush tool"
      >
        <BrushIcon fontSize="small" />
      </IconButton>
    </Tooltip>
    <Tooltip title="Eraser (preserve area)">
      <IconButton
        size="small"
        color={tool === "eraser" ? "primary" : "default"}
        onClick={() => onToolChange("eraser")}
        aria-label="Eraser tool"
      >
        <CleaningServicesIcon fontSize="small" />
      </IconButton>
    </Tooltip>
    <Tooltip title="Pan (or hold Space)">
      <IconButton
        size="small"
        color={tool === "pan" ? "primary" : "default"}
        onClick={() => onToolChange("pan")}
        aria-label="Pan tool"
      >
        <PanToolIcon fontSize="small" />
      </IconButton>
    </Tooltip>

    <Box sx={{ width: 8 }} />

    <Tooltip title="Undo (Ctrl+Z)">
      <span>
        <IconButton size="small" disabled={!canUndo} onClick={onUndo} aria-label="Undo">
          <UndoIcon fontSize="small" />
        </IconButton>
      </span>
    </Tooltip>
    <Tooltip title="Redo (Ctrl+Shift+Z)">
      <span>
        <IconButton size="small" disabled={!canRedo} onClick={onRedo} aria-label="Redo">
          <RedoIcon fontSize="small" />
        </IconButton>
      </span>
    </Tooltip>
    <Tooltip title="Invert mask">
      <IconButton size="small" onClick={onInvert} aria-label="Invert mask">
        <InvertColorsIcon fontSize="small" />
      </IconButton>
    </Tooltip>
    <Tooltip title="Clear mask">
      <IconButton size="small" onClick={onClear} aria-label="Clear mask">
        <DeleteOutlineIcon fontSize="small" />
      </IconButton>
    </Tooltip>
    <Tooltip title={previewMaskOnly ? "Show photo overlay" : "Preview B&W mask"}>
      <IconButton
        size="small"
        color={previewMaskOnly ? "primary" : "default"}
        onClick={onTogglePreview}
        aria-label="Toggle mask preview"
      >
        <VisibilityIcon fontSize="small" />
      </IconButton>
    </Tooltip>
  </Box>
);

interface MaskEditorSlidersBarProps {
  isMobile: boolean;
  brushRadius: number;
  zoom: number;
  dilatePx: number;
  featherPx: number;
  onBrushRadiusChange: (v: number) => void;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onFitToView: () => void;
  onDilateChange: (v: number) => void;
  onFeatherChange: (v: number) => void;
}

export const MaskEditorSlidersBar: React.FC<MaskEditorSlidersBarProps> = ({
  isMobile,
  brushRadius,
  zoom,
  dilatePx,
  featherPx,
  onBrushRadiusChange,
  onZoomOut,
  onZoomIn,
  onFitToView,
  onDilateChange,
  onFeatherChange,
}) => (
  <Box
    sx={{
      display: "flex",
      flexWrap: "wrap",
      alignItems: "center",
      gap: isMobile ? 1.25 : 2,
      px: 2,
      py: 1,
      borderBottom: "1px solid",
      borderColor: "divider",
      flexShrink: 0,
    }}
  >
    <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 150 }}>
      <Typography variant="caption" color="text.secondary" sx={{ minWidth: 42 }}>
        Brush
      </Typography>
      <Slider
        size="small"
        value={brushRadius}
        min={0.01}
        max={0.25}
        step={0.005}
        onChange={(_, v) => onBrushRadiusChange(v as number)}
        sx={{ width: isMobile ? 96 : 120 }}
      />
    </Box>

    <Box sx={{ display: "flex", alignItems: "center", gap: 0.25 }}>
      <IconButton size="small" onClick={onZoomOut} aria-label="Zoom out">
        <ZoomOutIcon fontSize="small" />
      </IconButton>
      <Typography variant="caption" sx={{ minWidth: 38, textAlign: "center" }}>
        {Math.round(zoom * 100)}%
      </Typography>
      <IconButton size="small" onClick={onZoomIn} aria-label="Zoom in">
        <ZoomInIcon fontSize="small" />
      </IconButton>
      <Tooltip title="Fit to view">
        <IconButton size="small" onClick={onFitToView} aria-label="Fit to view">
          <FitScreenIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    </Box>

    <Box sx={{ display: "flex", alignItems: "center", gap: 1, ml: isMobile ? 0 : "auto" }}>
      <Typography variant="caption" color="text.secondary">
        Dilate {dilatePx}px
      </Typography>
      <Slider
        size="small"
        value={dilatePx}
        min={0}
        max={32}
        step={1}
        onChange={(_, v) => onDilateChange(v as number)}
        sx={{ width: 72 }}
      />
      <Typography variant="caption" color="text.secondary" sx={{ ml: 0.5 }}>
        Feather {featherPx}px
      </Typography>
      <Slider
        size="small"
        value={featherPx}
        min={0}
        max={64}
        step={1}
        onChange={(_, v) => onFeatherChange(v as number)}
        sx={{ width: 72 }}
      />
    </Box>
  </Box>
);
