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
import ImageIcon from "@mui/icons-material/Image";
import InfoOutlined from "@mui/icons-material/InfoOutlined";
import MovieIcon from "@mui/icons-material/Movie";
import type { ImageModelCapabilities, ModelConfig } from "../../types/metrics";
import {
  getModelCapabilityValidationError,
  getRequiredCapability,
  pickEditCapableModel,
} from "../../utils/imageModelCapabilities";
import type { QualityTier } from "../../utils/imageModelPresets";
import type { FlexJobStatusResponse } from "../../types/flexTelemetry";
import type { RuntimeEstimate } from "../../utils/runtimeEstimator";
import LiveJobStatusBanner from "../ui/LiveJobStatusBanner";
import AdvancedParamsSection from "./AdvancedParamsSection";
import EditOutputSizeSection from "./EditOutputSizeSection";
import ModeSegmentedToggle from "./ModeSegmentedToggle";
import ModelCapabilityPills from "./ModelCapabilityPills";
import ReferenceImagesSection from "./ReferenceImagesSection";
import SizeSelectorControl from "./SizeSelectorControl";
import { STUDIO_TOOLS, type EditSizeMode, type RefImageItem, type StudioToolId } from "./studioTools";
import VideoTabContent, { type VideoDraftState } from "./VideoTabContent";

export type GenerateSheetTab = "image" | "video";

export interface CreateStudioSheetProps {
  open: boolean;
  isMobile: boolean;
  onClose: () => void;
  activeTab: GenerateSheetTab;
  onTabChange: (tab: GenerateSheetTab) => void;
  videoModels: ModelConfig[];
  videoForm: VideoDraftState;
  onVideoFormChange: (patch: Partial<VideoDraftState>) => void;
  videoGenerating: boolean;
  videoError: string | null;
  onPickVideoKeyframeFromGallery: (target: "start" | "mid" | "end") => void;
  onGenerateVideo: () => void;
  onCancelVideo: () => void;
  imageEstimate?: RuntimeEstimate | null;
  videoEstimate?: RuntimeEstimate | null;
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

  const isVideoTab = props.activeTab === "video";
  const hasVideoModels = props.videoModels.length > 0;
  const anyGenerating = props.generating || props.videoGenerating;
  const activeJobKind: "image" | "video" = props.videoGenerating ? "video" : "image";
  const activeTargetModel = props.videoGenerating ? props.videoForm.model : props.model;
  const activeCancel = props.videoGenerating ? props.onCancelVideo : props.onCancel;

  const canSubmitVideo =
    !anyGenerating &&
    Boolean(props.videoForm.model) &&
    (props.videoForm.mode === "t2v"
      ? props.videoForm.prompt.trim().length > 0
      : props.videoForm.mode === "i2v"
        ? Boolean(props.videoForm.startKeyframe)
        : Boolean(props.videoForm.startKeyframe && props.videoForm.endKeyframe));

  const toolIcon = isVideoTab ? (
    <MovieIcon color="info" fontSize="small" />
  ) : activeToolId === "inpaint" ? (
    <BrushIcon color="primary" fontSize="small" />
  ) : activeToolId === "edit" ? (
    <AutoFixHighIcon color="primary" fontSize="small" />
  ) : (
    <AutoAwesomeIcon color="primary" fontSize="small" />
  );

  const headerTitle = isVideoTab
    ? props.videoForm.mode === "i2v"
      ? "Image to Video"
      : props.videoForm.mode === "transition"
        ? "Start -> End Video"
        : "Generate Video"
    : tool.title;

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
            {headerTitle}
          </Typography>
        </Box>

        <IconButton size="small" onClick={onClose} aria-label="Close drawer">
          <CloseIcon fontSize="small" />
        </IconButton>
      </Box>

