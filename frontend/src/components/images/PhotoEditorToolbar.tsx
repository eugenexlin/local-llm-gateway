import React from "react";
import {
  Box,
  Button,
  IconButton,
  Slider,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import AutoFixNormalIcon from "@mui/icons-material/AutoFixNormal";
import BrushIcon from "@mui/icons-material/Brush";
import ContentCutIcon from "@mui/icons-material/ContentCut";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import FitScreenIcon from "@mui/icons-material/FitScreen";
import InvertColorsIcon from "@mui/icons-material/InvertColors";
import PanToolIcon from "@mui/icons-material/PanTool";
import PersonSearchIcon from "@mui/icons-material/PersonSearch";
import PhotoLibraryOutlinedIcon from "@mui/icons-material/PhotoLibraryOutlined";
import RedoIcon from "@mui/icons-material/Redo";
import TouchAppIcon from "@mui/icons-material/TouchApp";
import UndoIcon from "@mui/icons-material/Undo";
import VisibilityIcon from "@mui/icons-material/Visibility";
import ZoomInIcon from "@mui/icons-material/ZoomIn";
import ZoomOutIcon from "@mui/icons-material/ZoomOut";
import type { GalleryAsset, VisionCapabilities } from "../../hooks/useImageApi";
import type { MaskToolMode } from "../../hooks/useMaskCanvas";
import { EraserSvgIcon, LassoSvgIcon } from "./EditorToolIcons";
export { PhotoEditorFooterControls } from "./PhotoEditorFooter";

export type PhotoEditorTool = "erase" | "replace" | "cutout";

interface HeaderBarProps {
  asset: GalleryAsset;
  activeTool: PhotoEditorTool;
  capabilities: VisionCapabilities;
  running: boolean;
  onToolChange: (tool: PhotoEditorTool) => void;
  onBack: () => void;
  onBackToGallery: () => void;
}

export const PhotoEditorHeaderBar: React.FC<HeaderBarProps> = ({
  asset,
  activeTool,
  capabilities,
  running,
  onToolChange,
  onBack,
  onBackToGallery,
}) => (
  <Box
    sx={{
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 1,
      flexWrap: "wrap",
      px: 2,
      py: 1,
      borderBottom: "1px solid",
      borderColor: "divider",
      flexShrink: 0,
    }}
  >
    <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
      <Tooltip title="Back to photo">
        <span>
          <IconButton size="small" onClick={onBack} disabled={running} aria-label="Back to photo">
            <ArrowBackIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <AutoFixNormalIcon color="primary" fontSize="small" />
      <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
        Photo Editor
      </Typography>
      {asset.width && asset.height && (
        <Typography variant="caption" color="text.secondary">
          {asset.width}x{asset.height}
        </Typography>
      )}
    </Box>

    <ToggleButtonGroup
      size="small"
      exclusive
      value={activeTool}
      onChange={(_, val: PhotoEditorTool | null) => {
        if (val && !running) onToolChange(val);
      }}
    >
      <ToggleButton value="erase" sx={{ textTransform: "none", gap: 0.5, px: 1.25 }}>
        <AutoFixNormalIcon sx={{ fontSize: 16 }} />
        Magic Eraser
      </ToggleButton>
      <ToggleButton value="replace" sx={{ textTransform: "none", gap: 0.5, px: 1.25 }}>
        <AutoAwesomeIcon sx={{ fontSize: 16 }} />
        Replace
      </ToggleButton>
      <Tooltip
        title={
          capabilities.cutout.available || capabilities.segment.available
            ? "Extract subject with transparent background"
            : capabilities.cutout.reason || "Not available on connected servers"
        }
      >
        <span>
          <ToggleButton value="cutout" sx={{ textTransform: "none", gap: 0.5, px: 1.25 }}>
            <ContentCutIcon sx={{ fontSize: 16 }} />
            Cutout
          </ToggleButton>
        </span>
      </Tooltip>
    </ToggleButtonGroup>

    <Button
      size="small"
      variant="text"
      startIcon={<PhotoLibraryOutlinedIcon fontSize="small" />}
      onClick={onBackToGallery}
      disabled={running}
      sx={{ textTransform: "none" }}
    >
      Gallery
    </Button>
  </Box>
);

interface BrushToolbarProps {
  isMobile: boolean;
  brushMode: MaskToolMode;
  brushRadius: number;
  zoom: number;
  canUndo: boolean;
  canRedo: boolean;
  autoSubjectLoading?: boolean;
  previewMaskOnly?: boolean;
  capabilities: VisionCapabilities;
  onBrushModeChange: (mode: MaskToolMode) => void;
  onBrushRadiusChange: (r: number) => void;
  onAutoSelectSubject?: () => void;
  onInvert?: () => void;
  onTogglePreviewMask?: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onClear: () => void;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onFitToView: () => void;
}

export const PhotoEditorBrushToolbar: React.FC<BrushToolbarProps> = ({
  isMobile,
  brushMode,
  brushRadius,
  zoom,
  canUndo,
  canRedo,
  autoSubjectLoading = false,
  previewMaskOnly = false,
  capabilities,
  onBrushModeChange,
  onBrushRadiusChange,
  onAutoSelectSubject,
  onInvert,
  onTogglePreviewMask,
  onUndo,
  onRedo,
  onClear,
  onZoomOut,
  onZoomIn,
  onFitToView,
}) => {
  const brushSliderActive = brushMode === "brush" || brushMode === "eraser";
  return (
    <Box
      sx={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 0.75,
        px: 2,
        py: 0.75,
        borderBottom: "1px solid",
        borderColor: "divider",
        flexShrink: 0,
      }}
    >
      <Tooltip
        title={
          capabilities.segment.available
            ? `Smart Select (${capabilities.segment.model || "SAM 2.1"}) — tap pins or drag boxes`
            : capabilities.segment.reason || "Smart Select not available on connected servers"
        }
      >
        <span>
          <IconButton
            size="small"
            disabled={!capabilities.segment.available}
            color={brushMode === "smart_select" ? "primary" : "default"}
            onClick={() => onBrushModeChange("smart_select")}
            aria-label="Smart select object"
          >
            <TouchAppIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>
      <Tooltip title="Lasso (freehand add / subtract region)">
        <IconButton size="small" color={brushMode === "lasso" ? "primary" : "default"} onClick={() => onBrushModeChange("lasso")} aria-label="Lasso tool">
          <LassoSvgIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Tooltip title="Brush (paint selection)">
        <IconButton size="small" color={brushMode === "brush" ? "primary" : "default"} onClick={() => onBrushModeChange("brush")} aria-label="Brush tool">
          <BrushIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Tooltip title="Eraser (unpaint selection)">
        <IconButton size="small" color={brushMode === "eraser" ? "primary" : "default"} onClick={() => onBrushModeChange("eraser")} aria-label="Eraser tool">
          <EraserSvgIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Tooltip title="Pan (or hold Space)">
        <IconButton size="small" color={brushMode === "pan" ? "primary" : "default"} onClick={() => onBrushModeChange("pan")} aria-label="Pan tool">
          <PanToolIcon fontSize="small" />
        </IconButton>
      </Tooltip>

      {capabilities.cutout.available && onAutoSelectSubject && (
        <Tooltip title={`Auto-select foreground with ${capabilities.cutout.model || "BiRefNet"} (fine hair/fur matte)`}>
          <span>
            <Button
              size="small"
              variant="outlined"
              startIcon={<PersonSearchIcon sx={{ fontSize: 16 }} />}
              disabled={autoSubjectLoading}
              onClick={onAutoSelectSubject}
              sx={{ textTransform: "none", fontSize: "0.75rem", py: 0.25, px: 1, ml: 0.5, whiteSpace: "nowrap" }}
            >
              {autoSubjectLoading ? "Detecting..." : "Auto Subject"}
            </Button>
          </span>
        </Tooltip>
      )}

      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1,
          ml: 0.75,
          opacity: brushSliderActive ? 1 : 0.45,
          flexShrink: 0,
        }}
      >
        <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
          Brush
        </Typography>
        <Slider
          size="small"
          value={brushRadius}
          min={0.01}
          max={0.25}
          step={0.005}
          disabled={!brushSliderActive}
          onChange={(_, v) => onBrushRadiusChange(v as number)}
          sx={{ width: isMobile ? 76 : 104 }}
        />
      </Box>

      <Box sx={{ display: "flex", alignItems: "center", gap: 0.25, ml: isMobile ? 0 : "auto" }}>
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
        {onInvert && (
          <Tooltip title="Invert selection">
            <IconButton size="small" onClick={onInvert} aria-label="Invert selection">
              <InvertColorsIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
        {onTogglePreviewMask && (
          <Tooltip title={previewMaskOnly ? "Show photo overlay" : "Preview B&W mask"}>
            <IconButton
              size="small"
              color={previewMaskOnly ? "primary" : "default"}
              onClick={onTogglePreviewMask}
              aria-label="Toggle mask preview"
            >
              <VisibilityIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
        <Tooltip title="Clear selection">
          <IconButton size="small" onClick={onClear} aria-label="Clear selection">
            <DeleteOutlineIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <Tooltip title="Zoom out">
          <IconButton size="small" onClick={onZoomOut} aria-label="Zoom out">
            <ZoomOutIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <Typography variant="caption" sx={{ minWidth: 36, textAlign: "center" }}>
          {Math.round(zoom * 100)}%
        </Typography>
        <Tooltip title="Zoom in">
          <IconButton size="small" onClick={onZoomIn} aria-label="Zoom in">
            <ZoomInIcon fontSize="small" />
          </IconButton>
        </Tooltip>
        <Tooltip title="Fit to view">
          <IconButton size="small" onClick={onFitToView} aria-label="Fit to view">
            <FitScreenIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </Box>
    </Box>
  );
};
