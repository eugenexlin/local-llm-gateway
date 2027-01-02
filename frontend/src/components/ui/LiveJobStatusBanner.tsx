import React from "react";
import {
  Box,
  Button,
  Chip,
  LinearProgress,
  Paper,
  Typography,
} from "@mui/material";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import QueueIcon from "@mui/icons-material/Queue";
import ImageIcon from "@mui/icons-material/Image";
import MovieIcon from "@mui/icons-material/Movie";
import HourglassTopIcon from "@mui/icons-material/HourglassTop";
import CancelIcon from "@mui/icons-material/Cancel";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import { FlexJobStatusResponse } from "../../types/flexTelemetry";

export interface LiveJobStatusBannerProps {
  status: FlexJobStatusResponse | null;
  targetModel: string;
  active: boolean;
  hasFirstToken?: boolean;
  kind?: "chat" | "image" | "video";
  denoiseEtaSec?: number | null;
  denoiseSecPerStep?: number | null;
  needsHotSwap?: boolean;
  onCancel?: () => void;
  cancelling?: boolean;
}

const IMAGE_STAGES = [
  { key: "text", label: "Text Encode" },
  { key: "ref", label: "Ref Encode" },
  { key: "denoise", label: "Denoise" },
  { key: "vae", label: "VAE Decode" },
];

const VIDEO_STAGES = [
  { key: "text_encode", label: "Text Encode" },
  { key: "image_encode", label: "Keyframe Encode" },
  { key: "denoising", label: "AV Denoise" },
  { key: "video_decode", label: "Video VAE" },
  { key: "audio_decode", label: "Audio Vocoder" },
  { key: "muxing", label: "Mux MP4" },
];

function matchImageStageIndex(stage: string): number {
  const s = (stage || "").toLowerCase();
  if (s.includes("text")) return 0;
  if (s.includes("ref") || s.includes("image")) return 1;
  if (s.includes("denois") || s.includes("dit") || s.includes("step")) return 2;
  if (s.includes("vae") || s.includes("decod")) return 3;
  return -1;
}

function matchVideoStageIndex(stage: string): number {
  const s = (stage || "").toLowerCase();
  if (s.includes("text")) return 0;
  if (s.includes("image") || s.includes("keyframe")) return 1;
  if (s.includes("denois") || s.includes("dit") || s.includes("step")) return 2;
  if (s.includes("video")) return 3;
  if (s.includes("audio") || s.includes("vocod")) return 4;
  if (s.includes("mux") || s.includes("encod")) return 5;
  return -1;
}

interface ImageStageChip {
  key: string;
  label: string;
  progressPercent?: number;
  isCurrent: boolean;
  isDone: boolean;
}

/**
 * Resolve the per-pipeline stage chips shown under the image/video generation banner.
 * Prefers the server-supplied `stages[]` array (which includes labels +
 * per-stage %). Falls back to the legacy stage heuristics derived from
 * the current `stage` string when the new field is absent.
 */
function resolveMediaStageChips(
  imgProg: {
    stage?: string;
    stage_label?: string;
    stages?: {
      name?: string;
      key?: string;
      label: string;
      status?: string;
      progress_percent: number;
    }[];
  },
  isVideo: boolean,
): ImageStageChip[] {
  if (Array.isArray(imgProg.stages) && imgProg.stages.length > 0) {
    const activeKey = (imgProg.stage || "").toLowerCase();
    return imgProg.stages.map((s, idx) => {
      const rawKey = s.name || s.key || `stage_${idx}`;
      const key = rawKey.toLowerCase();
      const isCurrent =
        s.status === "running" ||
        (s.status !== "completed" &&
          (key === activeKey || (idx === imgProg.stages!.length - 1 && !activeKey)));
      const isDone =
        s.status === "completed" ||
        (!isCurrent &&
          typeof s.progress_percent === "number" &&
          s.progress_percent >= 99.5);
      return {
        key: rawKey,
        label: s.label || rawKey || `Stage ${idx + 1}`,
        progressPercent: s.progress_percent,
        isCurrent,
        isDone: !isCurrent && isDone,
      };
    });
  }

  const fallbackStages = isVideo ? VIDEO_STAGES : IMAGE_STAGES;
  const activeIdx = isVideo
    ? matchVideoStageIndex(imgProg.stage || "")
    : matchImageStageIndex(imgProg.stage || "");
  return fallbackStages.map((st, idx) => ({
    key: st.key,
    label: imgProg.stage_label && idx === activeIdx ? imgProg.stage_label : st.label,
    isCurrent: idx === activeIdx,
    isDone: activeIdx > -1 && idx < activeIdx,
  }));
}