      {/* Top Image | Video Tab Switcher (shown whenever video models are available) */}
      {hasVideoModels && (
        <Box
          sx={{
            px: 2,
            pt: 1.25,
            pb: 0.75,
            borderBottom: "1px solid",
            borderColor: "divider",
            flexShrink: 0,
          }}
        >
          <Box
            role="tablist"
            aria-label="Media generation type"
            sx={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              p: "3px",
              borderRadius: "10px",
              border: "1px solid",
              borderColor: "divider",
              bgcolor: "action.hover",
            }}
          >
            {(
              [
                { id: "image", label: "Image", icon: <ImageIcon sx={{ fontSize: 16 }} /> },
                { id: "video", label: "Video", icon: <MovieIcon sx={{ fontSize: 16 }} /> },
              ] as const
            ).map((t) => {
              const active = props.activeTab === t.id;
              return (
                <Box
                  key={t.id}
                  component="button"
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => props.onTabChange(t.id)}
                  sx={{
                    height: 32,
                    borderRadius: "8px",
                    border: "none",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 0.75,
                    bgcolor: active ? "background.paper" : "transparent",
                    color: active ? "text.primary" : "text.secondary",
                    boxShadow: active ? "0 1px 3px rgba(0,0,0,0.18)" : "none",
                    cursor: "pointer",
                    fontSize: "0.82rem",
                    fontWeight: 600,
                    fontFamily: "inherit",
                    transition: "all 140ms ease",
                  }}
                >
                  {t.icon}
                  {t.label}
                </Box>
              );
            })}
          </Box>
        </Box>
      )}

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
        {isVideoTab ? (
          <VideoTabContent
            form={props.videoForm}
            onChange={props.onVideoFormChange}
            videoModels={props.videoModels}
            isMobile={isMobile}
            advanced={props.advanced}
            onAdvancedChange={props.onAdvancedChange}
            disabled={anyGenerating}
            apiError={props.videoError}
            onPickKeyframeFromGallery={props.onPickVideoKeyframeFromGallery}
          />
        ) : (
          <>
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
          </>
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
        {anyGenerating && (
          <LiveJobStatusBanner
            status={props.flexStatus}
            targetModel={activeTargetModel}
            active={anyGenerating}
            kind={activeJobKind}
            needsHotSwap={props.needsHotSwap}
            denoiseEtaSec={props.denoiseEtaSec}
            denoiseSecPerStep={props.denoiseSecPerStep}
            onCancel={activeCancel}
            cancelling={props.cancelling}
          />
        )}

        {!isVideoTab && capabilityError && !anyGenerating && (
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

        {!anyGenerating && (isVideoTab ? props.videoEstimate : props.imageEstimate) && (
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 1,
              px: 0.25,
            }}
          >
            <Typography
              variant="caption"
              color={
                (isVideoTab ? props.videoEstimate : props.imageEstimate)?.severity === "warn"
                  ? "warning.main"
                  : "text.secondary"
              }
              sx={{ fontFamily: "monospace", fontWeight: 500 }}
            >
              {(isVideoTab ? props.videoEstimate : props.imageEstimate)?.label}
              {isVideoTab
                ? ` · ${props.videoForm.width}x${props.videoForm.height} · ${props.videoForm.numFrames}f${props.videoForm.twoStage ? " (2-stage)" : ""}`
                : ""}
            </Typography>
            {isVideoTab &&
              props.videoEstimate?.severity === "warn" &&
              !props.videoForm.twoStage && (
                <Typography variant="caption" color="warning.main" sx={{ fontSize: "0.7rem" }}>
                  Tip: try 2-Stage HD
                </Typography>
              )}
          </Box>
        )}

        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          {isVideoTab ? (
            <Button
              variant="contained"
              color="info"
              fullWidth
              size="large"
              startIcon={<MovieIcon />}
              disabled={!canSubmitVideo}
              onClick={props.onGenerateVideo}
              sx={{ fontWeight: 600 }}
            >
              {props.videoGenerating
                ? "Generating video..."
                : props.generating
                  ? "Image job active..."
                  : "Generate Video"}
            </Button>
          ) : (
            <Button
              variant="contained"
              color="primary"
              fullWidth
              size="large"
              startIcon={toolIcon}
              disabled={
                !props.imageModels.length ||
                !props.prompt.trim() ||
                anyGenerating ||
                Boolean(capabilityError)
              }
              onClick={props.onGenerate}
              sx={{ fontWeight: 600 }}
            >
              {props.generating
                ? props.activeBatchProgress || "Generating..."
                : props.videoGenerating
                  ? "Video job active..."
                  : effectiveCount > 1
                    ? `${tool.submitLabel} (${effectiveCount})`
                    : tool.submitLabel}
            </Button>
          )}

          {anyGenerating && (
            <Button
              color="error"
              variant="outlined"
              size="large"
              disabled={props.cancelling}
              onClick={activeCancel}
              sx={{ flexShrink: 0 }}
            >
              {props.cancelling ? "..." : "Cancel"}
            </Button>
          )}

          {!props.isFlexBackend && !anyGenerating && (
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
