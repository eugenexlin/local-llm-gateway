import React, { useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  FormControl,
  FormControlLabel,
  IconButton,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Slider,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import AutoAwesomeIcon from "@mui/icons-material/AutoAwesome";
import ClearIcon from "@mui/icons-material/Clear";
import CollectionsIcon from "@mui/icons-material/Collections";
import HighQualityIcon from "@mui/icons-material/HighQuality";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import UndoIcon from "@mui/icons-material/Undo";
import UploadFileIcon from "@mui/icons-material/UploadFile";
import VolumeUpIcon from "@mui/icons-material/VolumeUp";
import type { ModelConfig } from "../../types/metrics";
import {
  enhanceVideoPromptRequest,
  type KeyframeSelection,
  type VideoJobMode,
} from "../../hooks/useVideoApi";
import ModeSegmentedToggle from "./ModeSegmentedToggle";
import SizeSelectorControl from "./SizeSelectorControl";
import {
  VIDEO_BASE_SIZE_TIERS,
  VIDEO_STANDARD_SIZES,
  computeMatchedVideoDimensions,
  snapDimension,
  type EditSizeMode,
} from "./studioTools";

export const VIDEO_FRAME_PRESETS = [
  { frames: 17, label: "17f (~0.7s preview)" },
  { frames: 49, label: "49f (~2.0s)" },
  { frames: 73, label: "73f (~3.0s)" },
  { frames: 97, label: "97f (~4.0s)" },
  { frames: 121, label: "121f (~5.0s)" },
  { frames: 145, label: "145f (~6.0s)" },
  { frames: 193, label: "193f (~8.0s)" },
  { frames: 241, label: "241f (~10.0s)" },
  { frames: 361, label: "361f (~15.0s)" },
  { frames: 481, label: "481f (~20.0s max)" },
];

export interface VideoDraftState {
  mode: VideoJobMode;
  model: string;
  prompt: string;
  negativePrompt: string;
  width: number;
  height: number;
  sizeMode: EditSizeMode;
  twoStage: boolean;
  numFrames: number;
  fps: number;
  enableAudio: boolean;
  steps: string;
  guidanceScale: string;
  seed: string;
  randomize: boolean;
  startStrength: number;
  midPosPercent: number;
  midStrength: number;
  endStrength: number;
  startKeyframe: KeyframeSelection | null;
  midKeyframe: KeyframeSelection | null;
  endKeyframe: KeyframeSelection | null;
}

export const DEFAULT_VIDEO_DRAFT: VideoDraftState = {
  mode: "t2v",
  model: "",
  prompt: "",
  negativePrompt: "",
  width: 768,
  height: 512,
  sizeMode: "match_ref",
  twoStage: false,
  numFrames: 49,
  fps: 24,
  enableAudio: true,
  steps: "",
  guidanceScale: "",
  seed: "",
  randomize: true,
  startStrength: 1.0,
  midPosPercent: 50,
  midStrength: 0.75,
  endStrength: 1.0,
  startKeyframe: null,
  midKeyframe: null,
  endKeyframe: null,
};

export interface VideoTabContentProps {
  form: VideoDraftState;
  onChange: (patch: Partial<VideoDraftState>) => void;
  videoModels: ModelConfig[];
  isMobile: boolean;
  advanced: boolean;
  onAdvancedChange: (adv: boolean) => void;
  disabled: boolean;
  apiError: string | null;
  onPickKeyframeFromGallery: (target: "start" | "mid" | "end") => void;
}

function aspectDiffRatio(w1: number, h1: number, w2: number, h2: number): number {
  const a1 = w1 / Math.max(1, h1);
  const a2 = w2 / Math.max(1, h2);
  return Math.abs(a1 - a2) / Math.max(a1, a2);
}

const KeyframeCard: React.FC<{
  title: string;
  selection: KeyframeSelection | null;
  disabled: boolean;
  onPickFromGallery: () => void;
  onUpload: (sel: KeyframeSelection) => void;
  onClear: () => void;
}> = ({ title, selection, disabled, onPickFromGallery, onUpload, onClear }) => {
  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      if (!dataUrl) return;
      const img = new Image();
      img.onload = () => {
        onUpload({
          dataUrl,
          previewUrl: dataUrl,
          label: file.name,
          width: img.naturalWidth || null,
          height: img.naturalHeight || null,
        });
      };
      img.onerror = () => {
        onUpload({ dataUrl, previewUrl: dataUrl, label: file.name });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  return (
    <Paper variant="outlined" sx={{ p: 1.25, borderRadius: 1.5, bgcolor: "background.default" }}>
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 0.75 }}>
        <Typography variant="caption" sx={{ fontWeight: 600 }}>
          {title}
        </Typography>
        {selection && (
          <IconButton size="small" disabled={disabled} onClick={onClear} aria-label={`Clear ${title}`}>
            <ClearIcon sx={{ fontSize: 15 }} />
          </IconButton>
        )}
      </Box>

      {selection ? (
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.25 }}>
          <Box
            sx={{
              width: 68,
              height: 50,
              borderRadius: 1,
              overflow: "hidden",
              bgcolor: "#000",
              flexShrink: 0,
            }}
          >
            <img
              src={selection.previewUrl}
              alt={selection.label}
              style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
            />
          </Box>
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <Typography variant="caption" noWrap sx={{ display: "block", fontWeight: 500 }}>
              {selection.label}
            </Typography>
            {selection.width && selection.height && (
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ display: "block", fontFamily: "monospace", fontSize: "0.68rem" }}
              >
                {`${selection.width} x ${selection.height} px`}
              </Typography>
            )}
            <Button
              size="small"
              variant="text"
              disabled={disabled}
              onClick={onPickFromGallery}
              sx={{ p: 0, minWidth: 0, mt: 0.15, textTransform: "none" }}
            >
              Change from Gallery
            </Button>
          </Box>
        </Box>
      ) : (
        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
          <Button
            size="small"
            variant="outlined"
            startIcon={<CollectionsIcon fontSize="small" />}
            disabled={disabled}
            onClick={onPickFromGallery}
            sx={{ textTransform: "none" }}
          >
            Pick from Gallery
          </Button>
          <Button
            component="label"
            size="small"
            variant="outlined"
            startIcon={<UploadFileIcon fontSize="small" />}
            disabled={disabled}
            sx={{ textTransform: "none" }}
          >
            Upload
            <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={handleFile} />
          </Button>
        </Box>
      )}
    </Paper>
  );
};

