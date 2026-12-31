import React, { useRef } from "react";
import {
  Alert,
  Box,
  Button,
  Collapse,
  Drawer,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import AutoFixHighIcon from "@mui/icons-material/AutoFixHigh";
import BrushIcon from "@mui/icons-material/Brush";
import CloseIcon from "@mui/icons-material/Close";
import InfoOutlined from "@mui/icons-material/InfoOutlined";
import type { ImageModelCapabilities } from "../../types/metrics";
import {
  getModelCapabilityValidationError,
  getRequiredCapability,
  pickEditCapableModel,
} from "../../utils/imageModelCapabilities";
import type { QualityTier } from "../../utils/imageModelPresets";
import type { FlexJobStatusResponse } from "../../types/flexTelemetry";
import LiveJobStatusBanner from "../ui/LiveJobStatusBanner";
import AdvancedParamsSection from "./AdvancedParamsSection";
import EditOutputSizeSection from "./EditOutputSizeSection";
import ModeSegmentedToggle from "./ModeSegmentedToggle";
import ModelCapabilityPills from "./ModelCapabilityPills";
import ReferenceImagesSection from "./ReferenceImagesSection";
import SizeSelectorControl from "./SizeSelectorControl";
import { STUDIO_TOOLS, type EditSizeMode, type RefImageItem, type StudioToolId } from "./studioTools";

export interface CreateStudioSheetProps {
  open: boolean;
  isMobile: boolean;
  onClose: () => void;
  imageModels: Array<{
    name: string;
    displayName?: string;
    loras?: string[];
    capabilities?: ImageModelCapabilities;
  }>;
  loras: string[];
  model: string;
  onModelChange: (model: string) => void;
  matchedQuality: QualityTier | "custom";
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
  reusedSeed: number | null;
  onSeedChange: (seed: number) => void;
  onRandomizeChange: (randomize: boolean) => void;
  onRollSeed: () => void;
  onLockReusedSeed: (seed: number) => void;
  batchCount: number;
  onBatchCountChange: (count: number) => void;
  refImages: RefImageItem[];
  editSizeMode: EditSizeMode;
  onEditSizeModeChange: (mode: EditSizeMode) => void;
  onRemoveRef: (index: number) => void;
  onClearRefs?: () => void;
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
  activeBatchProgress?: string | null;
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
  const hasMask = Boolean(paintedMaskDataUrl);
  const requiredCapability = getRequiredCapability({ hasRefs, hasMask });
  const selectedModelObj = props.imageModels.find((m) => m.name === props.model) ?? null;
  const capabilityError = getModelCapabilityValidationError(selectedModelObj, {
    hasRefs,
    hasMask,
  });
  const suggestedEditModel = capabilityError
    ? pickEditCapableModel(props.imageModels, { needsInpaint: hasMask })
    : null;
  const isEffectiveRandom = !props.advanced || props.randomize;
  const effectiveCount = isEffectiveRandom ? props.batchCount : 1;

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

        {/* Full-Width Model Selector */}
        <FormControl fullWidth size="small" error={Boolean(capabilityError)}>
          <InputLabel>Model</InputLabel>
          <Select
            value={props.model}
            onChange={(e) => props.onModelChange(e.target.value)}
            label="Model"
            renderValue={(selected) => {
              const found = props.imageModels.find((m) => m.name === selected);
              return found?.displayName || selected;
            }}
          >
            {props.imageModels.length === 0 ? (
              <MenuItem disabled>No image models configured</MenuItem>
            ) : (
              props.imageModels.map((m) => (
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
                    <ModelCapabilityPills
                      model={m}
                      requiredCapability={requiredCapability}
                    />
                  </Box>
                </MenuItem>
              ))
            )}
          </Select>
        </FormControl>

        {/* Dimensions: Text-to-Image, Custom Scene Composition, or Locked-to-Ref when Masked */}
        {!hasRefs ? (
          <SizeSelectorControl
            width={props.width}
            height={props.height}
            isMobile={isMobile}
            onChange={props.onDimensionsChange}
          />
        ) : (
          <EditOutputSizeSection
            refImages={refImages}
            hasMask={Boolean(paintedMaskDataUrl)}
            editSizeMode={props.editSizeMode}
            width={props.width}
            height={props.height}
            isMobile={isMobile}
            onEditSizeModeChange={props.onEditSizeModeChange}
            onDimensionsChange={props.onDimensionsChange}
          />
        )}

        {/* Batch Count (1-4 sequential queue whenever seed is random) */}
        {isEffectiveRandom && (
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
            <Box>
              <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600, display: "block" }}>
                Images to generate
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ fontSize: "0.7rem" }}>
                Queued sequentially with unique random seeds
              </Typography>
            </Box>
            <Box
              role="group"
              aria-label="Number of images"
              sx={{
                display: "inline-grid",
                gridTemplateColumns: "repeat(4, 34px)",
                p: "2px",
                borderRadius: "9999px",
                border: "1px solid",
                borderColor: "divider",
                bgcolor: "action.hover",
              }}
            >
              {[1, 2, 3, 4].map((n) => {
                const active = props.batchCount === n;
                return (
                  <Box
                    key={n}
                    component="button"
                    type="button"
                    aria-pressed={active}
                    onClick={() => props.onBatchCountChange(n)}
                    sx={{
                      height: 28,
                      borderRadius: "9999px",
                      border: "none",
                      bgcolor: active ? "primary.main" : "transparent",
                      color: active ? "primary.contrastText" : "text.secondary",
                      cursor: "pointer",
                      fontSize: "0.8rem",
                      fontWeight: 600,
                      fontFamily: "inherit",
                      transition: "all 140ms ease",
                    }}
                  >
                    {n}
                  </Box>
                );
              })}
            </Box>
          </Box>
        )}

        {/* Reference Images & Cutout Mask */}
        <ReferenceImagesSection
          refImages={refImages}
          paintedMaskDataUrl={paintedMaskDataUrl}
          onPickFromGallery={props.onPickFromGallery}
          onTriggerUpload={() => fileInputRef.current?.click()}
          onRemoveRef={props.onRemoveRef}
          onOpenMaskEditor={props.onOpenMaskEditor}
          onClearMask={props.onClearMask}
        />

        {/* Advanced Controls (Quality+Steps, Guidance slider, Seed, LoRA, Mask Dilate/Feather) */}
        <Collapse in={props.advanced} unmountOnExit={false}>
          <AdvancedParamsSection
            negativePrompt={props.negativePrompt}
            onNegativePromptChange={props.onNegativePromptChange}
            matchedQuality={props.matchedQuality}
            onQualityChange={props.onQualityChange}
            steps={props.steps}
            onStepsChange={props.onStepsChange}
            guidance={props.guidance}
            onGuidanceChange={props.onGuidanceChange}
            seed={props.seed}
            randomize={props.randomize}
            reusedSeed={props.reusedSeed}
            onSeedChange={props.onSeedChange}
            onRandomizeChange={props.onRandomizeChange}
            onRollSeed={props.onRollSeed}
            onLockReusedSeed={props.onLockReusedSeed}
            loras={props.loras}
            lora={props.lora}
            loraScale={props.loraScale}
            onLoraChange={props.onLoraChange}
            onLoraScaleChange={props.onLoraScaleChange}
            hasMask={Boolean(paintedMaskDataUrl)}
            maskDilate={props.maskDilate}
            maskFeather={props.maskFeather}
            onMaskDilateChange={props.onMaskDilateChange}
            onMaskFeatherChange={props.onMaskFeatherChange}
          />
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

        {capabilityError && !props.generating && (
          <Alert severity="warning" sx={{ py: 0.75, px: 1.25 }}>
            <Typography variant="caption" sx={{ display: "block", lineHeight: 1.4 }}>
              {capabilityError}
            </Typography>
            {(suggestedEditModel || props.onClearRefs) && (
              <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75, mt: 0.75 }}>
                {suggestedEditModel && (
                  <Button
                    size="small"
                    variant="outlined"
                    color="warning"
                    onClick={() => props.onModelChange(suggestedEditModel.name)}
                    sx={{ textTransform: "none", py: 0.15, fontSize: "0.75rem" }}
                  >
                    Switch to {suggestedEditModel.displayName || suggestedEditModel.name}
                  </Button>
                )}
                {props.onClearRefs && (
                  <Button
                    size="small"
                    color="inherit"
                    onClick={props.onClearRefs}
                    sx={{ textTransform: "none", py: 0.15, fontSize: "0.75rem" }}
                  >
                    Remove refs
                  </Button>
                )}
              </Box>
            )}
          </Alert>
        )}

        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Button
            variant="contained"
            color="primary"
            fullWidth
            size="large"
            startIcon={toolIcon}
            disabled={
              !props.imageModels.length ||
              !props.prompt.trim() ||
              props.generating ||
              Boolean(capabilityError)
            }
            onClick={props.onGenerate}
            sx={{ fontWeight: 600 }}
          >
            {props.generating
              ? props.activeBatchProgress || "Generating..."
              : effectiveCount > 1
                ? `${tool.submitLabel} (${effectiveCount})`
                : tool.submitLabel}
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
