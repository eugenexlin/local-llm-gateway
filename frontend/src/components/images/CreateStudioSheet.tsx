import React, { useRef } from "react";
import {
  Box,
  Button,
  Collapse,
  Drawer,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  Slider,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import AutoFixHighIcon from "@mui/icons-material/AutoFixHigh";
import BrushIcon from "@mui/icons-material/Brush";
import CasinoIcon from "@mui/icons-material/Casino";
import CloseIcon from "@mui/icons-material/Close";
import HelpOutlineIcon from "@mui/icons-material/HelpOutline";
import InfoOutlined from "@mui/icons-material/InfoOutlined";
import type { QualityTier } from "../../utils/imageModelPresets";
import type { FlexJobStatusResponse } from "../../types/flexTelemetry";
import LiveJobStatusBanner from "../ui/LiveJobStatusBanner";
import ModeSegmentedToggle, { SegmentedPillToggle } from "./ModeSegmentedToggle";
import ReferenceImagesSection from "./ReferenceImagesSection";
import SizeSelectorControl from "./SizeSelectorControl";
import {
  STUDIO_TOOLS,
  type RefImageItem,
  type StudioToolId,
} from "./studioTools";

export interface CreateStudioSheetProps {
  open: boolean;
  isMobile: boolean;
  onClose: () => void;
  imageModels: Array<{ name: string; loras?: string[] }>;
  loras: string[];
  model: string;
  onModelChange: (model: string) => void;
  quality: QualityTier;
  onQualityChange: (tier: QualityTier) => void;
  lora: string;
  onLoraChange: (lora: string) => void;
  loraScale: number;
  onLoraScaleChange: (scale: number) => void;
  advanced: boolean;
  onAdvancedChange: (advanced: boolean) => void;
  prompt: string;
  onPromptChange: (prompt: string) => void;
  negativePrompt: string;
  onNegativePromptChange: (neg: string) => void;
  width: number;
  height: number;
  onDimensionsChange: (width: number, height: number) => void;
  steps: number;
  onStepsChange: (steps: number) => void;
  guidance: number;
  onGuidanceChange: (guidance: number) => void;
  seed: number;
  randomize: boolean;
  onSeedChange: (seed: number) => void;
  onRandomizeChange: (randomize: boolean) => void;
  onRollSeed: () => void;
  refImages: RefImageItem[];
  onRemoveRef: (index: number) => void;
  onUploadRefs: (files: FileList) => void;
  onPickFromGallery: () => void;
  paintedMaskDataUrl: string | null;
  maskDilate: number;
  maskFeather: number;
  onMaskDilateChange: (v: number) => void;
  onMaskFeatherChange: (v: number) => void;
  onOpenMaskEditor: () => void;
  onClearMask: () => void;
  generating: boolean;
  cancelling: boolean;
  isFlexBackend: boolean;
  flexStatus: FlexJobStatusResponse | null;
  needsHotSwap: boolean;
  denoiseEtaSec: number | null;
  denoiseSecPerStep: number | null;
  apiError: string | null;
  onGenerate: () => void;
  onCancel: () => void;
}

const CreateStudioSheet: React.FC<CreateStudioSheetProps> = (props) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const { open, isMobile, onClose, refImages, paintedMaskDataUrl } = props;

  const activeToolId: StudioToolId =
    refImages.length === 0 ? "generate" : paintedMaskDataUrl ? "inpaint" : "edit";
  const tool = STUDIO_TOOLS[activeToolId];
  const hasRefs = refImages.length > 0;

  const toolIcon =
    activeToolId === "inpaint" ? (
      <BrushIcon color="primary" fontSize="small" />
    ) : activeToolId === "edit" ? (
      <AutoFixHighIcon color="primary" fontSize="small" />
    ) : (
      <AutoAwesomeIcon color="primary" fontSize="small" />
    );

  return (
    <Drawer
      anchor={isMobile ? "bottom" : "right"}
      open={open}
      onClose={onClose}
      sx={{ zIndex: 1250 }}
      slotProps={{
        paper: {
          sx: {
            width: isMobile ? "100vw" : 420,
            maxWidth: "100vw",
            height: isMobile ? "100dvh" : "100%",
            display: "flex",
            flexDirection: "column",
            bgcolor: "background.paper",
          },
        },
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/webp,image/gif"
        style={{ display: "none" }}
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            props.onUploadRefs(e.target.files);
            e.target.value = "";
          }
        }}
      />

      {/* Sticky Header */}
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          px: 2,
          pt: isMobile ? "calc(12px + env(safe-area-inset-top))" : 1.5,
          pb: 1.5,
          borderBottom: "1px solid",
          borderColor: "divider",
          flexShrink: 0,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, minWidth: 0 }}>
          {toolIcon}
          <Typography variant="subtitle1" noWrap sx={{ fontWeight: 600 }}>
            {tool.title}
          </Typography>
        </Box>

        <IconButton size="small" onClick={onClose} aria-label="Close drawer">
          <CloseIcon fontSize="small" />
        </IconButton>
      </Box>

      {/* Scrollable Form Body */}
      <Box
        sx={{
          flex: 1,
          overflowY: "auto",
          px: 2,
          py: 2,
          display: "flex",
          flexDirection: "column",
          gap: 2,
        }}
      >
        {/* Full-width Basic / Advanced Mode Selector */}
        <ModeSegmentedToggle
          advanced={props.advanced}
          onChange={props.onAdvancedChange}
          fullWidth
        />

        <TextField
          multiline
          minRows={3}
          maxRows={6}
          fullWidth
          label={hasRefs ? "Describe the edit" : "Prompt"}
          placeholder={
            hasRefs
              ? "Describe what to change, add, or replace..."
              : "Describe the image you want to create..."
          }
          value={props.prompt}
          onChange={(e) => props.onPromptChange(e.target.value)}
        />

        <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.5 }}>
          <FormControl fullWidth size="small">
            <InputLabel>Model</InputLabel>
            <Select
              value={props.model}
              onChange={(e) => props.onModelChange(e.target.value)}
              label="Model"
            >
              {props.imageModels.length === 0 ? (
                <MenuItem disabled>No image models configured</MenuItem>
              ) : (
                props.imageModels.map((m) => (
                  <MenuItem key={m.name} value={m.name}>
                    {m.name}
                  </MenuItem>
                ))
              )}
            </Select>
          </FormControl>

          <FormControl fullWidth size="small">
            <InputLabel>Quality</InputLabel>
            <Select
              value={props.quality}
              onChange={(e) => props.onQualityChange(e.target.value as QualityTier)}
              label="Quality"
            >
              <MenuItem value="rough">Rough</MenuItem>
              <MenuItem value="standard">Standard</MenuItem>
              <MenuItem value="max">Max</MenuItem>
            </Select>
          </FormControl>
        </Box>

        {!hasRefs && (
          <SizeSelectorControl
            width={props.width}
            height={props.height}
            isMobile={isMobile}
            onChange={props.onDimensionsChange}
          />
        )}

        <ReferenceImagesSection
          refImages={refImages}
          paintedMaskDataUrl={paintedMaskDataUrl}
          onPickFromGallery={props.onPickFromGallery}
          onTriggerUpload={() => fileInputRef.current?.click()}
          onRemoveRef={props.onRemoveRef}
          onOpenMaskEditor={props.onOpenMaskEditor}
          onClearMask={props.onClearMask}
        />

        <Collapse in={props.advanced} unmountOnExit={false}>
          <Box sx={{ display: "flex", flexDirection: "column", gap: 2, pt: 0.5 }}>
            <TextField
              multiline
              minRows={2}
              maxRows={4}
              fullWidth
              size="small"
              label="Negative prompt (optional)"
              value={props.negativePrompt}
              onChange={(e) => props.onNegativePromptChange(e.target.value)}
            />

            <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.5 }}>
              <TextField
                type="number"
                size="small"
                label="Steps"
                value={props.steps}
                onChange={(e) => {
                  const v = Number(e.target.value) || 1;
                  props.onStepsChange(Math.max(1, Math.min(200, v)));
                }}
              />
              <TextField
                type="number"
                size="small"
                label="Guidance"
                slotProps={{
                  htmlInput: { step: 0.1 },
                  input: {
                    endAdornment: (
                      <Tooltip title="Controls how strictly the model follows your prompt vs. taking creative freedom (lower = softer/freer, higher = stricter).">
                        <HelpOutlineIcon
                          sx={{ fontSize: 16, color: "text.secondary", cursor: "help" }}
                        />
                      </Tooltip>
                    ),
                  },
                }}
                value={props.guidance}
                onChange={(e) => props.onGuidanceChange(Number(e.target.value) || 0)}
              />
            </Box>

            {/* Seed (Advanced only — Basic mode is always random) */}
            <Box sx={{ display: "flex", flexDirection: "column", gap: 1.25 }}>
              <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
                <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 500 }}>
                  Seed
                </Typography>
                <SegmentedPillToggle
                  leftLabel="Random"
                  rightLabel="Fixed"
                  value={props.randomize ? "left" : "right"}
                  onChange={(side) => props.onRandomizeChange(side === "left")}
                  ariaLabel="Seed mode"
                />
              </Box>
              {!props.randomize && (
                <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                  <TextField
                    type="number"
                    size="small"
                    label="Fixed seed"
                    fullWidth
                    value={props.seed}
                    onChange={(e) => props.onSeedChange(Number(e.target.value) || 0)}
                  />
                  <Tooltip title="Roll random seed">
                    <IconButton onClick={props.onRollSeed} aria-label="Roll new seed">
                      <CasinoIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </Box>
              )}
            </Box>

            <FormControl fullWidth size="small">
              <InputLabel>LoRA</InputLabel>
              <Select
                value={props.lora}
                onChange={(e) => props.onLoraChange(e.target.value)}
                label="LoRA"
                disabled={props.loras.length === 0}
              >
                <MenuItem value="">(none)</MenuItem>
                {props.loras.map((l) => (
                  <MenuItem key={l} value={l}>
                    {l}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>

            {props.lora && (
              <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
                <Typography variant="caption" sx={{ flexShrink: 0 }}>
                  LoRA scale
                </Typography>
                <Slider
                  size="small"
                  value={props.loraScale}
                  min={0}
                  max={2}
                  step={0.05}
                  onChange={(_, v) => props.onLoraScaleChange(v as number)}
                />
                <Typography variant="caption" sx={{ fontFamily: "monospace", width: 34 }}>
                  {props.loraScale.toFixed(2)}
                </Typography>
              </Box>
            )}

            {paintedMaskDataUrl && (
              <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.5 }}>
                <Box>
                  <Typography variant="caption" color="text.secondary">
                    Mask dilate: {props.maskDilate}px
                  </Typography>
                  <Slider
                    size="small"
                    value={props.maskDilate}
                    min={0}
                    max={32}
                    step={1}
                    onChange={(_, v) => props.onMaskDilateChange(v as number)}
                  />
                </Box>
                <Box>
                  <Typography variant="caption" color="text.secondary">
                    Mask feather: {props.maskFeather}px
                  </Typography>
                  <Slider
                    size="small"
                    value={props.maskFeather}
                    min={0}
                    max={64}
                    step={1}
                    onChange={(_, v) => props.onMaskFeatherChange(v as number)}
                  />
                </Box>
              </Box>
            )}
          </Box>
        </Collapse>

        {props.apiError && (
          <Typography variant="caption" color="error.main">
            {props.apiError}
          </Typography>
        )}
      </Box>

      {/* Sticky Footer Action Bar (inherits Drawer Paper surface seamlessly) */}
      <Box
        sx={{
          px: 2,
          pt: 1.5,
          pb: isMobile ? "calc(14px + env(safe-area-inset-bottom))" : 2,
          borderTop: "1px solid",
          borderColor: "divider",
          display: "flex",
          flexDirection: "column",
          gap: 1.25,
          flexShrink: 0,
        }}
      >
        {props.generating && (
          <LiveJobStatusBanner
            status={props.flexStatus}
            targetModel={props.model}
            active={props.generating}
            kind="image"
            needsHotSwap={props.needsHotSwap}
            denoiseEtaSec={props.denoiseEtaSec}
            denoiseSecPerStep={props.denoiseSecPerStep}
            onCancel={props.onCancel}
            cancelling={props.cancelling}
          />
        )}

        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Button
            variant="contained"
            color="primary"
            fullWidth
            size="large"
            startIcon={toolIcon}
            disabled={!props.imageModels.length || !props.prompt.trim() || props.generating}
            onClick={props.onGenerate}
            sx={{ fontWeight: 600 }}
          >
            {props.generating ? "Generating..." : tool.submitLabel}
          </Button>

          {props.generating && (
            <Button
              color="error"
              variant="outlined"
              size="large"
              disabled={props.cancelling}
              onClick={props.onCancel}
              sx={{ flexShrink: 0 }}
            >
              {props.cancelling ? "..." : "Cancel"}
            </Button>
          )}

          {!props.isFlexBackend && !props.generating && (
            <Tooltip title="Live progress unavailable; no Flex instance detected.">
              <Box sx={{ display: "inline-flex", opacity: 0.55 }}>
                <InfoOutlined fontSize="small" />
              </Box>
            </Tooltip>
          )}
        </Box>
      </Box>
    </Drawer>
  );
};

export default CreateStudioSheet;
