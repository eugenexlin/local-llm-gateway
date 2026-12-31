import React from "react";
import {
  Box,
  Button,
  Checkbox,
  Collapse,
  FormControl,
  FormControlLabel,
  MenuItem,
  Select,
  Slider,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import AutoFixNormalIcon from "@mui/icons-material/AutoFixNormal";
import CheckIcon from "@mui/icons-material/Check";
import ContentCutIcon from "@mui/icons-material/ContentCut";
import ReplayIcon from "@mui/icons-material/Replay";
import type { GalleryAsset } from "../../hooks/useImageApi";
import type { FlexJobStatusResponse } from "../../types/flexTelemetry";
import type { ImageModelCapabilities } from "../../types/metrics";
import LiveJobStatusBanner from "../ui/LiveJobStatusBanner";
import ModelCapabilityPills from "./ModelCapabilityPills";
import type { PhotoEditorTool } from "./PhotoEditorToolbar";

export interface FooterControlsProps {
  isMobile: boolean;
  activeTool: PhotoEditorTool;
  resultAsset: GalleryAsset | null;
  imageModels: Array<{
    name: string;
    displayName?: string;
    capabilities?: ImageModelCapabilities;
  }>;
  model: string;
  prompt: string;
  includeShadows: boolean;
  cropToSubject?: boolean;
  refineForeground?: boolean;
  edgeOffsetPx?: number;
  edgeFeatherPx?: number;
  hasMask?: boolean;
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
  onCropToSubjectChange?: (v: boolean) => void;
  onRefineForegroundChange?: (v: boolean) => void;
  onEdgeOffsetChange?: (v: number) => void;
  onEdgeFeatherChange?: (v: number) => void;
  onToggleOptionalHint: () => void;
  onSubmit: () => void;
  onRunCutout?: () => void;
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
  cropToSubject = false,
  refineForeground = true,
  edgeOffsetPx = 0,
  edgeFeatherPx = 0,
  hasMask = false,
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
  onCropToSubjectChange,
  onRefineForegroundChange,
  onEdgeOffsetChange,
  onEdgeFeatherChange,
  onToggleOptionalHint,
  onSubmit,
  onRunCutout,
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

    {running && activeTool !== "cutout" && (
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
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, flexWrap: "wrap" }}>
        <FormControlLabel
          sx={{ m: 0 }}
          control={
            <Checkbox
              size="small"
              checked={cropToSubject}
              onChange={(e) => onCropToSubjectChange?.(e.target.checked)}
              disabled={running}
            />
          }
          label={<Typography variant="caption">Trim transparent edges</Typography>}
        />
        <FormControlLabel
          sx={{ m: 0 }}
          control={
            <Checkbox
              size="small"
              checked={refineForeground}
              onChange={(e) => onRefineForegroundChange?.(e.target.checked)}
              disabled={running}
            />
          }
          label={<Typography variant="caption">Refine hair &amp; fur edges</Typography>}
        />
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
          <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
            Edge {edgeOffsetPx > 0 ? `+${edgeOffsetPx}` : edgeOffsetPx}px
          </Typography>
          <Slider
            size="small"
            value={edgeOffsetPx}
            min={-10}
            max={10}
            step={1}
            disabled={running}
            onChange={(_, v) => onEdgeOffsetChange?.(v as number)}
            sx={{ width: isMobile ? 68 : 82 }}
          />
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
          <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: "nowrap" }}>
            Feather {edgeFeatherPx}px
          </Typography>
          <Slider
            size="small"
            value={edgeFeatherPx}
            min={0}
            max={10}
            step={1}
            disabled={running}
            onChange={(_, v) => onEdgeFeatherChange?.(v as number)}
            sx={{ width: isMobile ? 64 : 76 }}
          />
        </Box>
        <Box sx={{ ml: "auto", display: "flex", alignItems: "center", gap: 1 }}>
          <Button size="small" onClick={onClose} disabled={running}>
            Close
          </Button>
          <Tooltip title={submitDisabledReason || ""}>
            <span>
              <Button
                variant="contained"
                color="primary"
                disabled={!canSubmit}
                startIcon={<ContentCutIcon />}
                onClick={onRunCutout}
                sx={{ fontWeight: 600 }}
              >
                {running ? "Extracting..." : hasMask ? "Extract Cutout" : "Auto Extract Subject"}
              </Button>
            </span>
          </Tooltip>
        </Box>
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
              renderValue={(selected) => {
                const found = imageModels.find((m) => m.name === selected);
                return found?.displayName || selected;
              }}
            >
              {imageModels.map((m) => (
                <MenuItem key={m.name} value={m.name}>
                  <Box
                    sx={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 1,
                      width: "100%",
                    }}
                  >
                    <Typography variant="body2" noWrap>
                      {m.displayName || m.name}
                    </Typography>
                    <ModelCapabilityPills model={m} requiredCapability="INP" />
                  </Box>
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

export default PhotoEditorFooterControls;