function formatBytesToGb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.00 GB";
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatHotSwapPhase(phase?: string | null): string {
  switch ((phase || "").toLowerCase()) {
    case "unloading_previous":
      return "Unloading previous";
    case "parking_kv_cache":
      return "Parking KV cache";
    case "indexing_weights":
      return "Indexing weights";
    case "loading_text_encoder":
      return "Loading text encoder";
    case "loading_vae":
      return "Loading VAE";
    case "loading_video_vae":
      return "Loading video VAE";
    case "loading_audio_vae":
      return "Loading audio VAE & vocoder";
    case "loading_connectors":
      return "Loading text connectors";
    case "loading_patcher":
      return "Loading patcher";
    case "loading_vision_encoder":
      return "Loading vision encoder";
    case "loading_dit":
      return "Loading DiT";
    case "loading_backbone":
      return "Loading backbone";
    case "loading_weights":
    case "loading_target_weights":
      return "Loading weights";
    default:
      return phase ? phase.replace(/_/g, " ") : "Preparing model";
  }
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0s";
  if (sec < 60) return `${Math.ceil(sec)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.ceil(sec % 60);
  return `${m}m ${s}s`;
}

const LiveJobStatusBanner: React.FC<LiveJobStatusBannerProps> = ({
  status,
  targetModel,
  active,
  hasFirstToken = false,
  kind = "chat",
  denoiseEtaSec = null,
  denoiseSecPerStep = null,
  needsHotSwap = false,
  onCancel,
  cancelling = false,
}) => {
  // For chat, collapse once streaming tokens are actively flowing
  if (active && kind === "chat" && hasFirstToken) {
    return null;
  }

  // Idle pre-flight hot-swap notice
  if (!active) {
    if (!needsHotSwap || !status?.online || !status.activeModel) {
      return null;
    }

    return (
      <Paper
        variant="outlined"
        sx={{
          px: 1.5,
          py: 0.75,
          mb: 1,
          borderRadius: 2,
          display: "flex",
          alignItems: "center",
          gap: 1,
          bgcolor: "action.hover",
          borderColor: "divider",
        }}
      >
        <InfoOutlinedIcon
          sx={{ fontSize: 16, color: "warning.main", flexShrink: 0 }}
        />
        <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>
          Hot-swap notice: <strong>{status.instanceLabel}</strong> currently has{" "}
          <strong>{status.activeModel}</strong> loaded. Submitting with{" "}
          <strong>{targetModel}</strong> will swap models first (expect a brief
          warmup; active LLM KV caches stay parked in RAM).
        </Typography>
      </Paper>
    );
  }

  // Active request states (ordered by priority)
  const job = status?.job ?? null;
  const hotSwap = status?.hotSwap ?? null;
  const imgProg = status?.imageGeneration ?? null;
  const isCancelling = cancelling || job?.state === "cancelling";
  const isSwapping = Boolean(
    hotSwap?.in_progress || job?.state === "swapping",
  );
  const isQueued = Boolean(
    job?.state === "queued" ||
      (!job && (status?.aheadCount ?? 0) > 0 && !imgProg?.active),
  );
  const isVideo = kind === "video" || job?.kind === "video";
  const isMediaActive = Boolean(
    imgProg?.active &&
      (kind === "image" ||
        kind === "video" ||
        job?.kind === "image" ||
        job?.kind === "video"),
  );

  // If this model is not backed by a flex-rocm instance and we have no telemetry status, stay unobtrusive
  if (!status?.instanceId) {
    return null;
  }

  const cancelButton = onCancel ? (
    <Button
      size="small"
      variant="outlined"
      color="error"
      startIcon={<CancelIcon sx={{ fontSize: 15 }} />}
      disabled={isCancelling}
      onClick={onCancel}
      sx={{ minWidth: 0, py: 0.25, px: 1, fontSize: "0.72rem", flexShrink: 0 }}
    >
      {isCancelling ? "Cancelling..." : "Cancel"}
    </Button>
  ) : null;

  // 1. Cancelling
  if (isCancelling) {
    return (
      <Paper
        variant="outlined"
        sx={{
          p: 1.5,
          mb: 1,
          borderRadius: 2,
          borderColor: "error.main",
          bgcolor: "background.paper",
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 0.75 }}>
          <CancelIcon sx={{ fontSize: 18, color: "error.main" }} />
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            Cancelling task on {status.instanceLabel}...
          </Typography>
        </Box>
        <LinearProgress color="error" sx={{ height: 6, borderRadius: 3 }} />
      </Paper>
    );
  }

  // 2. Hot-Swapping
  if (isSwapping) {
    const pct = Math.min(100, Math.max(0, hotSwap?.progress_percent ?? 0));
    const hasTransferStarted =
      (hotSwap?.bytes_transferred ?? 0) > 0 || pct > 0;
    const hasDeterminate =
      Boolean(hotSwap?.in_progress) &&
      (hotSwap?.total_bytes ?? 0) > 0 &&
      hasTransferStarted;
    const phaseLabel = formatHotSwapPhase(hotSwap?.phase);
    const sourceLabel = hotSwap?.source_model || status.activeModel || "previous";
    const targetLabel = hotSwap?.target_model || targetModel;

    return (
      <Paper
        variant="outlined"
        sx={{
          p: 1.5,
          mb: 1,
          borderRadius: 2,
          borderColor: "warning.main",
          bgcolor: "background.paper",
        }}
      >
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1,
            mb: 0.75,
            flexWrap: "wrap",
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
            <SwapHorizIcon sx={{ fontSize: 18, color: "warning.main" }} />
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              Hot-swapping model: {sourceLabel} -&gt; {targetLabel}
            </Typography>
            {hotSwap?.phase && (
              <Chip
                size="small"
                label={phaseLabel}
                color="warning"
                variant="outlined"
                sx={{ height: 20, fontSize: "0.68rem" }}
              />
            )}
          </Box>
          {cancelButton}
        </Box>

        <LinearProgress
          variant={hasDeterminate ? "determinate" : "indeterminate"}
          value={hasDeterminate ? pct : undefined}
          color="warning"
          sx={{ height: 7, borderRadius: 4, mb: 0.75 }}
        />

        <Box
          sx={{
            display: "flex",
            justifyContent: "space-between",
            gap: 1,
            flexWrap: "wrap",
          }}
        >
          <Typography variant="caption" color="text.secondary">
            {hasDeterminate
              ? `${pct.toFixed(1)}% | ${formatBytesToGb(hotSwap!.bytes_transferred)} / ${formatBytesToGb(hotSwap!.total_bytes)}`
              : hotSwap?.total_bytes && hotSwap.total_bytes > 0
                ? `${phaseLabel} (${formatBytesToGb(hotSwap.total_bytes)})...`
                : `${phaseLabel}...`}
          </Typography>
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ fontFamily: "monospace" }}
          >
            {hotSwap?.in_progress
              ? `Elapsed ${formatDuration(hotSwap.elapsed_sec)}${hasDeterminate && hotSwap.estimated_remaining_sec > 0 ? ` | ETA ~${formatDuration(hotSwap.estimated_remaining_sec)}` : ""}`
              : ""}
          </Typography>
        </Box>
      </Paper>
    );
  }

  // 3. Queued behind other work
  if (isQueued) {
    const pos = job ? job.queue_pos + 1 : (status.queueLength || 1);
    const total = Math.max(pos, status.queueLength || pos);
    const ahead = job ? job.queue_pos : status.aheadCount;
    const waitSec = status.estimatedWaitSec;

    return (
      <Paper
        variant="outlined"
        sx={{
          p: 1.5,
          mb: 1,
          borderRadius: 2,
          borderColor: "info.main",
          bgcolor: "background.paper",
        }}
      >
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1,
            mb: 0.75,
            flexWrap: "wrap",
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <QueueIcon sx={{ fontSize: 18, color: "info.main" }} />
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              Queued at position #{pos} of {total}
            </Typography>
            {ahead > 0 && (
              <Chip
                size="small"
                label={`${ahead} task${ahead === 1 ? "" : "s"} ahead`}
                color="info"
                variant="outlined"
                sx={{ height: 20, fontSize: "0.68rem" }}
              />
            )}
          </Box>
          {cancelButton}
        </Box>

        <LinearProgress color="info" sx={{ height: 6, borderRadius: 3, mb: 0.75 }} />

        <Box
          sx={{
            display: "flex",
            justifyContent: "space-between",
            gap: 1,
            flexWrap: "wrap",
          }}
        >
          <Typography variant="caption" color="text.secondary">
            Waiting for {status.instanceLabel} ({targetModel})
          </Typography>
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ fontFamily: "monospace" }}
          >
            {job ? `Elapsed ${formatDuration(job.elapsed_sec)}` : ""}
            {waitSec > 0 ? `${job ? " | " : ""}Est. wait ~${formatDuration(waitSec)}` : ""}
          </Typography>
        </Box>
      </Paper>
    );
  }

  // 4. Active Image / Video Generation Pipeline
  if (isMediaActive && imgProg) {
    const hasSteps = imgProg.total_steps > 0;
    // Prefer the server-reported overall progress when available; otherwise
    // fall back to the legacy current_step / total_steps ratio.
    const serverPct =
      typeof imgProg.progress_percent === "number"
        ? Math.min(100, Math.max(0, imgProg.progress_percent))
        : null;
    const stepPct = hasSteps
      ? Math.min(100, Math.max(0, (imgProg.current_step / imgProg.total_steps) * 100))
      : 0;
    const primaryPct = serverPct ?? stepPct;
    const hasPrimaryProgress = serverPct !== null || hasSteps;
    const stageChips = resolveMediaStageChips(imgProg, isVideo);
    const currentChip = stageChips.find((chip) => chip.isCurrent);
    const stageLabel =
      imgProg.stage_label ||
      currentChip?.label ||
      imgProg.stage ||
      (isVideo ? "video pipeline" : "image pipeline");
    const accentColor = isVideo ? "info" : "secondary";

    return (
      <Paper
        variant="outlined"
        sx={{
          p: 1.5,
          mb: 1,
          borderRadius: 2,
          borderColor: `${accentColor}.main`,
          bgcolor: "background.paper",
        }}
      >
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1,
            mb: 1,
            flexWrap: "wrap",
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
            {isVideo ? (
              <MovieIcon sx={{ fontSize: 18, color: "info.main" }} />
            ) : (
              <ImageIcon sx={{ fontSize: 18, color: "secondary.main" }} />
            )}
            <Typography variant="body2" sx={{ fontWeight: 600 }}>
              {hasSteps && (!isVideo || (imgProg.stage || "").toLowerCase().includes("denois")) && !stageLabel.includes("(")
                ? `${stageLabel} (Step ${imgProg.current_step} / ${imgProg.total_steps})`
                : stageLabel}
            </Typography>
            {imgProg.width > 0 && imgProg.height > 0 && (
              <Chip
                size="small"
                label={`${imgProg.width}x${imgProg.height}`}
                variant="outlined"
                sx={{ height: 20, fontSize: "0.68rem", fontFamily: "monospace" }}
              />
            )}
          </Box>
          {cancelButton}
        </Box>

        <Box sx={{ display: "flex", gap: 0.75, flexWrap: "wrap", mb: 1 }}>
          {stageChips.map((sc) => (
            <Chip
              key={sc.key}
              size="small"
              label={sc.label}
              color={sc.isCurrent ? accentColor : sc.isDone ? "success" : "default"}
              variant={sc.isCurrent || sc.isDone ? "filled" : "outlined"}
              sx={{ height: 20, fontSize: "0.68rem" }}
            />
          ))}
        </Box>

        <LinearProgress
          variant={hasPrimaryProgress ? "determinate" : "indeterminate"}
          value={hasPrimaryProgress ? primaryPct : undefined}
          color={accentColor}
          sx={{ height: 8, borderRadius: 4, mb: 0.75 }}
        />

        <Box
          sx={{
            display: "flex",
            justifyContent: "space-between",
            gap: 1,
            flexWrap: "wrap",
          }}
        >
          <Typography variant="caption" color="text.secondary">
            {serverPct !== null
              ? `${primaryPct.toFixed(1)}% overall`
              : hasSteps
                ? `${stepPct.toFixed(1)}% complete`
                : `Stage: ${imgProg.stage || "running"}`}
            {typeof imgProg.stage_progress_percent === "number"
              ? ` | ${stageLabel} ${Math.round(imgProg.stage_progress_percent)}%`
              : ""}
          </Typography>
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ fontFamily: "monospace" }}
          >
            {typeof imgProg.estimated_remaining_sec === "number" &&
            imgProg.estimated_remaining_sec > 0
              ? `ETA ~${formatDuration(imgProg.estimated_remaining_sec)}`
              : denoiseEtaSec !== null && denoiseEtaSec > 0
                ? `ETA ~${formatDuration(denoiseEtaSec)}${denoiseSecPerStep ? ` (${denoiseSecPerStep.toFixed(2)}s/step)` : ""}`
                : job
                  ? `Elapsed ${formatDuration(job.elapsed_sec)}`
                  : ""}
          </Typography>
        </Box>
      </Paper>
    );
  }

  // 5. Prefill / waiting for first token or image pipeline start
  return (
    <Paper
      variant="outlined"
      sx={{
        p: 1.25,
        mb: 1,
        borderRadius: 2,
        borderColor: "primary.main",
        bgcolor: "background.paper",
      }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1,
          mb: 0.75,
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <HourglassTopIcon sx={{ fontSize: 17, color: "primary.main" }} />
          <Typography variant="body2" sx={{ fontWeight: 500 }}>
            {kind === "video"
              ? `Preparing video job on ${targetModel}...`
              : kind === "image"
                ? `Preparing image job on ${targetModel}...`
                : `Prefilling prompt on ${targetModel}...`}
          </Typography>
          {job && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ fontFamily: "monospace" }}
            >
              {job.elapsed_sec.toFixed(1)}s
            </Typography>
          )}
        </Box>
        {cancelButton}
      </Box>
      <LinearProgress sx={{ height: 5, borderRadius: 3 }} />
    </Paper>
  );
};

export default LiveJobStatusBanner;
