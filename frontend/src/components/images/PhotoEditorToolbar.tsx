import React from "react";
import {
  Box,
  Button,
  Checkbox,
  Collapse,
  FormControl,
  FormControlLabel,
  IconButton,
  MenuItem,
  Select,
  Slider,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from "@mui/material";
import ArrowBackIcon from "@mui/icons-material/ArrowBack";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import AutoFixNormalIcon from "@mui/icons-material/AutoFixNormal";
import BrushIcon from "@mui/icons-material/Brush";
import CheckIcon from "@mui/icons-material/Check";
import CleaningServicesIcon from "@mui/icons-material/CleaningServices";
import ContentCutIcon from "@mui/icons-material/ContentCut";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import FitScreenIcon from "@mui/icons-material/FitScreen";
import PanToolIcon from "@mui/icons-material/PanTool";
import PhotoLibraryOutlinedIcon from "@mui/icons-material/PhotoLibraryOutlined";
import RedoIcon from "@mui/icons-material/Redo";
import ReplayIcon from "@mui/icons-material/Replay";
import TouchAppIcon from "@mui/icons-material/TouchApp";
import UndoIcon from "@mui/icons-material/Undo";
import ZoomInIcon from "@mui/icons-material/ZoomIn";
import ZoomOutIcon from "@mui/icons-material/ZoomOut";
import type { GalleryAsset, VisionCapabilities } from "../../hooks/useImageApi";
import type { MaskToolMode } from "../../hooks/useMaskCanvas";
import type { FlexJobStatusResponse } from "../../types/flexTelemetry";
import LiveJobStatusBanner from "../ui/LiveJobStatusBanner";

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
          capabilities.cutout.available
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
  capabilities: VisionCapabilities;
  onBrushModeChange: (mode: MaskToolMode) => void;
  onBrushRadiusChange: (r: number) => void;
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
  capabilities,
  onBrushModeChange,
  onBrushRadiusChange,
  onUndo,
  onRedo,
  onClear,
  onZoomOut,
  onZoomIn,
  onFitToView,
}) => (
  <Box
    sx={{
      display: "flex",
      flexWrap: "wrap",
      alignItems: "center",
      gap: 1,
      px: 2,
      py: 0.75,
      borderBottom: "1px solid",
      borderColor: "divider",
      flexShrink: 0,
    }}
  >
    <Tooltip title="Brush (paint target)">
      <IconButton size="small" color={brushMode === "brush" ? "primary" : "default"} onClick={() => onBrushModeChange("brush")}>
        <BrushIcon fontSize="small" />
      </IconButton>
    </Tooltip>
    <Tooltip title="Eraser (unpaint)">
      <IconButton size="small" color={brushMode === "eraser" ? "primary" : "default"} onClick={() => onBrushModeChange("eraser")}>
        <CleaningServicesIcon fontSize="small" />
      </IconButton>
    </Tooltip>
    <Tooltip title="Pan (or hold Space)">
      <IconButton size="small" color={brushMode === "pan" ? "primary" : "default"} onClick={() => onBrushModeChange("pan")}>
        <PanToolIcon fontSize="small" />
      </IconButton>
    </Tooltip>
    <Tooltip
      title={
        capabilities.segment.available
          ? `Smart Select (${capabilities.segment.model || "SAM 2.1"})`
          : capabilities.segment.reason || "Smart Select not available on connected servers"
      }
    >
      <span>
        <IconButton size="small" disabled={!capabilities.segment.available} aria-label="Smart select object">
          <TouchAppIcon fontSize="small" />
        </IconButton>
      </span>
    </Tooltip>

    <Box sx={{ display: "flex", alignItems: "center", gap: 1, ml: 1 }}>
      <Typography variant="caption" color="text.secondary">
        Brush
      </Typography>
      <Slider
        size="small"
        value={brushRadius}
        min={0.01}
        max={0.25}
        step={0.005}
        onChange={(_, v) => onBrushRadiusChange(v as number)}
        sx={{ width: isMobile ? 84 : 110 }}
      />
    </Box>

    <Box sx={{ display: "flex", alignItems: "center", gap: 0.25, ml: isMobile ? 0 : "auto" }}>
      <IconButton size="small" disabled={!canUndo} onClick={onUndo} aria-label="Undo">
        <UndoIcon fontSize="small" />
      </IconButton>
      <IconButton size="small" disabled={!canRedo} onClick={onRedo} aria-label="Redo">
        <RedoIcon fontSize="small" />
      </IconButton>
      <Tooltip title="Clear mask">
        <IconButton size="small" onClick={onClear} aria-label="Clear mask">
          <DeleteOutlineIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <IconButton size="small" onClick={onZoomOut} aria-label="Zoom out">
        <ZoomOutIcon fontSize="small" />
      </IconButton>
      <Typography variant="caption" sx={{ minWidth: 36, textAlign: "center" }}>
        {Math.round(zoom * 100)}%
      </Typography>
      <IconButton size="small" onClick={onZoomIn} aria-label="Zoom in">
        <ZoomInIcon fontSize="small" />
      </IconButton>
      <IconButton size="small" onClick={onFitToView} aria-label="Fit to view">
        <FitScreenIcon fontSize="small" />
      </IconButton>
    </Box>
  </Box>
);

