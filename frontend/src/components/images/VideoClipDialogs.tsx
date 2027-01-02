import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Slider,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import ContentCutIcon from "@mui/icons-material/ContentCut";
import FastForwardIcon from "@mui/icons-material/FastForward";
import MovieIcon from "@mui/icons-material/Movie";
import type { StitchTransitionMode } from "../../hooks/useVideoApi";

export interface VideoPlaybackCapture {
  currentTime: number;
  duration: number;
  dataUrl: string;
  width: number;
  height: number;
}

export interface TrimContinueDialogProps {
  open: boolean;
  mode: "continue" | "trim";
  videoUrl: string | null;
  capture: VideoPlaybackCapture | null;
  busy: boolean;
  onClose: () => void;
  onConfirmTrim: (opts: {
    startSec: number;
    endSec: number;
    excludeAudio: boolean;
    continueAfter: boolean;
    endFrameDataUrl: string;
  }) => void;
  onContinueWithoutTrim?: (endFrameDataUrl: string, endSec: number) => void;
}

export const TrimContinueDialog: React.FC<TrimContinueDialogProps> = ({
  open,
  mode,
  videoUrl,
  capture,
  busy,
  onClose,
  onConfirmTrim,
  onContinueWithoutTrim,
}) => {
  const duration = Math.max(0.2, capture?.duration ?? 2.0);
  const [range, setRange] = useState<[number, number]>([0, duration]);
  const [previewThumb, setPreviewThumb] = useState<"start" | "end">("end");
  const [excludeAudio, setExcludeAudio] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const rangeRef = useRef<[number, number]>([0, duration]);
  rangeRef.current = range;

  const seekPreviewTo = useCallback(
    (timeSec: number) => {
      const vid = videoRef.current;
      if (!vid || vid.readyState < 1) return;
      const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : duration;
      const clamped = Math.max(0, Math.min(Math.max(0, dur - 0.02), timeSec));
      try {
        vid.currentTime = clamped;
      } catch {
        // ignore seek errors before metadata ready
      }
    },
    [duration],
  );

  useEffect(() => {
    if (!open || !capture) return;
    const dur = Math.max(0.2, capture.duration || 2.0);
    const cur =
      mode === "continue" && capture.currentTime > 0.15 && capture.currentTime < dur - 0.1
        ? capture.currentTime
        : dur;
    const initRange: [number, number] = [0, Number(cur.toFixed(2))];
    setRange(initRange);
    setPreviewThumb("end");
    setExcludeAudio(false);
    setCapturing(false);
    seekPreviewTo(initRange[1]);
  }, [open, capture, mode, seekPreviewTo]);

  const captureFrameAtTime = useCallback(
    async (targetSec: number): Promise<string> => {
      const fallback = capture?.dataUrl ?? "";
      const vid = videoRef.current;
      if (!vid || !capture) return fallback;
      const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : duration;
      const clamped = Math.max(0, Math.min(Math.max(0, dur - 0.02), targetSec));

      if (vid.readyState < 2) {
        await new Promise<void>((resolve) => {
          const onReady = () => {
            vid.removeEventListener("loadeddata", onReady);
            resolve();
          };
          vid.addEventListener("loadeddata", onReady);
          window.setTimeout(() => {
            vid.removeEventListener("loadeddata", onReady);
            resolve();
          }, 2500);
        });
      }

      if (Math.abs(vid.currentTime - clamped) > 0.03) {
        await new Promise<void>((resolve) => {
          const onSeeked = () => {
            vid.removeEventListener("seeked", onSeeked);
            resolve();
          };
          vid.addEventListener("seeked", onSeeked);
          try {
            vid.currentTime = clamped;
          } catch {
            vid.removeEventListener("seeked", onSeeked);
            resolve();
            return;
          }
          window.setTimeout(() => {
            vid.removeEventListener("seeked", onSeeked);
            resolve();
          }, 2500);
        });
      }

      if (vid.readyState < 2 || !vid.videoWidth || !vid.videoHeight) return fallback;
      try {
        const canvas = document.createElement("canvas");
        canvas.width = vid.videoWidth;
        canvas.height = vid.videoHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) return fallback;
        ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL("image/png");
      } catch {
        return fallback;
      }
    },
    [capture, duration],
  );

  if (!capture) return null;

  const isBusy = busy || capturing;
  const previewTime = previewThumb === "start" ? range[0] : range[1];

  const handleConfirm = async () => {
    setCapturing(true);
    try {
      const endFrameDataUrl = await captureFrameAtTime(range[1]);
      onConfirmTrim({
        startSec: range[0],
        endSec: range[1],
        excludeAudio,
        continueAfter: mode === "continue",
        endFrameDataUrl,
      });
    } finally {
      setCapturing(false);
    }
  };

  const handleFrameOnly = async () => {
    if (!onContinueWithoutTrim) return;
    setCapturing(true);
    try {
      const endFrameDataUrl = await captureFrameAtTime(range[1]);
      onContinueWithoutTrim(endFrameDataUrl, range[1]);
    } finally {
      setCapturing(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={isBusy ? undefined : onClose}
      maxWidth="xs"
      fullWidth
      style={{ zIndex: 1620 }}
      sx={{ zIndex: 1620 }}
    >
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1, pb: 1 }}>
        {mode === "continue" ? (
          <FastForwardIcon color="info" fontSize="small" />
        ) : (
          <ContentCutIcon color="info" fontSize="small" />
        )}
        {mode === "continue"
          ? `Continue from ${range[1].toFixed(2)}s`
          : "Trim Video Clip"}
      </DialogTitle>
      <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
        <Box
          sx={{
            position: "relative",
            width: "100%",
            aspectRatio: `${capture.width} / ${capture.height}`,
            maxHeight: 200,
            borderRadius: 1.5,
            overflow: "hidden",
            bgcolor: "#000",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {videoUrl ? (
            <video
              ref={videoRef}
              src={videoUrl}
              poster={capture.dataUrl}
              muted
              playsInline
              preload="auto"
              crossOrigin="use-credentials"
              onLoadedMetadata={() => seekPreviewTo(rangeRef.current[1])}
              style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
            />
          ) : (
            <img
              src={capture.dataUrl}
              alt="Captured frame"
              style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
            />
          )}
          <Chip
            size="small"
            color={previewThumb === "end" && mode === "continue" ? "info" : "default"}
            label={
              mode === "continue"
                ? previewThumb === "end"
                  ? `Continuation frame (End) · ${previewTime.toFixed(2)}s`
                  : `Trim start · ${previewTime.toFixed(2)}s (continues from End)`
                : `${previewThumb === "start" ? "Start" : "End"} frame · ${previewTime.toFixed(2)}s`
            }
            sx={{
              position: "absolute",
              bottom: 6,
              right: 6,
              height: 22,
              fontSize: "0.68rem",
              fontFamily: "monospace",
              bgcolor:
                previewThumb === "end" && mode === "continue"
                  ? "rgba(2, 132, 199, 0.88)"
                  : "rgba(0, 0, 0, 0.78)",
              color: "#fff",
            }}
          />
        </Box>

        <Typography variant="caption" color="text.secondary">
          {mode === "continue"
            ? `Continuation always starts from the End frame (${range[1].toFixed(2)}s). Click Start or End below to inspect either cut point.`
            : "Click or drag Start and End below to inspect either cut point and save a trimmed copy."}
        </Typography>

        <Box sx={{ px: 0.5 }}>
          <Box sx={{ display: "flex", justifyContent: "space-between", gap: 1, mb: 0.75 }}>
            {(
              [
                {
                  id: "start" as const,
                  label: `Start: ${range[0].toFixed(2)}s`,
                  time: range[0],
                },
                {
                  id: "end" as const,
                  label:
                    mode === "continue"
                      ? `End (next start): ${range[1].toFixed(2)}s`
                      : `End: ${range[1].toFixed(2)}s`,
                  time: range[1],
                },
              ]
            ).map((item) => {
              const selected = previewThumb === item.id;
              return (
                <Box
                  key={item.id}
                  component="button"
                  type="button"
                  disabled={isBusy}
                  aria-pressed={selected}
                  onClick={() => {
                    setPreviewThumb(item.id);
                    seekPreviewTo(item.time);
                  }}
                  sx={{
                    px: 1,
                    py: 0.4,
                    borderRadius: 1,
                    border: "1px solid",
                    borderColor: selected ? "info.main" : "divider",
                    bgcolor: selected ? "rgba(56, 189, 248, 0.16)" : "transparent",
                    color: selected ? "info.light" : "text.secondary",
                    cursor: isBusy ? "default" : "pointer",
                    fontSize: "0.72rem",
                    fontWeight: selected ? 700 : 500,
                    fontFamily: "monospace",
                    transition: "all 120ms ease",
                  }}
                >
                  {item.label}
                </Box>
              );
            })}
          </Box>
          <Slider
            size="small"
            color="info"
            min={0}
            max={Number(duration.toFixed(2))}
            step={0.04}
            disabled={isBusy}
            value={range}
            onMouseDown={(e) => {
              const thumbEl = (e.target as HTMLElement | null)?.closest("[data-index]");
              const idx = thumbEl?.getAttribute("data-index");
              if (idx === "0") {
                setPreviewThumb("start");
                seekPreviewTo(range[0]);
              } else if (idx === "1") {
                setPreviewThumb("end");
                seekPreviewTo(range[1]);
              }
            }}
            onTouchStart={(e) => {
              const thumbEl = (e.target as HTMLElement | null)?.closest("[data-index]");
              const idx = thumbEl?.getAttribute("data-index");
              if (idx === "0") {
                setPreviewThumb("start");
                seekPreviewTo(range[0]);
              } else if (idx === "1") {
                setPreviewThumb("end");
                seekPreviewTo(range[1]);
              }
            }}
            onChange={(_e, v, activeThumb) => {
              if (Array.isArray(v) && v.length === 2 && v[1] - v[0] >= 0.1) {
                const next: [number, number] = [v[0], v[1]];
                setRange(next);
                const thumb: "start" | "end" = activeThumb === 0 ? "start" : "end";
                setPreviewThumb(thumb);
                seekPreviewTo(thumb === "start" ? next[0] : next[1]);
              }
            }}
            sx={{
              "& .MuiSlider-thumb[data-index='0']":
                previewThumb === "start"
                  ? {
                      width: 16,
                      height: 16,
                      boxShadow: "0 0 0 5px rgba(56, 189, 248, 0.28)",
                    }
                  : { opacity: 0.72 },
              "& .MuiSlider-thumb[data-index='1']":
                previewThumb === "end"
                  ? {
                      width: 16,
                      height: 16,
                      boxShadow: "0 0 0 5px rgba(56, 189, 248, 0.28)",
                    }
                  : { opacity: 0.72 },
            }}
          />
        </Box>

        <FormControlLabel
          control={
            <Checkbox
              size="small"
              checked={excludeAudio}
              disabled={isBusy}
              onChange={(e) => setExcludeAudio(e.target.checked)}
            />
          }
          label={<Typography variant="body2">Exclude audio (mute trimmed clip)</Typography>}
        />
      </DialogContent>
      <DialogActions sx={{ px: 2.5, pb: 2, flexWrap: "wrap", gap: 0.75 }}>
        <Button onClick={onClose} disabled={isBusy}>
          Cancel
        </Button>
        {mode === "continue" && onContinueWithoutTrim && (
          <Button
            variant="outlined"
            color="inherit"
            disabled={isBusy}
            onClick={() => void handleFrameOnly()}
          >
            Frame only
          </Button>
        )}
        <Button
          variant="contained"
          color="info"
          disabled={isBusy || range[1] - range[0] < 0.1}
          onClick={() => void handleConfirm()}
        >
          {busy
            ? "Trimming..."
            : capturing
              ? "Capturing..."
              : mode === "continue"
                ? "Trim & Continue"
                : "Save Trimmed Clip"}
        </Button>
      </DialogActions>
    </Dialog>
  );
};

export interface StitchClipsDialogProps {
  open: boolean;
  clipCount: number;
  clipSizes?: Array<{ width: number | null; height: number | null }>;
  busy: boolean;
  onClose: () => void;
  onConfirm: (opts: {
    transition: StitchTransitionMode;
    excludeAudio: boolean;
    trimDuplicateFrames: boolean;
  }) => void;
}

export const StitchClipsDialog: React.FC<StitchClipsDialogProps> = ({
  open,
  clipCount,
  clipSizes,
  busy,
  onClose,
  onConfirm,
}) => {
  const [transition, setTransition] = useState<StitchTransitionMode>("cut");
  const [excludeAudio, setExcludeAudio] = useState(false);
  const [trimDuplicateFrames, setTrimDuplicateFrames] = useState(true);

  const validSizes = (clipSizes ?? []).filter(
    (s): s is { width: number; height: number } =>
      typeof s.width === "number" && s.width > 0 && typeof s.height === "number" && s.height > 0,
  );
  const uniqueSizeLabels = Array.from(new Set(validSizes.map((s) => `${s.width}x${s.height}`)));
  const hasMixedSizes = uniqueSizeLabels.length > 1;
  const hasMixedAspects =
    validSizes.length > 1 &&
    validSizes.some((s) => {
      const r0 = validSizes[0].width / validSizes[0].height;
      const ri = s.width / s.height;
      return Math.abs(ri - r0) / Math.max(r0, ri) > 0.05;
    });
  const baseLabel = validSizes[0] ? `${validSizes[0].width}x${validSizes[0].height}` : null;

  return (
    <Dialog
      open={open}
      onClose={busy ? undefined : onClose}
      maxWidth="xs"
      fullWidth
      style={{ zIndex: 1620 }}
      sx={{ zIndex: 1620 }}
    >
      <DialogTitle sx={{ display: "flex", alignItems: "center", gap: 1, pb: 1 }}>
        <MovieIcon color="info" fontSize="small" />
        Stitch {clipCount} Clips
      </DialogTitle>
      <DialogContent sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
        <Typography variant="caption" color="text.secondary">
          Clips are joined in chronological order (oldest to newest).
        </Typography>

        {hasMixedSizes && baseLabel && (
          <Alert severity={hasMixedAspects ? "warning" : "info"} sx={{ py: 0.5, fontSize: "0.75rem" }}>
            {hasMixedAspects
              ? `Mixed aspect ratios (${uniqueSizeLabels.join(", ")}) — clips will be scaled and letterboxed to ${baseLabel}.`
              : `Mixed resolutions (${uniqueSizeLabels.join(", ")}) — clips will be resized to match ${baseLabel}.`}
          </Alert>
        )}

        <ToggleButtonGroup
          exclusive
          fullWidth
          size="small"
          disabled={busy}
          value={transition}
          onChange={(_e, next: StitchTransitionMode | null) => {
            if (next) setTransition(next);
          }}
        >
          <ToggleButton value="cut">Clean Cut</ToggleButton>
          <ToggleButton value="crossfade">200ms Crossfade</ToggleButton>
        </ToggleButtonGroup>

        <Typography variant="caption" color="text.secondary" sx={{ mt: -0.75, lineHeight: 1.35 }}>
          {transition === "cut"
            ? "Hard visual splice with a 30ms audio micro-fade at each seam (zero A/V drift, prevents pops)."
            : "Matched 200ms video dissolve + 200ms audio crossfade at each seam (stays in A/V sync)."}
        </Typography>

        {transition === "cut" && (
          <FormControlLabel
            control={
              <Checkbox
                size="small"
                checked={trimDuplicateFrames}
                disabled={busy}
                onChange={(e) => setTrimDuplicateFrames(e.target.checked)}
              />
            }
            label={
              <Typography variant="body2">
                Trim duplicate boundary frame (smooths continued clips)
              </Typography>
            }
          />
        )}

        <FormControlLabel
          control={
            <Checkbox
              size="small"
              checked={excludeAudio}
              disabled={busy}
              onChange={(e) => setExcludeAudio(e.target.checked)}
            />
          }
          label={<Typography variant="body2">Exclude audio (save silent video)</Typography>}
        />
      </DialogContent>
      <DialogActions sx={{ px: 2.5, pb: 2 }}>
        <Button onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          variant="contained"
          color="info"
          disabled={busy}
          onClick={() => onConfirm({ transition, excludeAudio, trimDuplicateFrames })}
        >
          {busy ? "Stitching..." : `Stitch ${clipCount} Clips`}
        </Button>
      </DialogActions>
    </Dialog>
  );
};
