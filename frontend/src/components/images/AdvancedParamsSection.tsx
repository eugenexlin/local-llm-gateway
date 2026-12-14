import React from "react";
import {
  Box,
  Chip,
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
import CasinoIcon from "@mui/icons-material/Casino";
import LockIcon from "@mui/icons-material/Lock";
import type { QualityTier } from "../../utils/imageModelPresets";
import { SegmentedPillToggle } from "./ModeSegmentedToggle";

interface AdvancedParamsSectionProps {
  negativePrompt: string;
  onNegativePromptChange: (v: string) => void;
  matchedQuality: QualityTier | "custom";
  onQualityChange: (tier: QualityTier) => void;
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
  loras: string[];
  lora: string;
  loraScale: number;
  onLoraChange: (lora: string) => void;
  onLoraScaleChange: (scale: number) => void;
  hasMask: boolean;
  maskDilate: number;
  maskFeather: number;
  onMaskDilateChange: (v: number) => void;
  onMaskFeatherChange: (v: number) => void;
}

const QUALITY_OPTIONS: Array<{ id: QualityTier | "custom"; label: string }> = [
  { id: "rough", label: "Rough" },
  { id: "standard", label: "Standard" },
  { id: "max", label: "Max" },
  { id: "custom", label: "Custom" },
];

const AdvancedParamsSection: React.FC<AdvancedParamsSectionProps> = ({
  negativePrompt,
  onNegativePromptChange,
  matchedQuality,
  onQualityChange,
  steps,
  onStepsChange,
  guidance,
  onGuidanceChange,
  seed,
  randomize,
  reusedSeed,
  onSeedChange,
  onRandomizeChange,
  onRollSeed,
  onLockReusedSeed,
  loras,
  lora,
  loraScale,
  onLoraChange,
  onLoraScaleChange,
  hasMask,
  maskDilate,
  maskFeather,
  onMaskDilateChange,
  onMaskFeatherChange,
}) => {
  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2.25, pt: 0.5 }}>
      <TextField
        multiline
        minRows={2}
        maxRows={4}
        fullWidth
        size="small"
        label="Negative prompt (optional)"
        value={negativePrompt}
        onChange={(e) => onNegativePromptChange(e.target.value)}
      />

      {/* Coupled Quality Presets + Steps */}
      <Box
        sx={{
          p: 1.5,
          borderRadius: 2,
          border: "1px solid",
          borderColor: "divider",
          display: "flex",
          flexDirection: "column",
          gap: 1.25,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
          <Typography variant="caption" sx={{ fontWeight: 600 }}>
            Quality &amp; Steps
          </Typography>
          <TextField
            type="number"
            size="small"
            label="Steps"
            value={steps}
            onChange={(e) => {
              const v = Number(e.target.value) || 1;
              onStepsChange(Math.max(1, Math.min(200, v)));
            }}
            sx={{ width: 96 }}
          />
        </Box>

        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 0.5 }}>
          {QUALITY_OPTIONS.map((opt) => {
            const active = matchedQuality === opt.id;
            const clickable = opt.id !== "custom";
            return (
              <Box
                key={opt.id}
                component="button"
                type="button"
                disabled={!clickable && !active}
                aria-pressed={active}
                onClick={() => clickable && onQualityChange(opt.id as QualityTier)}
                sx={{
                  py: 0.65,
                  px: 0.5,
                  borderRadius: 1.25,
                  border: "1px solid",
                  borderColor: active ? "primary.main" : "divider",
                  bgcolor: active ? "rgba(160, 92, 224, 0.16)" : "transparent",
                  color: active ? "primary.main" : "text.secondary",
                  cursor: clickable ? "pointer" : "default",
                  fontSize: "0.74rem",
                  fontWeight: active ? 600 : 500,
                  fontFamily: "inherit",
                  opacity: !clickable && !active ? 0.5 : 1,
                  transition: "all 140ms ease",
                  "&:hover": clickable
                    ? { borderColor: "primary.main", color: "text.primary" }
                    : undefined,
                }}
              >
                {opt.label}
              </Box>
            );
          })}
        </Box>
      </Box>

      {/* Mobile-Friendly Guidance Slider + Editable Value + Clear Scale Legend */}
      <Box
        sx={{
          p: 1.5,
          borderRadius: 2,
          border: "1px solid",
          borderColor: "divider",
          display: "flex",
          flexDirection: "column",
          gap: 0.75,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
          <Box>
            <Typography variant="caption" sx={{ fontWeight: 600, display: "block" }}>
              Guidance
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ fontSize: "0.7rem" }}>
              How strictly the model obeys your prompt
            </Typography>
          </Box>
          <TextField
            type="number"
            size="small"
            value={guidance}
            slotProps={{ htmlInput: { min: 0, max: 20, step: 0.5 } }}
            onChange={(e) => {
              const v = Number(e.target.value);
              onGuidanceChange(Number.isNaN(v) ? 0 : Math.max(0, Math.min(20, v)));
            }}
            sx={{ width: 84 }}
          />
        </Box>

        <Slider
          size="small"
          value={Math.min(15, Math.max(0, guidance))}
          min={0}
          max={15}
          step={0.5}
          onChange={(_, v) => onGuidanceChange(v as number)}
          aria-label="Guidance scale"
        />

        <Box sx={{ display: "flex", justifyContent: "space-between", mt: -0.75 }}>
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: "0.68rem" }}>
            Creative (1)
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: "0.68rem" }}>
            Balanced (3.5-7)
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ fontSize: "0.68rem" }}>
            Strict (12+)
          </Typography>
        </Box>
      </Box>

      {/* Seed (Advanced only — Basic mode is always random) */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1.25 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 1 }}>
          <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
            Seed
          </Typography>
          <SegmentedPillToggle
            leftLabel="Random"
            rightLabel="Fixed"
            value={randomize ? "left" : "right"}
            onChange={(side) => onRandomizeChange(side === "left")}
            ariaLabel="Seed mode"
          />
        </Box>

        {randomize && reusedSeed !== null && (
          <Box>
            <Chip
              size="small"
              variant="outlined"
              color="primary"
              icon={<LockIcon sx={{ fontSize: 14 }} />}
              label={`Lock original seed (${reusedSeed})`}
              onClick={() => onLockReusedSeed(reusedSeed)}
              clickable
            />
          </Box>
        )}

        {!randomize && (
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <TextField
              type="number"
              size="small"
              label="Fixed seed"
              fullWidth
              value={seed}
              onChange={(e) => onSeedChange(Number(e.target.value) || 0)}
            />
            <Tooltip title="Roll random seed">
              <IconButton onClick={onRollSeed} aria-label="Roll new seed">
                <CasinoIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Box>
        )}
      </Box>

      {/* LoRA */}
      <FormControl fullWidth size="small">
        <InputLabel>LoRA</InputLabel>
        <Select
          value={lora}
          onChange={(e) => onLoraChange(e.target.value)}
          label="LoRA"
          disabled={loras.length === 0}
        >
          <MenuItem value="">(none)</MenuItem>
          {loras.map((l) => (
            <MenuItem key={l} value={l}>
              {l}
            </MenuItem>
          ))}
        </Select>
      </FormControl>

      {lora && (
        <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
          <Typography variant="caption" sx={{ flexShrink: 0 }}>
            LoRA scale
          </Typography>
          <Slider
            size="small"
            value={loraScale}
            min={0}
            max={2}
            step={0.05}
            onChange={(_, v) => onLoraScaleChange(v as number)}
          />
          <Typography variant="caption" sx={{ fontFamily: "monospace", width: 34 }}>
            {loraScale.toFixed(2)}
          </Typography>
        </Box>
      )}

      {hasMask && (
        <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.5 }}>
          <Box>
            <Typography variant="caption" color="text.secondary">
              Mask dilate: {maskDilate}px
            </Typography>
            <Slider
              size="small"
              value={maskDilate}
              min={0}
              max={32}
              step={1}
              onChange={(_, v) => onMaskDilateChange(v as number)}
            />
          </Box>
          <Box>
            <Typography variant="caption" color="text.secondary">
              Mask feather: {maskFeather}px
            </Typography>
            <Slider
              size="small"
              value={maskFeather}
              min={0}
              max={64}
              step={1}
              onChange={(_, v) => onMaskFeatherChange(v as number)}
            />
          </Box>
        </Box>
      )}
    </Box>
  );
};

export default AdvancedParamsSection;