interface FooterControlsProps {
  isMobile: boolean;
  activeTool: PhotoEditorTool;
  resultAsset: GalleryAsset | null;
  imageModels: Array<{ name: string; displayName?: string }>;
  model: string;
  prompt: string;
  includeShadows: boolean;
  showOptionalHint: boolean;
  canSubmit: boolean;
  submitDisabledReason: string | null;
  cropStitchWarning: string | null;
  running: boolean;
  cancelling: boolean;
  flexStatus: FlexJobStatusResponse | null;
  needsHotSwap: boolean;
  denoiseEtaSec: number | null;
  denoiseSecPerStep: number | null;
  error: string | null;
  onModelChange: (model: string) => void;
  onPromptChange: (prompt: string) => void;
  onIncludeShadowsChange: (v: boolean) => void;
  onToggleOptionalHint: () => void;
  onSubmit: () => void;
  onCancelRun: () => void;
  onRetryEdit: () => void;
  onAcceptAndContinue: (nextAsset: GalleryAsset) => void;
  onDone: (finalAsset?: GalleryAsset) => void;
  onClose: () => void;
}

export const PhotoEditorFooterControls: React.FC<FooterControlsProps> = ({
  isMobile,
  activeTool,
  resultAsset,
  imageModels,
  model,
  prompt,
  includeShadows,
  showOptionalHint,
  canSubmit,
  submitDisabledReason,
  cropStitchWarning,
  running,
  cancelling,
  flexStatus,
  needsHotSwap,
  denoiseEtaSec,
  denoiseSecPerStep,
  error,
  onModelChange,
  onPromptChange,
  onIncludeShadowsChange,
  onToggleOptionalHint,
  onSubmit,
  onCancelRun,
  onRetryEdit,
  onAcceptAndContinue,
  onDone,
  onClose,
}) => (
  <Box
    sx={{
      px: 2,
      py: 1.25,
      borderTop: "1px solid",
      borderColor: "divider",
      display: "flex",
      flexDirection: "column",
      gap: 1,
      flexShrink: 0,
    }}
  >
    {cropStitchWarning && !resultAsset && activeTool !== "cutout" && (
      <Typography variant="caption" color="warning.main">
        {cropStitchWarning}
      </Typography>
    )}

    {error && (
      <Typography variant="caption" color="error.main">
        {error}
      </Typography>
    )}

    {running && (
      <LiveJobStatusBanner
        status={flexStatus}
        targetModel={model}
        active={running}
        kind="image"
        needsHotSwap={needsHotSwap}
        denoiseEtaSec={denoiseEtaSec}
        denoiseSecPerStep={denoiseSecPerStep}
        onCancel={onCancelRun}
        cancelling={cancelling}
      />
    )}

    {resultAsset ? (
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1, flexWrap: "wrap" }}>
        <Typography variant="caption" color="text.secondary">
          Drag slider to compare original vs full-resolution edit. Saved automatically to gallery.
        </Typography>
        <Box sx={{ display: "flex", gap: 1 }}>
          <Button variant="outlined" startIcon={<ReplayIcon />} onClick={onRetryEdit}>
            Try Again
          </Button>
          <Button variant="outlined" startIcon={<AutoFixNormalIcon />} onClick={() => onAcceptAndContinue(resultAsset)}>
            Edit Further
          </Button>
          <Button variant="contained" startIcon={<CheckIcon />} onClick={() => onDone(resultAsset)}>
            Done
          </Button>
        </Box>
      </Box>
    ) : activeTool === "cutout" ? (
      <Box sx={{ display: "flex", justifyContent: "flex-end" }}>
        <Button onClick={onClose}>Close</Button>
      </Box>
    ) : (
      <>
        {activeTool === "replace" && (
          <TextField
            size="small"
            fullWidth
            placeholder="Describe what should replace the painted area..."
            value={prompt}
            onChange={(e) => onPromptChange(e.target.value)}
            disabled={running}
          />
        )}

        {activeTool === "erase" && (
          <Collapse in={showOptionalHint}>
            <TextField
              size="small"
              fullWidth
              placeholder="Optional hint (e.g. 'continue the wooden wall paneling and floor')"
              value={prompt}
              onChange={(e) => onPromptChange(e.target.value)}
              disabled={running}
            />
          </Collapse>
        )}

        <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, flexWrap: "wrap" }}>
          <FormControlLabel
            sx={{ m: 0 }}
            control={
              <Checkbox
                size="small"
                checked={includeShadows}
                onChange={(e) => onIncludeShadowsChange(e.target.checked)}
                disabled={running}
              />
            }
            label={
              <Typography variant="caption">
                {activeTool === "erase" ? "Auto-remove shadows" : "Auto-blend edges & shadows"}
              </Typography>
            }
          />
          {activeTool === "erase" && (
            <Button
              size="small"
              variant="text"
              onClick={onToggleOptionalHint}
              sx={{ textTransform: "none", fontSize: "0.75rem" }}
            >
              {showOptionalHint ? "Hide hint" : "Add hint (optional)"}
            </Button>
          )}

          <FormControl size="small" sx={{ minWidth: 160, ml: isMobile ? 0 : "auto" }}>
            <Select
              value={model}
              onChange={(e) => onModelChange(e.target.value)}
              disabled={running || imageModels.length === 0}
              sx={{ fontSize: "0.8rem" }}
            >
              {imageModels.map((m) => (
                <MenuItem key={m.name} value={m.name}>
                  {m.displayName || m.name}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <Tooltip title={submitDisabledReason || ""}>
            <span>
              <Button
                variant="contained"
                color="primary"
                disabled={!canSubmit}
                startIcon={activeTool === "erase" ? <AutoFixNormalIcon /> : <AutoAwesomeIcon />}
                onClick={onSubmit}
                sx={{ fontWeight: 600 }}
              >
                {running ? "Processing..." : activeTool === "erase" ? "Erase Object" : "Replace Area"}
              </Button>
            </span>
          </Tooltip>
        </Box>
      </>
    )}
  </Box>
);