const VideoTabContent: React.FC<VideoTabContentProps> = ({
  form,
  onChange,
  videoModels,
  isMobile,
  advanced,
  onAdvancedChange,
  disabled,
  apiError,
  onPickKeyframeFromGallery,
}) => {
  const selectedModel = videoModels.find((m) => m.name === form.model);
  const isDevModel = (form.model || "").toLowerCase().includes("dev");
  const [enhancing, setEnhancing] = useState(false);
  const [enhanceError, setEnhanceError] = useState<string | null>(null);
  const [previousPrompt, setPreviousPrompt] = useState<string | null>(null);

  const handleEnhancePrompt = async () => {
    const raw = form.prompt.trim();
    if (!raw || enhancing) return;
    setEnhancing(true);
    setEnhanceError(null);
    try {
      const res = await enhanceVideoPromptRequest({
        prompt: raw,
        mode: form.mode,
        audio: form.enableAudio,
      });
      setPreviousPrompt(raw);
      onChange({ prompt: res.enhancedPrompt });
    } catch (err) {
      setEnhanceError(err instanceof Error ? err.message : String(err));
    } finally {
      setEnhancing(false);
    }
  };

  const dimStep = form.twoStage ? 64 : 32;
  const maxDim = form.twoStage ? 1536 : 1280;
  const targetArea = form.twoStage ? 1024 * 640 : 768 * 512;

  const hasStartKf = form.mode !== "t2v" && Boolean(form.startKeyframe);
  const startW = form.startKeyframe?.width ?? null;
  const startH = form.startKeyframe?.height ?? null;
  const endW = form.endKeyframe?.width ?? null;
  const endH = form.endKeyframe?.height ?? null;

  const startMismatch =
    hasStartKf && startW && startH
      ? aspectDiffRatio(startW, startH, form.width, form.height) > 0.08
      : false;
  const endMismatch =
    form.mode === "transition" && startW && startH && endW && endH
      ? aspectDiffRatio(startW, startH, endW, endH) > 0.08
      : false;

  const applyMatchStartFrame = (
    kf: KeyframeSelection | null,
    step = dimStep,
    area = targetArea,
    mDim = maxDim,
  ) => {
    if (!kf?.width || !kf?.height) return;
    const matched = computeMatchedVideoDimensions(
      kf.width,
      kf.height,
      step,
      area,
      mDim,
      Boolean(kf.fromVideo),
    );
    onChange({ width: matched.width, height: matched.height, sizeMode: "match_ref" });
  };

  const handleUploadStart = (sel: KeyframeSelection) => {
    if (form.sizeMode === "match_ref" && sel.width && sel.height) {
      const matched = computeMatchedVideoDimensions(sel.width, sel.height, dimStep, targetArea, maxDim);
      onChange({ startKeyframe: sel, width: matched.width, height: matched.height });
    } else {
      onChange({ startKeyframe: sel });
    }
  };

  const handleToggleTwoStage = (checked: boolean) => {
    const nextStep = checked ? 64 : 32;
    const nextMax = checked ? 1536 : 1280;
    const nextArea = checked ? 1024 * 640 : 768 * 512;
    if (hasStartKf && form.sizeMode === "match_ref" && startW && startH) {
      const matched = computeMatchedVideoDimensions(
        startW,
        startH,
        nextStep,
        nextArea,
        nextMax,
        Boolean(form.startKeyframe?.fromVideo),
      );
      onChange({ twoStage: checked, width: matched.width, height: matched.height });
    } else {
      onChange({
        twoStage: checked,
        width: snapDimension(form.width, nextStep, 256, nextMax),
        height: snapDimension(form.height, nextStep, 256, nextMax),
      });
    }
  };

  const promptPlaceholder =
    form.mode === "t2v"
      ? "Describe the scene, camera motion, lighting, and sound..."
      : form.mode === "i2v"
        ? "Describe how the starting photo should animate (motion, camera, sound)..."
        : "Describe the motion connecting the start frame to the end frame...";

  return (
    <>
      <ModeSegmentedToggle advanced={advanced} onChange={onAdvancedChange} fullWidth />

      {/* Workflow Mode */}
      <ToggleButtonGroup
        exclusive
        fullWidth
        size="small"
        value={form.mode}
        disabled={disabled}
        onChange={(_e, next: VideoJobMode | null) => {
          if (next) onChange({ mode: next });
        }}
      >
        <ToggleButton value="t2v">Text to Video</ToggleButton>
        <ToggleButton value="i2v">Image to Video</ToggleButton>
        <ToggleButton value="transition">Start -&gt; End</ToggleButton>
      </ToggleButtonGroup>

      {/* Prompt + 1-Click LLM Cinematography & Audio Enhancer */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
          <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
            {form.mode === "t2v" ? "Prompt" : "Motion & Audio Prompt (optional)"}
          </Typography>
          <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
            {previousPrompt !== null && (
              <Button
                size="small"
                variant="text"
                color="inherit"
                startIcon={<UndoIcon sx={{ fontSize: 14 }} />}
                disabled={disabled || enhancing}
                onClick={() => {
                  onChange({ prompt: previousPrompt });
                  setPreviousPrompt(null);
                }}
                sx={{ py: 0.1, px: 0.75, minWidth: 0, textTransform: "none", fontSize: "0.72rem" }}
              >
                Undo
              </Button>
            )}
            <Button
              size="small"
              variant="outlined"
              color="info"
              startIcon={
                enhancing ? (
                  <CircularProgress size={12} color="inherit" />
                ) : (
                  <AutoAwesomeIcon sx={{ fontSize: 14 }} />
                )
              }
              disabled={disabled || enhancing || !form.prompt.trim()}
              onClick={() => void handleEnhancePrompt()}
              sx={{ py: 0.15, px: 1, minWidth: 0, textTransform: "none", fontSize: "0.72rem" }}
            >
              {enhancing ? "Enhancing..." : "Enhance"}
            </Button>
          </Box>
        </Box>
        <TextField
          multiline
          minRows={3}
          maxRows={6}
          fullWidth
          disabled={disabled || enhancing}
          placeholder={promptPlaceholder}
          value={form.prompt}
          onChange={(e) => onChange({ prompt: e.target.value })}
        />
        {enhanceError && (
          <Typography variant="caption" color="error.main">
            {enhanceError}
          </Typography>
        )}
      </Box>

      {/* Video Model */}
      <FormControl size="small" fullWidth disabled={disabled || videoModels.length === 0}>
        <InputLabel>Video Model</InputLabel>
        <Select
          label="Video Model"
          value={form.model}
          onChange={(e) => onChange({ model: e.target.value })}
        >
          {videoModels.map((m) => (
            <MenuItem key={m.name} value={m.name}>
              {m.displayName || m.name}
            </MenuItem>
          ))}
        </Select>
      </FormControl>

      {selectedModel?.capabilities && (
        <Box sx={{ display: "flex", gap: 0.5, flexWrap: "wrap", mt: -1 }}>
          <Chip
            size="small"
            label={isDevModel ? "Dev · 30-step CFG" : "Distilled · 8-step Fast"}
            color={isDevModel ? "secondary" : "primary"}
            variant="outlined"
            sx={{ height: 20, fontSize: "0.66rem" }}
          />
          {selectedModel.capabilities.text_to_video && (
            <Chip size="small" label="T2V" variant="outlined" sx={{ height: 20, fontSize: "0.66rem" }} />
          )}
          {selectedModel.capabilities.image_to_video && (
            <Chip size="small" label="I2V" variant="outlined" sx={{ height: 20, fontSize: "0.66rem" }} />
          )}
          {selectedModel.capabilities.keyframe_transition && (
            <Chip size="small" label="Start -> End" variant="outlined" sx={{ height: 20, fontSize: "0.66rem" }} />
          )}
          {selectedModel.capabilities.audio_generation && (
            <Chip size="small" label="Stereo Audio" color="info" variant="outlined" sx={{ height: 20, fontSize: "0.66rem" }} />
          )}
        </Box>
      )}

      {videoModels.length === 0 && (
        <Alert severity="warning" sx={{ py: 0.5 }}>
          No video models configured on this gateway.
        </Alert>
      )}

      {/* Keyframe Slots */}
      {(form.mode === "i2v" || form.mode === "transition") && (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
          <KeyframeCard
            title={form.startKeyframe ? "Start Frame" : "Start Frame (required)"}
            selection={form.startKeyframe}
            disabled={disabled}
            onPickFromGallery={() => onPickKeyframeFromGallery("start")}
            onUpload={handleUploadStart}
            onClear={() => onChange({ startKeyframe: null })}
          />
          {form.mode === "transition" && (
            <>
              {form.startKeyframe && form.endKeyframe && (
                <Box sx={{ display: "flex", justifyContent: "center", my: -0.5 }}>
                  <Button
                    size="small"
                    variant="text"
                    disabled={disabled}
                    startIcon={<SwapHorizIcon fontSize="small" />}
                    onClick={() =>
                      onChange({
                        startKeyframe: form.endKeyframe,
                        endKeyframe: form.startKeyframe,
                      })
                    }
                    sx={{ textTransform: "none", fontSize: "0.75rem" }}
                  >
                    Swap start &amp; end
                  </Button>
                </Box>
              )}
              <KeyframeCard
                title={form.endKeyframe ? "End Frame" : "End Frame (required)"}
                selection={form.endKeyframe}
                disabled={disabled}
                onPickFromGallery={() => onPickKeyframeFromGallery("end")}
                onUpload={(sel) => onChange({ endKeyframe: sel })}
                onClear={() => onChange({ endKeyframe: null })}
              />
            </>
          )}
          {/* Optional Middle Anchor Keyframe to lock face/style mid-clip */}
          {form.midKeyframe ? (
            <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
              <KeyframeCard
                title={`Middle Anchor (~${form.midPosPercent}% · frame ${Math.max(1, Math.round((form.numFrames - 1) * (form.midPosPercent / 100)))})`}
                selection={form.midKeyframe}
                disabled={disabled}
                onPickFromGallery={() => onPickKeyframeFromGallery("mid")}
                onUpload={(sel) => onChange({ midKeyframe: sel })}
                onClear={() => onChange({ midKeyframe: null })}
              />
              <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.25, px: 0.5 }}>
                <Box>
                  <Typography variant="caption" color="text.secondary">
                    Position: {form.midPosPercent}%
                  </Typography>
                  <Slider
                    size="small"
                    min={15}
                    max={85}
                    step={5}
                    disabled={disabled}
                    value={form.midPosPercent}
                    onChange={(_e, v) => onChange({ midPosPercent: Number(v) })}
                  />
                </Box>
                <Box>
                  <Typography variant="caption" color="text.secondary">
                    Strength: {form.midStrength.toFixed(2)}
                  </Typography>
                  <Slider
                    size="small"
                    min={0.2}
                    max={1.0}
                    step={0.05}
                    disabled={disabled}
                    value={form.midStrength}
                    onChange={(_e, v) => onChange({ midStrength: Number(v) })}
                  />
                </Box>
              </Box>
            </Box>
          ) : (
            <Button
              size="small"
              variant="text"
              color="info"
              disabled={disabled}
              onClick={() => onPickKeyframeFromGallery("mid")}
              sx={{ alignSelf: "flex-start", textTransform: "none", fontSize: "0.75rem", py: 0 }}
            >
              + Add Middle Anchor Frame (keeps character/style locked)
            </Button>
          )}
        </Box>
      )}

      {/* Output Size: Match Photo | Custom when I2V/Transition, or full SizeSelectorControl */}
      {hasStartKf ? (
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
          <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
            <Box>
              <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600, display: "block" }}>
                Output size
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ fontSize: "0.7rem", fontFamily: "monospace" }}>
                {form.sizeMode === "match_ref"
                  ? `Matches Start Frame (${form.width} x ${form.height})`
                  : `Custom (${form.width} x ${form.height})`}
              </Typography>
            </Box>
            <Box
              role="group"
              aria-label="Video output size mode"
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
                  { id: "match_ref", label: form.startKeyframe?.fromVideo ? "Match Clip" : "Match Photo" },
                  { id: "custom", label: "Custom" },
                ] as const
              ).map((opt) => {
                const active = form.sizeMode === opt.id;
                return (
                  <Box
                    key={opt.id}
                    component="button"
                    type="button"
                    disabled={disabled}
                    aria-pressed={active}
                    onClick={() => {
                      if (opt.id === "match_ref") applyMatchStartFrame(form.startKeyframe);
                      else onChange({ sizeMode: "custom" });
                    }}
                    sx={{
                      height: 26,
                      px: 1.25,
                      borderRadius: "9999px",
                      border: "none",
                      bgcolor: active ? "primary.main" : "transparent",
                      color: active ? "primary.contrastText" : "text.secondary",
                      cursor: disabled ? "default" : "pointer",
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

          {form.sizeMode === "custom" && (
            <SizeSelectorControl
              width={form.width}
              height={form.height}
              isMobile={isMobile}
              step={dimStep}
              minDim={256}
              maxDim={maxDim}
              baseTiers={VIDEO_BASE_SIZE_TIERS}
              standardSizes={VIDEO_STANDARD_SIZES}
              lockSnap
              disabled={disabled}
              onChange={(w, h) => onChange({ width: w, height: h })}
            />
          )}
        </Box>
      ) : (
        <SizeSelectorControl
          width={form.width}
          height={form.height}
          isMobile={isMobile}
          step={dimStep}
          minDim={256}
          maxDim={maxDim}
          baseTiers={VIDEO_BASE_SIZE_TIERS}
          standardSizes={VIDEO_STANDARD_SIZES}
          lockSnap
          disabled={disabled}
          onChange={(w, h) => onChange({ width: w, height: h })}
        />
      )}

      {/* Aspect Ratio Mismatch Warnings (never stretched — center-cropped) */}
      {startMismatch && (
        <Alert
          severity="warning"
          sx={{ py: 0.5, px: 1.25 }}
          action={
            <Button
              size="small"
              color="inherit"
              disabled={disabled}
              onClick={() => applyMatchStartFrame(form.startKeyframe)}
              sx={{ textTransform: "none", whiteSpace: "nowrap" }}
            >
              Match ratio
            </Button>
          }
        >
          <Typography variant="caption" sx={{ display: "block", lineHeight: 1.35 }}>
            Output aspect ratio differs from Start Frame ({startW}x{startH}) — edges will be center-cropped rather than stretched.
          </Typography>
        </Alert>
      )}
      {endMismatch && (
        <Alert severity="info" sx={{ py: 0.5, px: 1.25 }}>
          <Typography variant="caption" sx={{ display: "block", lineHeight: 1.35 }}>
            Start ({startW}x{startH}) and End ({endW}x{endH}) photos have different aspect ratios — the End Frame will be center-cropped to match.
          </Typography>
        </Alert>
      )}

      {/* Length + FPS */}
      <Box sx={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 1 }}>
        <FormControl size="small" fullWidth disabled={disabled}>
          <InputLabel>Length</InputLabel>
          <Select
            label="Length"
            value={form.numFrames}
            onChange={(e) => onChange({ numFrames: Number(e.target.value) })}
          >
            {VIDEO_FRAME_PRESETS.map((p) => (
              <MenuItem key={p.frames} value={p.frames}>
                {p.label}
              </MenuItem>
            ))}
            {!VIDEO_FRAME_PRESETS.some((p) => p.frames === form.numFrames) && (
              <MenuItem value={form.numFrames}>{form.numFrames}f</MenuItem>
            )}
          </Select>
        </FormControl>

        <FormControl size="small" fullWidth disabled={disabled}>
          <InputLabel>FPS</InputLabel>
          <Select
            label="FPS"
            value={form.fps}
            onChange={(e) => onChange({ fps: Number(e.target.value) })}
          >
            <MenuItem value={24}>24 fps</MenuItem>
            <MenuItem value={25}>25 fps</MenuItem>
            <MenuItem value={30}>30 fps</MenuItem>
          </Select>
        </FormControl>
      </Box>

      {/* 2-Stage HD Upscale & Stereo Audio Switches */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 0.25 }}>
        <FormControlLabel
          control={
            <Switch
              checked={form.twoStage}
              disabled={disabled}
              onChange={(e) => handleToggleTwoStage(e.target.checked)}
            />
          }
          label={
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
              <HighQualityIcon fontSize="small" color={form.twoStage ? "primary" : "disabled"} />
              <Box>
                <Typography variant="body2" sx={{ lineHeight: 1.2 }}>
                  2-Stage HD Upscale (x2)
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ fontSize: "0.68rem" }}>
                  {isDevModel
                    ? "Half-res 30-step CFG -> learned 2x upscale -> 8-step HD refine"
                    : "Faster half-res motion pass -> learned 2x upscale -> 3-step HD refine"}
                </Typography>
              </Box>
            </Box>
          }
        />
        <FormControlLabel
          control={
            <Switch
              checked={form.enableAudio}
              disabled={disabled}
              onChange={(e) => onChange({ enableAudio: e.target.checked })}
            />
          }
          label={
            <Box sx={{ display: "flex", alignItems: "center", gap: 0.75 }}>
              <VolumeUpIcon fontSize="small" color={form.enableAudio ? "info" : "disabled"} />
              <Typography variant="body2">Synchronized Stereo Audio</Typography>
            </Box>
          }
        />
      </Box>

      {/* Advanced Video Controls */}
      <Collapse in={advanced} unmountOnExit={false}>
        <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, pt: 0.5 }}>
          <TextField
            size="small"
            label="Negative Prompt"
            placeholder="blurry, jittery, distorted..."
            fullWidth
            disabled={disabled}
            value={form.negativePrompt}
            onChange={(e) => onChange({ negativePrompt: e.target.value })}
          />
          <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1 }}>
            <TextField
              size="small"
              type="number"
              label={`Steps (default ${isDevModel ? "30" : "8"})`}
              placeholder={isDevModel ? "30" : "8"}
              disabled={disabled}
              value={form.steps}
              onChange={(e) => onChange({ steps: e.target.value })}
            />
            <TextField
              size="small"
              type="number"
              label={`Guidance (default ${isDevModel ? "3.0" : "1.0"})`}
              placeholder={isDevModel ? "3.0" : "1.0"}
              inputProps={{ step: 0.1 }}
              disabled={disabled}
              value={form.guidanceScale}
              onChange={(e) => onChange({ guidanceScale: e.target.value })}
            />
          </Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <TextField
              size="small"
              type="number"
              label="Seed"
              disabled={disabled || form.randomize}
              value={form.seed}
              onChange={(e) => onChange({ seed: e.target.value })}
              sx={{ flex: 1 }}
            />
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  checked={form.randomize}
                  disabled={disabled}
                  onChange={(e) => onChange({ randomize: e.target.checked })}
                />
              }
              label={<Typography variant="caption">Random</Typography>}
            />
          </Box>
          {(form.mode === "i2v" || form.mode === "transition") && (
            <Box sx={{ px: 0.5 }}>
              <Typography variant="caption" color="text.secondary">
                Start Frame Strength: {form.startStrength.toFixed(2)}
              </Typography>
              <Slider
                size="small"
                min={0.1}
                max={1.0}
                step={0.05}
                disabled={disabled}
                value={form.startStrength}
                onChange={(_e, v) => onChange({ startStrength: Number(v) })}
              />
              {form.mode === "transition" && (
                <>
                  <Typography variant="caption" color="text.secondary">
                    End Frame Strength: {form.endStrength.toFixed(2)}
                  </Typography>
                  <Slider
                    size="small"
                    min={0.1}
                    max={1.0}
                    step={0.05}
                    disabled={disabled}
                    value={form.endStrength}
                    onChange={(_e, v) => onChange({ endStrength: Number(v) })}
                  />
                </>
              )}
            </Box>
          )}
        </Box>
      </Collapse>

      {apiError && (
        <Typography variant="caption" color="error.main">
          {apiError}
        </Typography>
      )}
    </>
  );
};

export default VideoTabContent;
