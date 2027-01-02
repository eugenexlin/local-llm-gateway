import React, { useMemo, useState } from "react";
import {
  Box,
  Checkbox,
  Divider,
  Drawer,
  FormControlLabel,
  IconButton,
  Popover,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import KeyboardArrowDownIcon from "@mui/icons-material/KeyboardArrowDown";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import { sharedFrostGlassStyle } from "../../utils/styles";
import {
  BASE_SIZE_TIERS,
  MAX_IMAGE_DIM,
  MIN_IMAGE_DIM,
  RATIO_PRESETS,
  STANDARD_SCREEN_SIZES,
  computeDimensionsForRatio,
  describeResolutionRatio,
  snapDimension,
} from "./studioTools";

interface SizeSelectorControlProps {
  width: number;
  height: number;
  isMobile: boolean;
  onChange: (width: number, height: number) => void;
  /** Dimension alignment step (default 16 for images, 32 or 64 for LTX-2.5 video). */
  step?: number;
  minDim?: number;
  maxDim?: number;
  baseTiers?: ReadonlyArray<{ base: number; label: string }>;
  standardSizes?: ReadonlyArray<{ label: string; w: number; h: number }>;
  /** When true, enforces `step` alignment without allowing users to disable snapping. */
  lockSnap?: boolean;
  disabled?: boolean;
}

const SizeSelectorControl: React.FC<SizeSelectorControlProps> = ({
  width,
  height,
  isMobile,
  onChange,
  step = 16,
  minDim = MIN_IMAGE_DIM,
  maxDim = MAX_IMAGE_DIM,
  baseTiers = BASE_SIZE_TIERS,
  standardSizes = STANDARD_SCREEN_SIZES,
  lockSnap = false,
  disabled = false,
}) => {
  const [anchorEl, setAnchorEl] = useState<HTMLElement | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [alignSnap, setAlignSnap] = useState(true);
  const activeStep = lockSnap || alignSnap ? step : 1;

  // Derive nearest base tier from current pixel area so the UI stays in sync
  const nearestBase = useMemo(() => {
    const side = Math.sqrt(Math.max(1, width * height));
    let best: number = baseTiers[Math.min(2, baseTiers.length - 1)].base;
    let bestDiff = Infinity;
    for (const tier of baseTiers) {
      const d = Math.abs(tier.base - side);
      if (d < bestDiff) {
        bestDiff = d;
        best = tier.base;
      }
    }
    return best;
  }, [width, height, baseTiers]);

  const [selectedBase, setSelectedBase] = useState<number>(nearestBase);
  const isPortrait = height > width;
  const ratioLabel = useMemo(() => describeResolutionRatio(width, height), [width, height]);
  const megapixels = (width * height) / 1_000_000;

  const openPicker = (el: HTMLElement) => {
    if (disabled) return;
    setSelectedBase(nearestBase);
    if (isMobile) setSheetOpen(true);
    else setAnchorEl(el);
  };

  const closePicker = () => {
    setAnchorEl(null);
    setSheetOpen(false);
  };

  const handleSwap = (e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (disabled) return;
    onChange(height, width);
  };

  const handleTierSelect = (base: number) => {
    setSelectedBase(base);
    // Preserve current aspect ratio when changing base tier
    const ratio = width / Math.max(1, height);
    if (Math.abs(ratio - 1) < 0.02) {
      const side = snapDimension(base, activeStep, minDim, maxDim);
      onChange(side, side);
      return;
    }
    const area = base * base;
    onChange(
      snapDimension(Math.sqrt(area * ratio), activeStep, minDim, maxDim),
      snapDimension(Math.sqrt(area / ratio), activeStep, minDim, maxDim),
    );
  };

  const handleRatioSelect = (rw: number, rh: number) => {
    const dims = computeDimensionsForRatio(
      rw,
      rh,
      selectedBase,
      isPortrait,
      activeStep,
      minDim,
      maxDim,
    );
    onChange(dims.width, dims.height);
  };

  const handleCustomDim = (axis: "w" | "h", raw: number) => {
    const next = snapDimension(raw || minDim, activeStep, minDim, maxDim);
    if (axis === "w") onChange(next, height);
    else onChange(width, next);
  };

  // Proportional mini rectangle inside the trigger
  const maxSide = 16;
  const miniW = width >= height ? maxSide : Math.max(8, Math.round((width / height) * maxSide));
  const miniH = height >= width ? maxSide : Math.max(8, Math.round((height / width) * maxSide));

  const pickerBody = (
    <Box
      sx={{
        p: 2,
        width: isMobile ? "100%" : 388,
        display: "flex",
        flexDirection: "column",
        gap: 2,
      }}
    >
      {/* Header */}
      <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Box>
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
            Output Dimensions
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ fontFamily: "monospace" }}>
            {`${width} x ${height} px (${megapixels.toFixed(2)} MP)`}
          </Typography>
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
          <Tooltip title="Swap width and height">
            <IconButton size="small" onClick={() => handleSwap()} aria-label="Swap orientation">
              <SwapHorizIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <IconButton size="small" onClick={closePicker} aria-label="Close size selector">
            <CloseIcon fontSize="small" />
          </IconButton>
        </Box>
      </Box>

      {/* Base Resolution Tier Strip (512 .. 2048) */}
      <Box>
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 0.75, fontWeight: 500 }}>
          Base scale
        </Typography>
        <Box sx={{ display: "grid", gridTemplateColumns: `repeat(${baseTiers.length}, 1fr)`, gap: 0.75 }}>
          {baseTiers.map((tier) => {
            const active = selectedBase === tier.base;
            return (
              <Box
                key={tier.base}
                component="button"
                type="button"
                aria-pressed={active}
                onClick={() => handleTierSelect(tier.base)}
                sx={{
                  py: 0.75,
                  px: 0.5,
                  borderRadius: 1.5,
                  border: "1px solid",
                  borderColor: active ? "primary.main" : "divider",
                  bgcolor: active ? "primary.main" : "transparent",
                  color: active ? "primary.contrastText" : "text.primary",
                  cursor: "pointer",
                  fontFamily: "monospace",
                  fontSize: "0.78rem",
                  fontWeight: 600,
                  transition: "all 140ms ease",
                  "&:hover": {
                    borderColor: "primary.main",
                    bgcolor: active ? "primary.dark" : "action.hover",
                  },
                }}
              >
                {tier.label}
              </Box>
            );
          })}
        </Box>
      </Box>

      {/* Aspect Ratio Grid (recalculates for active base tier) */}
      <Box>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 0.75 }}>
          <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 500 }}>
            Aspect ratio ({isPortrait ? "Portrait" : "Landscape"})
          </Typography>
          <Typography
            component="button"
            type="button"
            variant="caption"
            onClick={() => handleSwap()}
            sx={{
              border: "none",
              bgcolor: "transparent",
              color: "primary.main",
              cursor: "pointer",
              fontWeight: 600,
              p: 0,
              fontFamily: "inherit",
            }}
          >
            Flip W / H
          </Typography>
        </Box>

        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 0.75 }}>
          {RATIO_PRESETS.map((preset) => {
            const dims = computeDimensionsForRatio(
              preset.rw,
              preset.rh,
              selectedBase,
              isPortrait,
              activeStep,
              minDim,
              maxDim,
            );
            const active = width === dims.width && height === dims.height;
            const dispLabel =
              isPortrait && preset.rw !== preset.rh
                ? `${preset.rh}:${preset.rw}`
                : preset.id;

            return (
              <Box
                key={preset.id}
                component="button"
                type="button"
                aria-pressed={active}
                onClick={() => handleRatioSelect(preset.rw, preset.rh)}
                sx={{
                  py: 0.9,
                  px: 0.75,
                  borderRadius: 1.5,
                  border: "1px solid",
                  borderColor: active ? "primary.main" : "divider",
                  bgcolor: active ? "rgba(160, 92, 224, 0.16)" : "transparent",
                  color: active ? "primary.main" : "text.primary",
                  cursor: "pointer",
                  fontFamily: "inherit",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 0.25,
                  transition: "all 140ms ease",
                  "&:hover": {
                    borderColor: active ? "primary.main" : "text.secondary",
                    bgcolor: active ? "rgba(160, 92, 224, 0.2)" : "action.hover",
                  },
                }}
              >
                <Typography variant="caption" sx={{ fontWeight: 600, lineHeight: 1.2 }}>
                  {dispLabel}
                </Typography>
                <Typography
                  variant="caption"
                  sx={{
                    fontSize: "0.7rem",
                    fontFamily: "monospace",
                    color: active ? "primary.main" : "text.secondary",
                    lineHeight: 1.1,
                  }}
                >
                  {`${dims.width}x${dims.height}`}
                </Typography>
              </Box>
            );
          })}
        </Box>
      </Box>

      {/* Named Standard Screen Sizes */}
      <Box>
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 0.75, fontWeight: 500 }}>
          Standard sizes
        </Typography>
        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.75 }}>
          {standardSizes.map((std) => {
            const rawW = isPortrait ? std.h : std.w;
            const rawH = isPortrait ? std.w : std.h;
            const w = snapDimension(rawW, activeStep, minDim, maxDim);
            const h = snapDimension(rawH, activeStep, minDim, maxDim);
            const active = width === w && height === h;
            return (
              <Box
                key={std.label}
                component="button"
                type="button"
                aria-pressed={active}
                onClick={() => onChange(w, h)}
                sx={{
                  px: 1.25,
                  py: 0.5,
                  borderRadius: "9999px",
                  border: "1px solid",
                  borderColor: active ? "primary.main" : "divider",
                  bgcolor: active ? "rgba(160, 92, 224, 0.16)" : "transparent",
                  color: active ? "primary.main" : "text.primary",
                  cursor: "pointer",
                  fontSize: "0.75rem",
                  fontWeight: 500,
                  fontFamily: "inherit",
                  "&:hover": { borderColor: "primary.main" },
                }}
              >
                {`${std.label} (${w}x${h})`}
              </Box>
            );
          })}
        </Box>
      </Box>

      <Divider />

      {/* Custom Width x Height + /16 Snap */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
        <Box sx={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", gap: 1 }}>
          <TextField
            type="number"
            size="small"
            label="Width (px)"
            slotProps={{ htmlInput: { min: minDim, max: maxDim, step: activeStep } }}
            value={width}
            onChange={(e) => handleCustomDim("w", Number(e.target.value))}
          />
          <Typography variant="body2" color="text.secondary">
            x
          </Typography>
          <TextField
            type="number"
            size="small"
            label="Height (px)"
            slotProps={{ htmlInput: { min: minDim, max: maxDim, step: activeStep } }}
            value={height}
            onChange={(e) => handleCustomDim("h", Number(e.target.value))}
          />
        </Box>

        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          {lockSnap ? (
            <Typography variant="caption" color="text.secondary">
              Aligned to multiples of {step} px
            </Typography>
          ) : (
            <FormControlLabel
              control={
                <Checkbox
                  size="small"
                  checked={alignSnap}
                  onChange={(e) => {
                    const nextSnap = e.target.checked;
                    setAlignSnap(nextSnap);
                    if (nextSnap) {
                      onChange(
                        snapDimension(width, step, minDim, maxDim),
                        snapDimension(height, step, minDim, maxDim),
                      );
                    }
                  }}
                />
              }
              label={<Typography variant="caption">Snap to multiples of {step}</Typography>}
              sx={{ m: 0 }}
            />
          )}
          {megapixels > 3.2 && (
            <Typography variant="caption" color="warning.main" sx={{ fontWeight: 500 }}>
              Large canvas ({megapixels.toFixed(1)} MP)
            </Typography>
          )}
        </Box>
      </Box>
    </Box>
  );

  return (
    <Box>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ display: "block", mb: 0.5, fontWeight: 500 }}
      >
        Dimensions
      </Typography>

      {/* Compact Single-Row Trigger inside Create Drawer */}
      <Box
        role="button"
        tabIndex={0}
        onClick={(e) => openPicker(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openPicker(e.currentTarget);
          }
        }}
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          px: 1.5,
          py: 1,
          borderRadius: 1.5,
          border: "1px solid",
          borderColor: Boolean(anchorEl) || sheetOpen ? "primary.main" : "divider",
          bgcolor: "action.hover",
          cursor: "pointer",
          transition: "border-color 140ms ease, background-color 140ms ease",
          "&:hover": { borderColor: "primary.main" },
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.25, minWidth: 0 }}>
          <Box
            sx={{
              width: 26,
              height: 26,
              borderRadius: 1,
              border: "1px solid",
              borderColor: "divider",
              bgcolor: "background.paper",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Box
              sx={{
                width: miniW,
                height: miniH,
                borderRadius: "2px",
                border: "1.5px solid",
                borderColor: "primary.main",
                bgcolor: "rgba(160, 92, 224, 0.2)",
              }}
            />
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="body2" noWrap sx={{ fontWeight: 600, lineHeight: 1.2 }}>
              {`${ratioLabel} · ${width} x ${height}`}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ fontFamily: "monospace" }}>
              {`${megapixels.toFixed(2)} MP`}
            </Typography>
          </Box>
        </Box>

        <Box sx={{ display: "flex", alignItems: "center", gap: 0.25, flexShrink: 0 }}>
          <Tooltip title="Swap width and height">
            <IconButton size="small" onClick={handleSwap} aria-label="Swap width and height">
              <SwapHorizIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <KeyboardArrowDownIcon fontSize="small" sx={{ color: "text.secondary" }} />
        </Box>
      </Box>

      {/* Desktop Frosted Popover */}
      <Popover
        open={Boolean(anchorEl)}
        anchorEl={anchorEl}
        onClose={closePicker}
        anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
        transformOrigin={{ vertical: "top", horizontal: "left" }}
        sx={{ zIndex: 1320 }}
        slotProps={{
          paper: {
            sx: {
              ...sharedFrostGlassStyle,
              backgroundColor:
                "color-mix(in oklab, var(--mui-palette-background-paper) 88%, transparent)",
              backdropFilter: "blur(14px)",
              border: "1px solid",
              borderColor: "divider",
              borderRadius: 2,
              mt: 0.75,
            },
          },
        }}
      >
        {pickerBody}
      </Popover>

      {/* Mobile Bottom Sheet */}
      <Drawer
        anchor="bottom"
        open={sheetOpen}
        onClose={closePicker}
        sx={{ zIndex: 1320 }}
        slotProps={{
          paper: {
            sx: {
              borderTopLeftRadius: 16,
              borderTopRightRadius: 16,
              pb: "env(safe-area-inset-bottom)",
              bgcolor: "background.paper",
            },
          },
        }}
      >
        {pickerBody}
      </Drawer>
    </Box>
  );
};

export default SizeSelectorControl;
