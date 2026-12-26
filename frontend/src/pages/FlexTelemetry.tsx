import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  FormControl,
  Grid,
  IconButton,
  InputLabel,
  LinearProgress,
  MenuItem,
  Select,
  Tooltip,
  Typography,
  keyframes,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import RefreshIcon from "@mui/icons-material/Refresh";
import DeleteSweepIcon from "@mui/icons-material/DeleteSweep";
import MemoryIcon from "@mui/icons-material/Memory";
import StorageIcon from "@mui/icons-material/Storage";
import SpeedIcon from "@mui/icons-material/Speed";
import LayersIcon from "@mui/icons-material/Layers";
import ViewModuleIcon from "@mui/icons-material/ViewModule";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import BoltIcon from "@mui/icons-material/Bolt";
import DnsIcon from "@mui/icons-material/Dns";
import QueueIcon from "@mui/icons-material/Queue";
import CancelIcon from "@mui/icons-material/Cancel";
import ImageIcon from "@mui/icons-material/Image";
import SaveAltIcon from "@mui/icons-material/SaveAlt";
import LockIcon from "@mui/icons-material/Lock";
import GpuIcon from "../components/icons/GpuIcon";
import RamIcon from "../components/icons/RamIcon";
import SparklineChart from "../components/charts/SparklineChart";
import FlexLoraDeploymentCard from "../components/flex/FlexLoraDeploymentCard";
import { MAX_SPARKLINE_POINTS } from "../utils/constants";
import { getGaugeColor } from "../utils/colors";
import {
  FlexHistoryPoint,
  FlexInstanceInfo,
  FlexTelemetrySnapshot,
  SanitizedOwnFlexJob,
} from "../types/flexTelemetry";

const spin = keyframes({
  "0%": { transform: "rotate(0deg)" },
  "100%": { transform: "rotate(360deg)" },
});

const POLL_INTERVAL_MS = 2000;

function formatMbToGb(mb: number): string {
  if (!Number.isFinite(mb) || mb <= 0) return "0.00 GB";
  if (mb < 1024) return `${mb.toFixed(0)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function formatBytesToGb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0.00 GB";
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return `${Math.round(tokens)}`;
}

function formatUptime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0s";
  const s = Math.floor(seconds);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function getServerStateChipProps(state: string | null | undefined): {
  label: string;
  color: "success" | "info" | "warning" | "secondary" | "default";
} {
  switch ((state || "").toLowerCase()) {
    case "idle":
      return { label: "Idle", color: "success" };
    case "generating":
      return { label: "Generating", color: "info" };
    case "swapping":
      return { label: "Swapping", color: "warning" };
    case "loading":
      return { label: "Loading", color: "secondary" };
    default:
      return { label: state || "Unknown", color: "default" };
  }
}

function getJobStateChipProps(state: string): {
  label: string;
  color: "info" | "warning" | "error" | "default";
} {
  switch (state.toLowerCase()) {
    case "running":
      return { label: "Running", color: "info" };
    case "swapping":
      return { label: "Swapping", color: "warning" };
    case "cancelling":
      return { label: "Cancelling", color: "error" };
    case "queued":
      return { label: "Queued", color: "default" };
    default:
      return { label: state, color: "default" };
  }
}

const IMAGE_STAGES = [
  { key: "encoding_text", label: "Text Encode" },
  { key: "encoding_ref", label: "Ref Encode" },
  { key: "denoising", label: "Denoise" },
  { key: "decoding_vae", label: "VAE Decode" },
];

function matchImageStageIndex(stage: string): number {
  const s = (stage || "").toLowerCase();
  if (s.includes("text")) return 0;
  if (s.includes("ref") || s.includes("image")) return 1;
  if (s.includes("denois") || s.includes("dit") || s.includes("step")) return 2;
  if (s.includes("vae") || s.includes("decod")) return 3;
  return -1;
}

interface SectionCardProps {
  title: string;
  subtitle?: string;
  icon: React.ReactNode;
  headerAction?: React.ReactNode;
  children: React.ReactNode;
}

const SectionCard: React.FC<SectionCardProps> = ({
  title,
  subtitle,
  icon,
  headerAction,
  children,
}) => (
  <Card
    sx={{
      height: "100%",
      bgcolor: "background.paper",
      boxShadow: "0 2px 4px rgba(0,0,0,0.05), 0 4px 12px rgba(0,0,0,0.05)",
    }}
  >
    <CardContent>
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          mb: 2,
          gap: 1,
          flexWrap: "wrap",
        }}
      >
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Box
            sx={{
              color: "primary.main",
              width: 36,
              height: 36,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {icon}
          </Box>
          <Box>
            <Typography
              variant="subtitle1"
              sx={{ fontWeight: 600, letterSpacing: 0.3, lineHeight: 1.2 }}
            >
              {title}
            </Typography>
            {subtitle && (
              <Typography variant="caption" color="text.secondary">
                {subtitle}
              </Typography>
            )}
          </Box>
        </Box>
        {headerAction}
      </Box>
      {children}
    </CardContent>
  </Card>
);

interface StackedSegment {
  label: string;
  value: number;
  color: string;
  displayValue: string;
}

const StackedBreakdownBar: React.FC<{
  total: number;
  segments: StackedSegment[];
  height?: number;
}> = ({ total, segments, height = 16 }) => {
  const safeTotal = total > 0 ? total : 1;
  return (
    <Box>
      <Box
        sx={{
          display: "flex",
          width: "100%",
          height,
          borderRadius: height / 2,
          overflow: "hidden",
          bgcolor: "action.hover",
          border: "1px solid",
          borderColor: "divider",
        }}
      >
        {segments.map((seg) => {
          const pct = Math.max(0, Math.min(100, (seg.value / safeTotal) * 100));
          if (pct <= 0) return null;
          return (
            <Tooltip
              key={seg.label}
              title={`${seg.label}: ${seg.displayValue} (${pct.toFixed(1)}%)`}
            >
              <Box
                sx={{
                  width: `${pct}%`,
                  bgcolor: seg.color,
                  transition: "width 0.3s ease",
                }}
              />
            </Tooltip>
          );
        })}
      </Box>
      <Box
        sx={{
          display: "flex",
          flexWrap: "wrap",
          gap: 2,
          mt: 1,
        }}
      >
        {segments.map((seg) => {
          const pct = total > 0 ? (seg.value / safeTotal) * 100 : 0;
          return (
            <Box
              key={seg.label}
              sx={{ display: "flex", alignItems: "center", gap: 0.75 }}
            >
              <Box
                sx={{
                  width: 10,
                  height: 10,
                  borderRadius: "2px",
                  bgcolor: seg.color,
                  border: "1px solid",
                  borderColor: "divider",
                  flexShrink: 0,
                }}
              />
              <Typography variant="caption" color="text.secondary">
                {seg.label}:{" "}
                <Box
                  component="span"
                  sx={{ fontWeight: 600, color: "text.primary" }}
                >
                  {seg.displayValue}
                </Box>{" "}
                ({pct.toFixed(1)}%)
              </Typography>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
};

const FlexTelemetry: React.FC = () => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));

  const [instances, setInstances] = useState<FlexInstanceInfo[]>([]);
  const [scannedEndpoints, setScannedEndpoints] = useState<number>(0);
  const [selectedId, setSelectedId] = useState<string>("");
  const [selectedInstance, setSelectedInstance] =
    useState<FlexInstanceInfo | null>(null);
  const [snapshot, setSnapshot] = useState<FlexTelemetrySnapshot | null>(null);
  const [loadingInstances, setLoadingInstances] = useState(true);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  // Purge KV cache dialog state
  const [purgeDialogOpen, setPurgeDialogOpen] = useState(false);
  const [purging, setPurging] = useState(false);
  const [purgeResult, setPurgeResult] = useState<{
    success: boolean;
    message: string;
  } | null>(null);

  // Per-job cancellation state
  const [cancellingJobId, setCancellingJobId] = useState<string | null>(null);
  const [jobActionAlert, setJobActionAlert] = useState<{
    severity: "success" | "error";
    message: string;
  } | null>(null);

  // Manual hot-swap dialog state
  const [switchTargetModel, setSwitchTargetModel] = useState<string | null>(
    null,
  );
  const [switchingModel, setSwitchingModel] = useState(false);
  const [switchResult, setSwitchResult] = useState<{
    success: boolean;
    message: string;
  } | null>(null);

  // Sparkline history buffers
  const vramPctHistoryRef = useRef<{ timestamp: number; value: number }[]>([]);
  const kvVramPctHistoryRef = useRef<{ timestamp: number; value: number }[]>(
    [],
  );
  const ramPctHistoryRef = useRef<{ timestamp: number; value: number }[]>([]);
  const decodeTpsHistoryRef = useRef<{ timestamp: number; value: number }[]>(
    [],
  );
  const lastHistoryTsRef = useRef<number>(0);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const isSyncingRef = useRef<boolean>(false);
  const [, forceHistoryRender] = useState(0);

  const pushHistoryPoints = useCallback(
    (points: FlexHistoryPoint[], reset: boolean) => {
      if (reset) {
        vramPctHistoryRef.current = [];
        kvVramPctHistoryRef.current = [];
        ramPctHistoryRef.current = [];
        decodeTpsHistoryRef.current = [];
        lastHistoryTsRef.current = 0;
      }

      const lastTs = lastHistoryTsRef.current;
      const incoming = reset
        ? points
        : points.filter((p) => p.timestamp_ms > lastTs);

      if (incoming.length === 0) {
        if (reset) forceHistoryRender((n) => n + 1);
        return;
      }

      for (const p of incoming) {
        const ts = p.timestamp_ms;
        vramPctHistoryRef.current.push({
          timestamp: ts,
          value: p.vram_usage_pct,
        });
        kvVramPctHistoryRef.current.push({
          timestamp: ts,
          value: p.kv_cache_vram_pct,
        });
        ramPctHistoryRef.current.push({
          timestamp: ts,
          value: p.ram_usage_pct,
        });
        decodeTpsHistoryRef.current.push({
          timestamp: ts,
          value: p.last_decode_tok_per_sec,
        });
      }

      if (vramPctHistoryRef.current.length > MAX_SPARKLINE_POINTS) {
        vramPctHistoryRef.current = vramPctHistoryRef.current.slice(
          -MAX_SPARKLINE_POINTS,
        );
      }
      if (kvVramPctHistoryRef.current.length > MAX_SPARKLINE_POINTS) {
        kvVramPctHistoryRef.current = kvVramPctHistoryRef.current.slice(
          -MAX_SPARKLINE_POINTS,
        );
      }
      if (ramPctHistoryRef.current.length > MAX_SPARKLINE_POINTS) {
        ramPctHistoryRef.current = ramPctHistoryRef.current.slice(
          -MAX_SPARKLINE_POINTS,
        );
      }
      if (decodeTpsHistoryRef.current.length > MAX_SPARKLINE_POINTS) {
        decodeTpsHistoryRef.current = decodeTpsHistoryRef.current.slice(
          -MAX_SPARKLINE_POINTS,
        );
      }

      lastHistoryTsRef.current = incoming[incoming.length - 1].timestamp_ms;
      forceHistoryRender((n) => n + 1);
    },
    [],
  );

  const fetchInstances = useCallback(async (forceRefresh = false) => {
    try {
      const url = forceRefresh
        ? "/api/flex-telemetry/instances?refresh=true"
        : "/api/flex-telemetry/instances";
      const response = await fetch(url, {
        credentials: "include",
        cache: "no-store",
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data: {
        instances: FlexInstanceInfo[];
        scannedEndpoints: number;
      } = await response.json();
      setInstances(data.instances || []);
      setScannedEndpoints(data.scannedEndpoints || 0);
      setSelectedId((prev) => {
        if (prev && data.instances.some((i) => i.id === prev)) return prev;
        return data.instances[0]?.id || "";
      });
      setError(null);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to discover flex-rocm-inference instances",
      );
    } finally {
      setLoadingInstances(false);
    }
  }, []);

  const fetchLatestAndDelta = useCallback(
    async (id: string, live = false) => {
      if (!id || isSyncingRef.current) return;
      try {
        const latestRes = await fetch(
          `/api/flex-telemetry/latest?id=${encodeURIComponent(id)}${live ? "&live=true" : ""}`,
          { credentials: "include", cache: "no-store" },
        );
        if (!latestRes.ok) {
          throw new Error(
            `Failed to fetch telemetry (HTTP ${latestRes.status})`,
          );
        }
        const payload: {
          instance: FlexInstanceInfo;
          snapshot: FlexTelemetrySnapshot | null;
        } = await latestRes.json();

        setSelectedInstance(payload.instance);
        setInstances((prev) =>
          prev.map((item) =>
            item.id === payload.instance.id ? payload.instance : item,
          ),
        );

        if (payload.snapshot) {
          setSnapshot(payload.snapshot);
          setLastUpdated(new Date());
          const s = payload.snapshot;
          pushHistoryPoints(
            [
              {
                timestamp_ms: s.timestamp_ms || Date.now(),
                vram_usage_pct: s.storage_tiers?.tier1_vram?.usage_percent ?? 0,
                vram_weights_mb: s.storage_tiers?.tier1_vram?.weights_mb ?? 0,
                vram_kv_mb: s.storage_tiers?.tier1_vram?.kv_cache_mb ?? 0,
                vram_used_mb: s.storage_tiers?.tier1_vram?.used_mb ?? 0,
                vram_total_mb: s.storage_tiers?.tier1_vram?.total_mb ?? 0,
                kv_cache_vram_pct: s.kv_cache_vram_pct ?? 0,
                kv_cache_ram_pct: s.kv_cache_ram_pct ?? 0,
                ram_usage_pct:
                  s.storage_tiers?.tier2_host_ram?.usage_percent ?? 0,
                active_slots: s.active_slots ?? 0,
                queued_requests: s.queue_and_concurrency?.queued_requests ?? 0,
                last_decode_tok_per_sec:
                  s.performance?.last_decode_tok_per_sec ?? 0,
                last_prefill_tok_per_sec:
                  s.performance?.last_prefill_tok_per_sec ?? 0,
                hot_expert_hit_rate:
                  s.hot_expert_cache?.session_hit_rate_percent ?? 0,
                mtp_acceptance_rate: s.performance?.mtp_acceptance_rate ?? 0,
              },
            ],
            false,
          );
        }
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Telemetry fetch failed");
      }
    },
    [pushHistoryPoints],
  );

  const stopPolling = useCallback(() => {
    if (intervalRef.current) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
  }, []);

  const startPolling = useCallback(
    (id: string) => {
      stopPolling();
      if (!id) return;
      intervalRef.current = setInterval(() => {
        fetchLatestAndDelta(id, false);
      }, POLL_INTERVAL_MS);
    },
    [fetchLatestAndDelta, stopPolling],
  );

  useEffect(() => {
    fetchInstances(false);
  }, [fetchInstances]);

  useEffect(() => {
    if (!selectedId) {
      stopPolling();
      setSnapshot(null);
      setSelectedInstance(null);
      return;
    }

    stopPolling();
    setLoadingSnapshot(true);
    pushHistoryPoints([], true);

    const loadInitial = async () => {
      try {
        const [historyRes, latestRes] = await Promise.all([
          fetch(
            `/api/flex-telemetry/history?id=${encodeURIComponent(selectedId)}`,
            { credentials: "include", cache: "no-store" },
          ),
          fetch(
            `/api/flex-telemetry/latest?id=${encodeURIComponent(selectedId)}&live=true`,
            { credentials: "include", cache: "no-store" },
          ),
        ]);

        if (historyRes.ok) {
          const hist: FlexHistoryPoint[] = await historyRes.json();
          pushHistoryPoints(hist, true);
        }

        if (latestRes.ok) {
          const payload: {
            instance: FlexInstanceInfo;
            snapshot: FlexTelemetrySnapshot | null;
          } = await latestRes.json();
          setSelectedInstance(payload.instance);
          setSnapshot(payload.snapshot);
          if (payload.snapshot) {
            setLastUpdated(new Date());
          }
        }
        setError(null);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to load telemetry",
        );
      } finally {
        setLoadingSnapshot(false);
        if (document.visibilityState === "visible") {
          startPolling(selectedId);
        }
      }
    };

    loadInitial();

    return () => {
      stopPolling();
    };
  }, [selectedId, pushHistoryPoints, startPolling, stopPolling]);

  const handleVisibilityChange = useCallback(async () => {
    if (document.visibilityState === "hidden") {
      stopPolling();
      return;
    }
    if (document.visibilityState !== "visible" || !selectedId) return;

    const now = Date.now();
    const lastSync = lastHistoryTsRef.current;
    const retentionMs = MAX_SPARKLINE_POINTS * POLL_INTERVAL_MS;

    isSyncingRef.current = true;
    try {
      if (lastSync === 0 || now - lastSync > retentionMs) {
        const res = await fetch(
          `/api/flex-telemetry/history?id=${encodeURIComponent(selectedId)}`,
          { credentials: "include", cache: "no-store" },
        );
        if (res.ok) {
          const hist: FlexHistoryPoint[] = await res.json();
          pushHistoryPoints(hist, true);
        }
      } else if (now - lastSync >= POLL_INTERVAL_MS * 2) {
        const res = await fetch(
          `/api/flex-telemetry/history?id=${encodeURIComponent(selectedId)}&since=${lastSync}`,
          { credentials: "include", cache: "no-store" },
        );
        if (res.ok) {
          const hist: FlexHistoryPoint[] = await res.json();
          pushHistoryPoints(hist, false);
        }
      }
      await fetchLatestAndDelta(selectedId, true);
    } catch {
      // ignore visibility sync failure; regular polling resumes
    } finally {
      isSyncingRef.current = false;
      startPolling(selectedId);
    }
  }, [
    fetchLatestAndDelta,
    pushHistoryPoints,
    selectedId,
    startPolling,
    stopPolling,
  ]);

  useEffect(() => {
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [handleVisibilityChange]);

  const handleManualRefresh = async () => {
    setRefreshing(true);
    try {
      await fetchInstances(true);
      if (selectedId) {
        await fetchLatestAndDelta(selectedId, true);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleCancelJob = async (job: SanitizedOwnFlexJob) => {
    if (!selectedId) return;
    setCancellingJobId(job.request_id);
    setJobActionAlert(null);
    try {
      const res = await fetch(
        `/api/flex-telemetry/jobs/${encodeURIComponent(job.request_id)}/cancel`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: selectedId }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setJobActionAlert({
          severity: "success",
          message: `Cancellation requested for ${job.model} (${job.kind}).`,
        });
        await fetchLatestAndDelta(selectedId, true);
      } else {
        const errMsg =
          data?.error?.message ||
          (typeof data?.error === "string" ? data.error : null) ||
          `Cancel failed (HTTP ${res.status})`;
        setJobActionAlert({ severity: "error", message: errMsg });
      }
    } catch (err) {
      setJobActionAlert({
        severity: "error",
        message: err instanceof Error ? err.message : "Cancel request failed",
      });
    } finally {
      setCancellingJobId(null);
    }
  };

  const handleConfirmSwitchModel = async () => {
    if (!selectedId || !switchTargetModel || switchingModel) return;
    const instanceId = selectedId;
    const targetModel = switchTargetModel;
    setSwitchingModel(true);
    setSwitchResult(null);
    // The confirmation dialog is only for approval. The swap runs in the
    // background and its progress is already exposed by the telemetry banner.
    setSwitchTargetModel(null);
    try {
      const res = await fetch("/api/flex-telemetry/switch-model", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: instanceId, model: targetModel }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setSwitchResult({
          success: true,
          message: `Hot-swap started for ${targetModel}. Follow progress in telemetry.`,
        });
        await fetchLatestAndDelta(instanceId, true);
      } else {
        const errMsg =
          data?.error?.message ||
          (typeof data?.error === "string" ? data.error : null) ||
          `Hot-swap failed (HTTP ${res.status})`;
        setSwitchResult({ success: false, message: errMsg });
      }
    } catch (err) {
      setSwitchResult({
        success: false,
        message: err instanceof Error ? err.message : "Hot-swap request failed",
      });
    } finally {
      setSwitchingModel(false);
    }
  };

  const handleCloseSwitchDialog = () => {
    setSwitchTargetModel(null);
    setSwitchResult(null);
  };

  const handleConfirmPurgeCache = async () => {
    if (!selectedId) return;
    setPurging(true);
    setPurgeResult(null);
    try {
      const response = await fetch("/api/flex-telemetry/purge-cache", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: selectedId, all: true }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok) {
        const freed =
          typeof data.freed_mb === "number" && data.freed_mb > 0
            ? ` (freed ${formatMbToGb(data.freed_mb)})`
            : "";
        setPurgeResult({
          success: true,
          message: `KV cache purged on ${selectedInstance?.label || selectedId}${freed}.`,
        });
        await fetchLatestAndDelta(selectedId, true);
      } else {
        const errMsg =
          data?.error?.message ||
          (typeof data?.error === "string" ? data.error : null) ||
          `Purge failed with HTTP ${response.status}`;
        setPurgeResult({ success: false, message: errMsg });
      }
    } catch (err) {
      setPurgeResult({
        success: false,
        message:
          err instanceof Error ? err.message : "Failed to reach backend",
      });
    } finally {
      setPurging(false);
    }
  };

  const handleClosePurgeDialog = () => {
    if (purging) return;
    setPurgeDialogOpen(false);
    setPurgeResult(null);
  };

  const maxDecodeTps = Math.max(
    10,
    ...decodeTpsHistoryRef.current.map((p) => p.value),
  );
  const decodeYMax = Math.ceil(maxDecodeTps / 10) * 10;

  const activeInstance =
    selectedInstance || instances.find((i) => i.id === selectedId) || null;
  const stateChip = getServerStateChipProps(snapshot?.server_state);
  const jobs = snapshot?.jobs || [];
  const ownJobs = jobs.filter((j): j is SanitizedOwnFlexJob => j.is_mine);
  const isImageActiveModel = snapshot?.active_model?.type === "image";
  const imgProg = snapshot?.image_generation;
  const showImageCard = Boolean(imgProg?.active || isImageActiveModel);

  return (
    <>
      {/* Header */}
      <Box
        sx={{
          display: "flex",
          flexDirection: isMobile ? "column" : "row",
          justifyContent: "space-between",
          alignItems: isMobile ? "stretch" : "flex-start",
          gap: 1.5,
          pb: 2,
        }}
      >
        <Box sx={{ textAlign: isMobile ? "center" : "start" }}>
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              justifyContent: isMobile ? "center" : "flex-start",
              gap: 1,
              flexWrap: "wrap",
            }}
          >
            <Typography variant="h5">Flex ROCm Telemetry</Typography>
            <Chip
              label="flex-rocm-inference /v1/telemetry"
              size="small"
              variant="outlined"
              color="primary"
              sx={{ fontFamily: "monospace", fontSize: "0.7rem" }}
            />
          </Box>
          <Typography variant="caption" color="text.secondary">
            Polls the flex-rocm-inference telemetry endpoint directly.
            Auto-discovered from SERVERS; non-flex backends (llama.cpp, vLLM)
            are skipped.
          </Typography>
        </Box>

        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: isMobile ? "center" : "flex-end",
            gap: 1,
            flexWrap: "wrap",
          }}
        >
          {lastUpdated && (
            <Typography variant="caption" color="text.secondary">
              Updated {lastUpdated.toLocaleTimeString()}
            </Typography>
          )}
          <Tooltip title="Rescan SERVERS and refresh telemetry">
            <IconButton
              size="small"
              onClick={handleManualRefresh}
              disabled={refreshing}
            >
              <RefreshIcon
                fontSize="small"
                sx={{
                  animation: refreshing
                    ? `${spin} 1s linear infinite`
                    : "none",
                }}
              />
            </IconButton>
          </Tooltip>
          {activeInstance && (
            <Button
              variant="contained"
              color="error"
              size="small"
              startIcon={<DeleteSweepIcon />}
              onClick={() => {
                setPurgeResult(null);
                setPurgeDialogOpen(true);
              }}
              disabled={!activeInstance.online}
            >
              Purge KV Cache
            </Button>
          )}
        </Box>
      </Box>

      {/* Instance Selector Row */}
      {instances.length > 0 && (
        <Box
          sx={{
            mb: 2,
            display: "flex",
            alignItems: "center",
            gap: 2,
            flexWrap: "wrap",
          }}
        >
          <FormControl size="small" sx={{ minWidth: 260 }}>
            <InputLabel>Flex ROCm Instance</InputLabel>
            <Select
              value={selectedId}
              label="Flex ROCm Instance"
              onChange={(e) => setSelectedId(e.target.value)}
              renderValue={(val) => {
                const inst = instances.find((i) => i.id === val);
                if (!inst) return val;
                return (
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                    <Box
                      sx={{
                        width: 8,
                        height: 8,
                        borderRadius: "50%",
                        bgcolor: inst.online ? "#4caf50" : "#f44336",
                      }}
                    />
                    <Typography variant="body2" sx={{ fontWeight: 500 }}>
                      {inst.label}
                    </Typography>
                  </Box>
                );
              }}
            >
              {instances.map((inst) => (
                <MenuItem key={inst.id} value={inst.id}>
                  <Box
                    sx={{
                      display: "flex",
                      alignItems: "center",
                      gap: 1,
                      width: "100%",
                    }}
                  >
                    <Box
                      sx={{
                        width: 8,
                        height: 8,
                        borderRadius: "50%",
                        bgcolor: inst.online ? "#4caf50" : "#f44336",
                        flexShrink: 0,
                      }}
                    />
                    <Box sx={{ minWidth: 0, flex: 1 }}>
                      <Typography variant="body2" noWrap>
                        {inst.label}
                      </Typography>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        sx={{ fontFamily: "monospace", display: "block" }}
                        noWrap
                      >
                        {inst.telemetryUrl}
                      </Typography>
                    </Box>
                    {inst.models.length > 0 && (
                      <Chip
                        label={`${inst.models.length} model${inst.models.length === 1 ? "" : "s"}`}
                        size="small"
                        sx={{ fontSize: "0.65rem", height: 20 }}
                      />
                    )}
                  </Box>
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          {activeInstance && (
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 1,
                flexWrap: "wrap",
              }}
            >
              <Chip
                size="small"
                label={activeInstance.online ? stateChip.label : "Offline"}
                color={activeInstance.online ? stateChip.color : "error"}
                sx={{ fontWeight: 600 }}
              />
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ fontFamily: "monospace" }}
              >
                {activeInstance.telemetryUrl}
              </Typography>
            </Box>
          )}
        </Box>
      )}

      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}

      {switchResult && (
        <Alert
          severity={switchResult.success ? "info" : "error"}
          onClose={() => setSwitchResult(null)}
          sx={{ mb: 2 }}
        >
          {switchResult.message}
        </Alert>
      )}

      {loadingInstances && (
        <Box sx={{ display: "flex", justifyContent: "center", py: 6 }}>
          <CircularProgress />
        </Box>
      )}

      {!loadingInstances && instances.length === 0 && (
        <Card
          sx={{
            bgcolor: "background.paper",
            boxShadow:
              "0 2px 4px rgba(0,0,0,0.05), 0 4px 12px rgba(0,0,0,0.05)",
          }}
        >
          <CardContent sx={{ py: 4, textAlign: "center" }}>
            <DnsIcon sx={{ fontSize: 44, color: "text.disabled", mb: 1 }} />
            <Typography variant="h6" sx={{ mb: 1 }}>
              No flex-rocm-inference instances detected
            </Typography>
            <Typography
              variant="body2"
              color="text.secondary"
              sx={{ maxWidth: 560, mx: "auto", mb: 2 }}
            >
              Scanned {scannedEndpoints} unique upstream URL
              {scannedEndpoints === 1 ? "" : "s"} from SERVERS. This page only
              polls endpoints that identify as{" "}
              <Box component="code" sx={{ fontFamily: "monospace" }}>
                flex-rocm-inference
              </Box>{" "}
              or respond with a valid{" "}
              <Box component="code" sx={{ fontFamily: "monospace" }}>
                GET /v1/telemetry
              </Box>{" "}
              payload. Standard llama.cpp and vLLM backends are not compatible.
            </Typography>
            <Button
              variant="outlined"
              startIcon={<RefreshIcon />}
              onClick={handleManualRefresh}
              disabled={refreshing}
            >
              {refreshing ? "Scanning..." : "Scan SERVERS Again"}
            </Button>
          </CardContent>
        </Card>
      )}

      {activeInstance && !activeInstance.online && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          Instance <strong>{activeInstance.label}</strong> is currently
          unreachable
          {activeInstance.lastError ? `: ${activeInstance.lastError}` : "."}
          {snapshot ? " Showing last cached snapshot." : ""}
        </Alert>
      )}

      {!loadingInstances && selectedId && loadingSnapshot && !snapshot && (
        <Box sx={{ display: "flex", justifyContent: "center", py: 6 }}>
          <CircularProgress />
        </Box>
      )}

      {/* Main Telemetry Grid */}
      {snapshot && (
        <>
          {/* Hot-Swap Banner */}
          {snapshot.hot_swap?.in_progress && (() => {
            const hs = snapshot.hot_swap;
            const pct = Math.min(100, Math.max(0, hs.progress_percent));
            const hasDeterminate =
              hs.total_bytes > 0 && (hs.bytes_transferred > 0 || pct > 0);
            const phaseLabel = (hs.phase || "preparing").replace(/_/g, " ");
            return (
              <Alert severity="info" icon={<SwapHorizIcon />} sx={{ mb: 2 }}>
                <Box sx={{ width: "100%" }}>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>
                    Hot-Swap In Progress:{" "}
                    {hs.source_model || "none"} -&gt;{" "}
                    {hs.target_model} ({phaseLabel})
                  </Typography>
                  <LinearProgress
                    variant={hasDeterminate ? "determinate" : "indeterminate"}
                    value={hasDeterminate ? pct : undefined}
                    sx={{ my: 1, height: 8, borderRadius: 4 }}
                  />
                  <Typography variant="caption" color="text.secondary">
                    {hasDeterminate
                      ? `${pct.toFixed(1)}% | ${formatBytesToGb(hs.bytes_transferred)} / ${formatBytesToGb(hs.total_bytes)} | Elapsed ${hs.elapsed_sec.toFixed(1)}s${hs.estimated_remaining_sec > 0 ? ` | ETA ${hs.estimated_remaining_sec.toFixed(1)}s` : ""}`
                      : `${phaseLabel}${hs.total_bytes > 0 ? ` (${formatBytesToGb(hs.total_bytes)})` : ""} | Elapsed ${hs.elapsed_sec.toFixed(1)}s`}
                  </Typography>
                </Box>
              </Alert>
            );
          })()}

          {/* SSD Spill Warning */}
          {(snapshot.spilling_to_ssd ||
            snapshot.storage_tiers?.tier3_ssd?.spilling) && (
            <Alert severity="warning" sx={{ mb: 2 }}>
              KV cache is spilling to Tier 3 SSD (
              {formatMbToGb(snapshot.storage_tiers.tier3_ssd.cache_used_mb)} on{" "}
              <Box component="code" sx={{ fontFamily: "monospace" }}>
                {snapshot.storage_tiers.tier3_ssd.storage_path}
              </Box>
              ). Consider purging stale sessions or using Purge KV Cache if
              latency degrades.
            </Alert>
          )}

          <Grid container spacing={2}>
            {/* Active Model & Runtime */}
            <Grid size={{ xs: 12 }}>
              <SectionCard
                title="Active Model & Runtime"
                subtitle={
                  activeInstance
                    ? `Gateway models routed here: ${activeInstance.models.join(", ")}`
                    : undefined
                }
                icon={<LayersIcon />}
                headerAction={
                  <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                    <Chip
                      label={isImageActiveModel ? "Image (FLUX.2)" : "Chat LLM"}
                      size="small"
                      color={isImageActiveModel ? "secondary" : "primary"}
                    />
                    <Chip
                      label={`Uptime ${formatUptime(snapshot.uptime_sec)}`}
                      size="small"
                      variant="outlined"
                    />
                    {snapshot.active_model.architecture && (
                      <Chip
                        label={snapshot.active_model.architecture}
                        size="small"
                        color="primary"
                        variant="outlined"
                      />
                    )}
                    {!isImageActiveModel &&
                      snapshot.active_model.kv_cache_dtype && (
                        <Chip
                          label={`KV: ${snapshot.active_model.kv_cache_dtype}`}
                          size="small"
                          variant="outlined"
                        />
                      )}
                    {!isImageActiveModel && (
                      <>
                        <Chip
                          label={
                            snapshot.active_model.mtp_enabled
                              ? "MTP Enabled"
                              : snapshot.active_model.mtp_supported
                                ? "MTP Supported (Off)"
                                : "MTP Off"
                          }
                          size="small"
                          color={
                            snapshot.active_model.mtp_enabled
                              ? "success"
                              : "default"
                          }
                          variant="outlined"
                        />
                        <Chip
                          label={
                            snapshot.active_model.continuous_batching
                              ? "Continuous Batching"
                              : "Single-Stream"
                          }
                          size="small"
                          color={
                            snapshot.active_model.continuous_batching
                              ? "info"
                              : "default"
                          }
                          variant="outlined"
                        />
                      </>
                    )}
                  </Box>
                }
              >
                <Grid container spacing={2} alignItems="center">
                  <Grid size={{ xs: 12, md: 6 }}>
                    <Typography
                      variant="h6"
                      sx={{ fontWeight: 600, wordBreak: "break-word" }}
                    >
                      {snapshot.active_model.id || "No active model loaded"}
                    </Typography>
                    {isImageActiveModel ? (
                      <Box
                        sx={{
                          display: "flex",
                          gap: 2,
                          flexWrap: "wrap",
                          mt: 1,
                        }}
                      >
                        <Typography variant="body2" color="text.secondary">
                          DiT Blocks:{" "}
                          <Box
                            component="span"
                            sx={{ fontWeight: 600, color: "text.primary" }}
                          >
                            {snapshot.active_model.total_layers}
                          </Box>
                        </Typography>
                        <Typography variant="body2" color="text.secondary">
                          Resident Weights:{" "}
                          <Box
                            component="span"
                            sx={{ fontWeight: 600, color: "text.primary" }}
                          >
                            {formatMbToGb(
                              snapshot.active_model.vram_weights_mb,
                            )}
                          </Box>
                        </Typography>
                      </Box>
                    ) : (
                      <Box
                        sx={{
                          display: "flex",
                          gap: 2,
                          flexWrap: "wrap",
                          mt: 1,
                        }}
                      >
                        <Typography variant="body2" color="text.secondary">
                          Max Context:{" "}
                          <Box
                            component="span"
                            sx={{ fontWeight: 600, color: "text.primary" }}
                          >
                            {formatTokens(snapshot.active_model.max_seq_len)}
                          </Box>
                        </Typography>
                        <Typography variant="body2" color="text.secondary">
                          Cached Context:{" "}
                          <Box
                            component="span"
                            sx={{ fontWeight: 600, color: "text.primary" }}
                          >
                            {formatTokens(
                              snapshot.active_model.cached_context_tokens,
                            )}{" "}
                            tok
                          </Box>
                        </Typography>
                        {snapshot.active_model.sliding_window > 0 && (
                          <Typography variant="body2" color="text.secondary">
                            Sliding Window:{" "}
                            <Box
                              component="span"
                              sx={{ fontWeight: 600, color: "text.primary" }}
                            >
                              {formatTokens(
                                snapshot.active_model.sliding_window,
                              )}
                            </Box>
                          </Typography>
                        )}
                      </Box>
                    )}
                  </Grid>

                  <Grid size={{ xs: 12, md: 6 }}>
                    <Box
                      sx={{
                        display: "flex",
                        justifyContent: "space-between",
                        mb: 0.5,
                      }}
                    >
                      <Typography variant="body2" sx={{ fontWeight: 500 }}>
                        {isImageActiveModel
                          ? "Diffusion Transformer Residency"
                          : "Layer Placement"}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        {isImageActiveModel
                          ? `${snapshot.active_model.total_layers} blocks resident in VRAM`
                          : `${snapshot.active_model.vram_layers} VRAM / ${snapshot.active_model.ram_layers} RAM (${snapshot.active_model.total_layers} total)`}
                      </Typography>
                    </Box>
                    <StackedBreakdownBar
                      total={Math.max(1, snapshot.active_model.total_layers)}
                      height={12}
                      segments={
                        isImageActiveModel
                          ? [
                              {
                                label: "VRAM DiT Blocks",
                                value: snapshot.active_model.total_layers,
                                color: "#7b1fa2",
                                displayValue: `${snapshot.active_model.total_layers}`,
                              },
                            ]
                          : [
                              {
                                label: "VRAM Layers",
                                value: snapshot.active_model.vram_layers,
                                color: "#1976d2",
                                displayValue: `${snapshot.active_model.vram_layers}`,
                              },
                              {
                                label: "Host RAM Layers",
                                value: snapshot.active_model.ram_layers,
                                color: "#f57c00",
                                displayValue: `${snapshot.active_model.ram_layers}`,
                              },
                            ]
                      }
                    />
                  </Grid>
                </Grid>
              </SectionCard>
            </Grid>

            {/* Live Image Generation / Denoise Progress Card */}
            {showImageCard && imgProg && (
              <Grid size={{ xs: 12 }}>
                <SectionCard
                  title="Image Generation Pipeline (FLUX.2)"
                  subtitle={
                    imgProg.active
                      ? `Stage: ${imgProg.stage || "running"}`
                      : "Loaded and ready for /v1/images/generations and /v1/images/edits"
                  }
                  icon={<ImageIcon />}
                  headerAction={
                    <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                      <Chip
                        size="small"
                        label={imgProg.active ? "Generating" : "Idle"}
                        color={imgProg.active ? "info" : "success"}
                      />
                      {imgProg.width > 0 && imgProg.height > 0 && (
                        <Chip
                          size="small"
                          variant="outlined"
                          label={`${imgProg.width} x ${imgProg.height}`}
                          sx={{ fontFamily: "monospace" }}
                        />
                      )}
                    </Box>
                  }
                >
                  {imgProg.active ? (
                    <Box
                      sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}
                    >
                      {/* Stage chips */}
                      <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                        {(() => {
                          const activeStageIdx = matchImageStageIndex(
                            imgProg.stage,
                          );
                          return IMAGE_STAGES.map((st, idx) => {
                            const isCurrent = idx === activeStageIdx;
                            const isCompleted =
                              activeStageIdx > -1 && idx < activeStageIdx;
                            return (
                              <Chip
                                key={st.key}
                                size="small"
                                label={st.label}
                                color={
                                  isCurrent
                                    ? "primary"
                                    : isCompleted
                                      ? "success"
                                      : "default"
                                }
                                variant={
                                  isCurrent || isCompleted
                                    ? "filled"
                                    : "outlined"
                                }
                              />
                            );
                          });
                        })()}
                      </Box>

                      {/* Denoise progress bar */}
                      {imgProg.total_steps > 0 ? (
                        <Box>
                          <Box
                            sx={{
                              display: "flex",
                              justifyContent: "space-between",
                              mb: 0.5,
                            }}
                          >
                            <Typography variant="body2" sx={{ fontWeight: 500 }}>
                              Denoising Step {imgProg.current_step} /{" "}
                              {imgProg.total_steps}
                            </Typography>
                            <Typography
                              variant="caption"
                              sx={{ fontWeight: 600 }}
                            >
                              {(
                                (imgProg.current_step / imgProg.total_steps) *
                                100
                              ).toFixed(1)}
                              %
                            </Typography>
                          </Box>
                          <LinearProgress
                            variant="determinate"
                            value={Math.min(
                              100,
                              Math.max(
                                0,
                                (imgProg.current_step / imgProg.total_steps) *
                                  100,
                              ),
                            )}
                            sx={{ height: 10, borderRadius: 5 }}
                          />
                        </Box>
                      ) : (
                        <Box>
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            sx={{ display: "block", mb: 0.5 }}
                          >
                            Running stage: {imgProg.stage || "preparing"}...
                          </Typography>
                          <LinearProgress sx={{ height: 8, borderRadius: 4 }} />
                        </Box>
                      )}
                    </Box>
                  ) : (
                    <Typography variant="body2" color="text.secondary">
                      FLUX.2 image model is resident in VRAM with no active
                      generation job. Any parked LLM KV caches remain preserved
                      in Host RAM / SSD for fast swap-back.
                    </Typography>
                  )}
                </SectionCard>
              </Grid>
            )}

            {/* Privacy-Safe Task Queue Card */}
            <Grid size={{ xs: 12 }}>
              <SectionCard
                title="Task Queue & Your Jobs"
                subtitle="Privacy-filtered FIFO queue — only tasks under your account and API keys show details"
                icon={<QueueIcon />}
                headerAction={
                  <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                    <Chip
                      size="small"
                      label={`Queue: ${jobs.length}`}
                      color={jobs.length > 0 ? "info" : "default"}
                      variant="outlined"
                    />
                    <Chip
                      size="small"
                      label={`Yours: ${ownJobs.length}`}
                      color={ownJobs.length > 0 ? "primary" : "default"}
                    />
                    {snapshot.queue_and_concurrency.estimated_wait_sec > 0 && (
                      <Chip
                        size="small"
                        variant="outlined"
                        label={`Est. Wait: ${snapshot.queue_and_concurrency.estimated_wait_sec.toFixed(1)}s`}
                      />
                    )}
                  </Box>
                }
              >
                {jobActionAlert && (
                  <Alert
                    severity={jobActionAlert.severity}
                    onClose={() => setJobActionAlert(null)}
                    sx={{ mb: 1.5 }}
                  >
                    {jobActionAlert.message}
                  </Alert>
                )}

                {jobs.length === 0 ? (
                  <Typography variant="body2" color="text.secondary">
                    No active or queued jobs on this instance.
                  </Typography>
                ) : (
                  <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
                    {ownJobs.length > 0 && (
                      <Typography
                        variant="caption"
                        color="primary.main"
                        sx={{ fontWeight: 600 }}
                      >
                        Your earliest task is at position #
                        {ownJobs[0].queue_pos + 1} of {jobs.length}
                        {ownJobs[0].queue_pos > 0
                          ? ` (${ownJobs[0].queue_pos} task${ownJobs[0].queue_pos === 1 ? "" : "s"} ahead)`
                          : " (front of queue)"}
                      </Typography>
                    )}

                    {jobs.map((job) => {
                      if (!job.is_mine) {
                        return (
                          <Box
                            key={`other-${job.queue_pos}`}
                            sx={{
                              p: 1.25,
                              borderRadius: 1,
                              bgcolor: "action.hover",
                              border: "1px dashed",
                              borderColor: "divider",
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 1,
                            }}
                          >
                            <Box
                              sx={{
                                display: "flex",
                                alignItems: "center",
                                gap: 1,
                              }}
                            >
                              <Chip
                                size="small"
                                label={`#${job.queue_pos + 1}`}
                                sx={{
                                  height: 22,
                                  fontFamily: "monospace",
                                  fontWeight: 600,
                                }}
                              />
                              <LockIcon
                                sx={{ fontSize: 15, color: "text.disabled" }}
                              />
                              <Typography
                                variant="body2"
                                color="text.secondary"
                              >
                                Occupied queue slot (another request)
                              </Typography>
                            </Box>
                            <Chip
                              size="small"
                              label="Busy"
                              variant="outlined"
                              sx={{ height: 20, fontSize: "0.68rem" }}
                            />
                          </Box>
                        );
                      }

                      const stProps = getJobStateChipProps(job.state);
                      const isCancelling =
                        cancellingJobId === job.request_id ||
                        !job.cancellable;

                      return (
                        <Box
                          key={job.request_id}
                          sx={{
                            p: 1.5,
                            borderRadius: 1,
                            bgcolor: "action.selected",
                            border: "1px solid",
                            borderColor: "primary.main",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 1.5,
                            flexWrap: "wrap",
                          }}
                        >
                          <Box
                            sx={{
                              display: "flex",
                              alignItems: "center",
                              gap: 1,
                              flexWrap: "wrap",
                              minWidth: 0,
                              flex: 1,
                            }}
                          >
                            <Chip
                              size="small"
                              color="primary"
                              label={`#${job.queue_pos + 1}`}
                              sx={{
                                height: 22,
                                fontFamily: "monospace",
                                fontWeight: 700,
                              }}
                            />
                            <Chip
                              size="small"
                              label={stProps.label}
                              color={stProps.color}
                              sx={{ height: 22, fontWeight: 600 }}
                            />
                            <Chip
                              size="small"
                              variant="outlined"
                              label={job.kind === "image" ? "Image" : "Chat"}
                              sx={{ height: 22 }}
                            />
                            <Typography
                              variant="body2"
                              sx={{ fontWeight: 600 }}
                              noWrap
                            >
                              {job.model}
                            </Typography>
                            {job.api_key_name && (
                              <Chip
                                size="small"
                                variant="outlined"
                                label={`Key: ${job.api_key_name}`}
                                sx={{ height: 20, fontSize: "0.68rem" }}
                              />
                            )}
                            <Chip
                              size="small"
                              variant="outlined"
                              label={job.source === "web" ? "Web UI" : "API"}
                              sx={{ height: 20, fontSize: "0.68rem" }}
                            />
                          </Box>

                          <Box
                            sx={{
                              display: "flex",
                              alignItems: "center",
                              gap: 1.5,
                            }}
                          >
                            <Typography
                              variant="caption"
                              color="text.secondary"
                              sx={{ fontFamily: "monospace" }}
                            >
                              {job.elapsed_sec.toFixed(1)}s
                            </Typography>
                            <Button
                              size="small"
                              variant="outlined"
                              color="error"
                              startIcon={<CancelIcon fontSize="small" />}
                              disabled={isCancelling}
                              onClick={() => handleCancelJob(job)}
                            >
                              {isCancelling ? "Cancelling..." : "Cancel"}
                            </Button>
                          </Box>
                        </Box>
                      );
                    })}
                  </Box>
                )}
              </SectionCard>
            </Grid>

            {/* Tier 1 VRAM Breakdown & Per-GPU Grid */}
            <Grid size={{ xs: 12 }}>
              <SectionCard
                title="Tier 1: VRAM Allocation"
                subtitle={`${snapshot.storage_tiers.tier1_vram.device_count}x ${snapshot.storage_tiers.tier1_vram.device}`}
                icon={<GpuIcon />}
                headerAction={
                  <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                    <Typography
                      variant="h6"
                      sx={{
                        fontWeight: 700,
                        color: getGaugeColor(
                          snapshot.storage_tiers.tier1_vram.usage_percent,
                        ),
                      }}
                    >
                      {snapshot.storage_tiers.tier1_vram.usage_percent.toFixed(
                        1,
                      )}
                      %
                    </Typography>
                    <Typography variant="body2" color="text.secondary">
                      {formatMbToGb(snapshot.storage_tiers.tier1_vram.used_mb)}{" "}
                      /{" "}
                      {formatMbToGb(snapshot.storage_tiers.tier1_vram.total_mb)}
                    </Typography>
                  </Box>
                }
              >
                <StackedBreakdownBar
                  total={snapshot.storage_tiers.tier1_vram.total_mb}
                  height={18}
                  segments={[
                    {
                      label: "Weights",
                      value: snapshot.storage_tiers.tier1_vram.weights_mb,
                      color: "#1976d2",
                      displayValue: formatMbToGb(
                        snapshot.storage_tiers.tier1_vram.weights_mb,
                      ),
                    },
                    {
                      label: "KV Cache",
                      value: snapshot.storage_tiers.tier1_vram.kv_cache_mb,
                      color: "#7b1fa2",
                      displayValue: formatMbToGb(
                        snapshot.storage_tiers.tier1_vram.kv_cache_mb,
                      ),
                    },
                    {
                      label: "OS / WDDM",
                      value: snapshot.storage_tiers.tier1_vram.wddm_os_mb,
                      color: "#f57c00",
                      displayValue: formatMbToGb(
                        snapshot.storage_tiers.tier1_vram.wddm_os_mb,
                      ),
                    },
                    {
                      label: "True Free",
                      value: snapshot.storage_tiers.tier1_vram.true_free_mb,
                      color: "rgba(158, 158, 158, 0.25)",
                      displayValue: formatMbToGb(
                        snapshot.storage_tiers.tier1_vram.true_free_mb,
                      ),
                    },
                  ]}
                />

                <Grid container spacing={2} sx={{ mt: 1.5 }}>
                  <Grid size={{ xs: 12, md: 6 }}>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ display: "block", mb: 0.5 }}
                    >
                      Total VRAM Usage History (%)
                    </Typography>
                    <SparklineChart
                      data={vramPctHistoryRef.current}
                      height={70}
                      yDomain={[0, 100]}
                      valueFormatter={(v) => `${v.toFixed(1)}%`}
                    />
                  </Grid>
                  <Grid size={{ xs: 12, md: 6 }}>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ display: "block", mb: 0.5 }}
                    >
                      KV Cache VRAM Occupancy History (%)
                    </Typography>
                    <SparklineChart
                      data={kvVramPctHistoryRef.current}
                      height={70}
                      yDomain={[0, 100]}
                      valueFormatter={(v) => `${v.toFixed(1)}%`}
                    />
                  </Grid>
                </Grid>

                {snapshot.storage_tiers.tier1_vram.gpus &&
                  snapshot.storage_tiers.tier1_vram.gpus.length > 0 && (
                    <>
                      <Divider sx={{ my: 2 }} />
                      <Typography
                        variant="subtitle2"
                        sx={{ fontWeight: 600, mb: 1.5 }}
                      >
                        Per-GPU VRAM (
                        {snapshot.storage_tiers.tier1_vram.gpus.length} device
                        {snapshot.storage_tiers.tier1_vram.gpus.length === 1
                          ? ""
                          : "s"}
                        )
                      </Typography>
                      <Grid container spacing={1.5}>
                        {snapshot.storage_tiers.tier1_vram.gpus.map((gpu) => {
                          const barColor = getGaugeColor(gpu.usage_percent);
                          return (
                            <Grid
                              key={gpu.index}
                              size={{
                                xs: 12,
                                sm: 6,
                                lg:
                                  snapshot.storage_tiers.tier1_vram.gpus
                                    .length >= 4
                                    ? 3
                                    : 6,
                              }}
                            >
                              <Box
                                sx={{
                                  p: 1.5,
                                  borderRadius: 1.5,
                                  bgcolor: "action.hover",
                                  border: "1px solid",
                                  borderColor: "divider",
                                }}
                              >
                                <Box
                                  sx={{
                                    display: "flex",
                                    justifyContent: "space-between",
                                    alignItems: "center",
                                    gap: 1,
                                    mb: 0.5,
                                  }}
                                >
                                  <Typography
                                    variant="body2"
                                    sx={{ fontWeight: 600 }}
                                    noWrap
                                  >
                                    GPU {gpu.index}
                                  </Typography>
                                  {gpu.arch && (
                                    <Chip
                                      label={gpu.arch}
                                      size="small"
                                      sx={{
                                        height: 18,
                                        fontSize: "0.65rem",
                                        fontFamily: "monospace",
                                      }}
                                    />
                                  )}
                                </Box>
                                <Typography
                                  variant="caption"
                                  color="text.secondary"
                                  sx={{ display: "block", mb: 1 }}
                                  noWrap
                                  title={gpu.name}
                                >
                                  {gpu.name}
                                </Typography>
                                <Box
                                  sx={{
                                    display: "flex",
                                    justifyContent: "space-between",
                                    mb: 0.5,
                                  }}
                                >
                                  <Typography
                                    variant="caption"
                                    sx={{ fontWeight: 600, color: barColor }}
                                  >
                                    {formatMbToGb(gpu.used_mb)} /{" "}
                                    {formatMbToGb(gpu.total_mb)}
                                  </Typography>
                                  <Typography
                                    variant="caption"
                                    sx={{ fontWeight: 600, color: barColor }}
                                  >
                                    {gpu.usage_percent.toFixed(1)}%
                                  </Typography>
                                </Box>
                                <LinearProgress
                                  variant="determinate"
                                  value={Math.min(
                                    100,
                                    Math.max(0, gpu.usage_percent),
                                  )}
                                  sx={{
                                    height: 6,
                                    borderRadius: 3,
                                    bgcolor: "rgba(0,0,0,0.08)",
                                    "& .MuiLinearProgress-bar": {
                                      borderRadius: 3,
                                      bgcolor: barColor,
                                    },
                                  }}
                                />
                                <Typography
                                  variant="caption"
                                  color="text.secondary"
                                  sx={{ display: "block", mt: 0.5 }}
                                >
                                  Free: {formatMbToGb(gpu.true_free_mb)}
                                </Typography>
                              </Box>
                            </Grid>
                          );
                        })}
                      </Grid>
                    </>
                  )}
              </SectionCard>
            </Grid>

            {/* Tier 2 Host RAM */}
            <Grid size={{ xs: 12, md: 6 }}>
              <SectionCard
                title="Tier 2: Host RAM"
                icon={<RamIcon />}
                headerAction={
                  <Typography
                    variant="subtitle1"
                    sx={{
                      fontWeight: 700,
                      color: getGaugeColor(
                        snapshot.storage_tiers.tier2_host_ram.usage_percent,
                      ),
                    }}
                  >
                    {snapshot.storage_tiers.tier2_host_ram.usage_percent.toFixed(
                      1,
                    )}
                    %
                  </Typography>
                }
              >
                {(() => {
                  const ram = snapshot.storage_tiers.tier2_host_ram;
                  const hasSplitKv =
                    ram.active_kv_cache_mb !== undefined ||
                    ram.parked_kv_cache_mb !== undefined;
                  const activeKv = ram.active_kv_cache_mb ?? ram.kv_cache_mb;
                  const parkedKv = ram.parked_kv_cache_mb ?? 0;
                  const otherUsed = Math.max(
                    0,
                    ram.used_mb - ram.weights_mb - ram.kv_cache_mb,
                  );

                  const segments: StackedSegment[] = [
                    {
                      label: "Weights",
                      value: ram.weights_mb,
                      color: "#1976d2",
                      displayValue: formatMbToGb(ram.weights_mb),
                    },
                    ...(hasSplitKv
                      ? [
                          {
                            label: "Active KV",
                            value: activeKv,
                            color: "#7b1fa2",
                            displayValue: formatMbToGb(activeKv),
                          },
                          {
                            label: "Parked KV",
                            value: parkedKv,
                            color: "#00897b",
                            displayValue: formatMbToGb(parkedKv),
                          },
                        ]
                      : [
                          {
                            label: "KV Cache",
                            value: ram.kv_cache_mb,
                            color: "#7b1fa2",
                            displayValue: formatMbToGb(ram.kv_cache_mb),
                          },
                        ]),
                    {
                      label: "System / Other",
                      value: otherUsed,
                      color: "#f57c00",
                      displayValue: formatMbToGb(otherUsed),
                    },
                    {
                      label: "Usable Free",
                      value: ram.usable_free_mb,
                      color: "rgba(158, 158, 158, 0.25)",
                      displayValue: formatMbToGb(ram.usable_free_mb),
                    },
                  ];

                  return (
                    <>
                      <StackedBreakdownBar
                        total={ram.total_mb}
                        height={14}
                        segments={segments}
                      />
                      <Box sx={{ mt: 2 }}>
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          sx={{ display: "block", mb: 0.5 }}
                        >
                          Host RAM Usage History (%)
                        </Typography>
                        <SparklineChart
                          data={ramPctHistoryRef.current}
                          height={60}
                          yDomain={[0, 100]}
                          valueFormatter={(v) => `${v.toFixed(1)}%`}
                        />
                      </Box>
                    </>
                  );
                })()}
              </SectionCard>
            </Grid>

            {/* Tier 3 SSD Spill Cache */}
            <Grid size={{ xs: 12, md: 6 }}>
              <SectionCard
                title="Tier 3: SSD Cache"
                icon={<StorageIcon />}
                headerAction={
                  <Chip
                    label={
                      snapshot.storage_tiers.tier3_ssd.spilling
                        ? "Spilling Active"
                        : "No Spill"
                    }
                    size="small"
                    color={
                      snapshot.storage_tiers.tier3_ssd.spilling
                        ? "warning"
                        : "success"
                    }
                  />
                }
              >
                {(() => {
                  const ssd = snapshot.storage_tiers.tier3_ssd;
                  const maxCacheMb = ssd.max_cache_gb * 1024;
                  const cachePct =
                    maxCacheMb > 0
                      ? Math.min(100, (ssd.cache_used_mb / maxCacheMb) * 100)
                      : 0;
                  const diskUsedGb = Math.max(0, ssd.total_gb - ssd.free_gb);
                  const diskPct =
                    ssd.total_gb > 0
                      ? Math.min(100, (diskUsedGb / ssd.total_gb) * 100)
                      : 0;

                  return (
                    <Box
                      sx={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 2,
                      }}
                    >
                      <Box>
                        <Box
                          sx={{
                            display: "flex",
                            justifyContent: "space-between",
                            mb: 0.5,
                          }}
                        >
                          <Typography variant="body2" sx={{ fontWeight: 500 }}>
                            SSD KV Cache Usage
                          </Typography>
                          <Typography
                            variant="caption"
                            sx={{ fontWeight: 600 }}
                          >
                            {formatMbToGb(ssd.cache_used_mb)} /{" "}
                            {ssd.max_cache_gb.toFixed(1)} GB cap (
                            {cachePct.toFixed(1)}%)
                          </Typography>
                        </Box>
                        <LinearProgress
                          variant="determinate"
                          value={cachePct}
                          sx={{
                            height: 8,
                            borderRadius: 4,
                            bgcolor: "rgba(0,0,0,0.06)",
                            "& .MuiLinearProgress-bar": {
                              borderRadius: 4,
                              bgcolor: ssd.spilling ? "#f57c00" : "#2e7d32",
                            },
                          }}
                        />
                        {(ssd.parked_cache_mb ?? 0) > 0 && (
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            sx={{ display: "block", mt: 0.5 }}
                          >
                            Includes {formatMbToGb(ssd.parked_cache_mb || 0)}{" "}
                            parked across model swaps
                          </Typography>
                        )}
                      </Box>

                      <Box>
                        <Box
                          sx={{
                            display: "flex",
                            justifyContent: "space-between",
                            mb: 0.5,
                          }}
                        >
                          <Typography variant="body2" sx={{ fontWeight: 500 }}>
                            Backing Volume
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            {ssd.free_gb.toFixed(1)} GB free /{" "}
                            {ssd.total_gb.toFixed(1)} GB total
                          </Typography>
                        </Box>
                        <LinearProgress
                          variant="determinate"
                          value={diskPct}
                          sx={{
                            height: 6,
                            borderRadius: 3,
                            bgcolor: "rgba(0,0,0,0.06)",
                            "& .MuiLinearProgress-bar": {
                              borderRadius: 3,
                              bgcolor: getGaugeColor(diskPct),
                            },
                          }}
                        />
                      </Box>

                      <Box
                        sx={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          pt: 0.5,
                        }}
                      >
                        <Typography variant="caption" color="text.secondary">
                          Storage Path
                        </Typography>
                        <Typography
                          variant="caption"
                          sx={{
                            fontFamily: "monospace",
                            maxWidth: "70%",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                          title={ssd.storage_path}
                        >
                          {ssd.storage_path || "N/A"}
                        </Typography>
                      </Box>
                    </Box>
                  );
                })()}
              </SectionCard>
            </Grid>

            {/* Parked KV Caches (Cross-Swap Persistence) */}
            <Grid size={{ xs: 12 }}>
              <SectionCard
                title="Parked KV Caches (Cross-Swap)"
                subtitle="Preserved LLM sessions parked in Host RAM / SSD during model hot-swaps"
                icon={<SaveAltIcon />}
                headerAction={
                  snapshot.parked_kv_caches &&
                  snapshot.parked_kv_caches.total_sessions > 0 ? (
                    <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                      <Chip
                        size="small"
                        color="info"
                        label={`${snapshot.parked_kv_caches.total_sessions} session${snapshot.parked_kv_caches.total_sessions === 1 ? "" : "s"}`}
                      />
                      <Chip
                        size="small"
                        variant="outlined"
                        label={`${formatTokens(snapshot.parked_kv_caches.total_tokens)} tok`}
                      />
                      <Chip
                        size="small"
                        variant="outlined"
                        label={`${formatMbToGb(snapshot.parked_kv_caches.total_ram_mb)} RAM`}
                      />
                      {snapshot.parked_kv_caches.total_ssd_mb > 0 && (
                        <Chip
                          size="small"
                          variant="outlined"
                          color="warning"
                          label={`${formatMbToGb(snapshot.parked_kv_caches.total_ssd_mb)} SSD`}
                        />
                      )}
                    </Box>
                  ) : (
                    <Chip size="small" label="None Parked" variant="outlined" />
                  )
                }
              >
                {!snapshot.parked_kv_caches ||
                snapshot.parked_kv_caches.models.length === 0 ? (
                  <Typography variant="body2" color="text.secondary">
                    No parked KV caches. When hot-swapping between an LLM and
                    another model (such as FLUX.2), outgoing LLM session caches
                    are parked here for instant prefix-hit restore on swap-back.
                  </Typography>
                ) : (
                  <Grid container spacing={1.5}>
                    {snapshot.parked_kv_caches.models.map((pm) => (
                      <Grid key={pm.model_id} size={{ xs: 12, md: 6 }}>
                        <Box
                          sx={{
                            p: 1.5,
                            borderRadius: 1,
                            bgcolor: "action.hover",
                            border: "1px solid",
                            borderColor: "divider",
                          }}
                        >
                          <Box
                            sx={{
                              display: "flex",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 1,
                              mb: 0.75,
                            }}
                          >
                            <Typography
                              variant="body2"
                              sx={{ fontWeight: 600 }}
                              noWrap
                            >
                              {pm.model_id}
                            </Typography>
                            <Chip
                              size="small"
                              label={pm.architecture}
                              variant="outlined"
                              sx={{ height: 20, fontSize: "0.68rem" }}
                            />
                          </Box>
                          <Box
                            sx={{
                              display: "flex",
                              gap: 2,
                              flexWrap: "wrap",
                            }}
                          >
                            <Typography
                              variant="caption"
                              color="text.secondary"
                            >
                              Sessions:{" "}
                              <Box
                                component="span"
                                sx={{ fontWeight: 600, color: "text.primary" }}
                              >
                                {pm.sessions}
                              </Box>
                            </Typography>
                            <Typography
                              variant="caption"
                              color="text.secondary"
                            >
                              Tokens:{" "}
                              <Box
                                component="span"
                                sx={{ fontWeight: 600, color: "text.primary" }}
                              >
                                {formatTokens(pm.cached_tokens)}
                              </Box>
                            </Typography>
                            <Typography
                              variant="caption"
                              color="text.secondary"
                            >
                              RAM:{" "}
                              <Box
                                component="span"
                                sx={{ fontWeight: 600, color: "text.primary" }}
                              >
                                {formatMbToGb(pm.ram_mb)}
                              </Box>
                            </Typography>
                            {pm.ssd_mb > 0 && (
                              <Typography
                                variant="caption"
                                color="text.secondary"
                              >
                                SSD:{" "}
                                <Box
                                  component="span"
                                  sx={{
                                    fontWeight: 600,
                                    color: "warning.main",
                                  }}
                                >
                                  {formatMbToGb(pm.ssd_mb)}
                                </Box>
                              </Typography>
                            )}
                            <Typography
                              variant="caption"
                              color="text.secondary"
                            >
                              Parked: {formatUptime(pm.parked_sec)} ago
                            </Typography>
                          </Box>
                        </Box>
                      </Grid>
                    ))}
                  </Grid>
                )}
              </SectionCard>
            </Grid>

            {/* Batching, Slots & Queue */}
            <Grid size={{ xs: 12, md: 6 }}>
              <SectionCard
                title="Batching, Slots & Queue"
                icon={<ViewModuleIcon />}
                headerAction={
                  <Chip
                    label={`Headroom: ${snapshot.available_headroom} slot${snapshot.available_headroom === 1 ? "" : "s"}`}
                    size="small"
                    color={snapshot.available_headroom > 0 ? "success" : "error"}
                    variant="outlined"
                  />
                }
              >
                <Box sx={{ mb: 2 }}>
                  <Box
                    sx={{
                      display: "flex",
                      justifyContent: "space-between",
                      mb: 0.75,
                    }}
                  >
                    <Typography variant="body2" sx={{ fontWeight: 500 }}>
                      Batch Slots
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {snapshot.batching.active_slots} active |{" "}
                      {snapshot.batching.occupied_vram_slots} VRAM cached |{" "}
                      {snapshot.batching.max_slots} max
                    </Typography>
                  </Box>
                  <Box sx={{ display: "flex", gap: 0.75, flexWrap: "wrap" }}>
                    {Array.from({
                      length: Math.min(
                        32,
                        Math.max(1, snapshot.batching.max_slots),
                      ),
                    }).map((_, idx) => {
                      const isActive = idx < snapshot.batching.active_slots;
                      const isCached =
                        !isActive && idx < snapshot.batching.occupied_vram_slots;
                      const slotTitle = isActive
                        ? `Slot ${idx}: Active`
                        : isCached
                          ? `Slot ${idx}: Occupied VRAM Cache`
                          : `Slot ${idx}: Free`;
                      return (
                        <Tooltip key={idx} title={slotTitle}>
                          <Box
                            sx={{
                              flex: "1 1 28px",
                              minWidth: 28,
                              height: 24,
                              borderRadius: 1,
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              fontSize: "0.7rem",
                              fontWeight: 600,
                              bgcolor: isActive
                                ? "#1976d2"
                                : isCached
                                  ? "#7b1fa2"
                                  : "action.hover",
                              color:
                                isActive || isCached
                                  ? "#fff"
                                  : "text.secondary",
                              border: "1px solid",
                              borderColor: "divider",
                            }}
                          >
                            {idx}
                          </Box>
                        </Tooltip>
                      );
                    })}
                  </Box>
                </Box>

                <Box sx={{ mb: 2 }}>
                  <Box
                    sx={{
                      display: "flex",
                      justifyContent: "space-between",
                      mb: 0.5,
                    }}
                  >
                    <Typography variant="caption" color="text.secondary">
                      KV Cache VRAM Token Occupancy
                    </Typography>
                    <Typography variant="caption" sx={{ fontWeight: 600 }}>
                      {snapshot.kv_cache_vram_pct.toFixed(1)}% (
                      {formatTokens(snapshot.batching.total_vram_cached_tokens)}{" "}
                      tok)
                    </Typography>
                  </Box>
                  <LinearProgress
                    variant="determinate"
                    value={Math.min(100, Math.max(0, snapshot.kv_cache_vram_pct))}
                    sx={{
                      height: 7,
                      borderRadius: 4,
                      bgcolor: "rgba(0,0,0,0.06)",
                      "& .MuiLinearProgress-bar": {
                        borderRadius: 4,
                        bgcolor: getGaugeColor(snapshot.kv_cache_vram_pct),
                      },
                    }}
                  />
                </Box>

                <Box sx={{ mb: 2 }}>
                  <Box
                    sx={{
                      display: "flex",
                      justifyContent: "space-between",
                      mb: 0.5,
                    }}
                  >
                    <Typography variant="caption" color="text.secondary">
                      KV Cache Host RAM Occupancy
                    </Typography>
                    <Typography variant="caption" sx={{ fontWeight: 600 }}>
                      {snapshot.kv_cache_ram_pct.toFixed(1)}%
                    </Typography>
                  </Box>
                  <LinearProgress
                    variant="determinate"
                    value={Math.min(100, Math.max(0, snapshot.kv_cache_ram_pct))}
                    sx={{
                      height: 7,
                      borderRadius: 4,
                      bgcolor: "rgba(0,0,0,0.06)",
                      "& .MuiLinearProgress-bar": {
                        borderRadius: 4,
                        bgcolor: getGaugeColor(snapshot.kv_cache_ram_pct),
                      },
                    }}
                  />
                </Box>

                <Divider sx={{ my: 1.5 }} />

                <Grid container spacing={1}>
                  <Grid size={{ xs: 6 }}>
                    <Typography variant="caption" color="text.secondary">
                      Active / Queued Requests
                    </Typography>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {snapshot.queue_and_concurrency.active_requests} active /{" "}
                      {snapshot.queue_and_concurrency.queued_requests} queued
                      (max {snapshot.queue_and_concurrency.max_queue_depth})
                    </Typography>
                  </Grid>
                  <Grid size={{ xs: 6 }}>
                    <Typography variant="caption" color="text.secondary">
                      Sessions
                    </Typography>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {snapshot.queue_and_concurrency.active_sessions} /{" "}
                      {snapshot.queue_and_concurrency.max_sessions}
                    </Typography>
                  </Grid>
                  <Grid size={{ xs: 6 }}>
                    <Typography variant="caption" color="text.secondary">
                      Per-Slot KV Cap
                    </Typography>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {snapshot.batching.slot_kv_capacity_tokens > 0
                        ? `${formatTokens(snapshot.batching.slot_kv_capacity_tokens)} tok`
                        : "Dynamic"}
                    </Typography>
                  </Grid>
                  <Grid size={{ xs: 6 }}>
                    <Typography variant="caption" color="text.secondary">
                      Est. Wait
                    </Typography>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {snapshot.queue_and_concurrency.estimated_wait_sec.toFixed(
                        1,
                      )}
                      s
                    </Typography>
                  </Grid>
                </Grid>
              </SectionCard>
            </Grid>

            {/* Performance & Speculative Decoding */}
            <Grid size={{ xs: 12, md: 6 }}>
              <SectionCard title="Throughput & MTP" icon={<SpeedIcon />}>
                <Grid container spacing={2} sx={{ mb: 1.5 }}>
                  <Grid size={{ xs: 6 }}>
                    <Box
                      sx={{
                        p: 1.5,
                        borderRadius: 1.5,
                        bgcolor: "action.hover",
                        textAlign: "center",
                      }}
                    >
                      <Typography variant="caption" color="text.secondary">
                        Last Decode
                      </Typography>
                      <Typography
                        variant="h5"
                        sx={{ fontWeight: 700, color: "primary.main" }}
                      >
                        {snapshot.performance.last_decode_tok_per_sec.toFixed(1)}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        tok/s
                      </Typography>
                    </Box>
                  </Grid>
                  <Grid size={{ xs: 6 }}>
                    <Box
                      sx={{
                        p: 1.5,
                        borderRadius: 1.5,
                        bgcolor: "action.hover",
                        textAlign: "center",
                      }}
                    >
                      <Typography variant="caption" color="text.secondary">
                        Last Prefill
                      </Typography>
                      <Typography
                        variant="h5"
                        sx={{ fontWeight: 700, color: "secondary.main" }}
                      >
                        {snapshot.performance.last_prefill_tok_per_sec.toFixed(
                          1,
                        )}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        tok/s
                      </Typography>
                    </Box>
                  </Grid>
                </Grid>

                <Box sx={{ mb: 2 }}>
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ display: "block", mb: 0.5 }}
                  >
                    Decode Speed History (tok/s)
                  </Typography>
                  <SparklineChart
                    data={decodeTpsHistoryRef.current}
                    height={64}
                    yDomain={[0, decodeYMax]}
                    valueFormatter={(v) => `${v.toFixed(0)}`}
                  />
                </Box>

                <Grid container spacing={1}>
                  <Grid size={{ xs: 6 }}>
                    <Typography variant="caption" color="text.secondary">
                      Total Requests Served
                    </Typography>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {snapshot.performance.total_requests_served.toLocaleString()}
                    </Typography>
                  </Grid>
                  <Grid size={{ xs: 6 }}>
                    <Typography variant="caption" color="text.secondary">
                      Total Tokens Generated
                    </Typography>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {formatTokens(snapshot.performance.total_tokens_generated)}
                    </Typography>
                  </Grid>
                  <Grid size={{ xs: 6 }}>
                    <Typography variant="caption" color="text.secondary">
                      Prefix Cache Hits
                    </Typography>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {formatTokens(
                        snapshot.performance.prefix_cache_hits_tokens,
                      )}{" "}
                      tok
                    </Typography>
                  </Grid>
                  <Grid size={{ xs: 6 }}>
                    <Typography variant="caption" color="text.secondary">
                      MTP Acceptance
                    </Typography>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>
                      {snapshot.performance.mtp_drafts > 0
                        ? `${(snapshot.performance.mtp_acceptance_rate).toFixed(1)}% (${snapshot.performance.mtp_accepts}/${snapshot.performance.mtp_drafts})`
                        : snapshot.active_model.mtp_enabled
                          ? "No drafts yet"
                          : "Disabled"}
                    </Typography>
                  </Grid>
                </Grid>
              </SectionCard>
            </Grid>

            {/* MoE Hot Expert Cache */}
            <Grid size={{ xs: 12, md: 6 }}>
              <SectionCard
                title="MoE Hot Expert Cache"
                icon={<BoltIcon />}
                headerAction={
                  <Chip
                    label={
                      snapshot.hot_expert_cache.active ? "Active" : "Inactive"
                    }
                    size="small"
                    color={
                      snapshot.hot_expert_cache.active ? "success" : "default"
                    }
                  />
                }
              >
                {snapshot.hot_expert_cache.active ||
                snapshot.hot_expert_cache.total_experts > 0 ? (
                  <Box
                    sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}
                  >
                    <Box>
                      <Box
                        sx={{
                          display: "flex",
                          justifyContent: "space-between",
                          mb: 0.5,
                        }}
                      >
                        <Typography variant="body2" sx={{ fontWeight: 500 }}>
                          Session Hit Rate
                        </Typography>
                        <Typography variant="caption" sx={{ fontWeight: 600 }}>
                          {snapshot.hot_expert_cache.session_hit_rate_percent.toFixed(
                            1,
                          )}
                          %
                        </Typography>
                      </Box>
                      <LinearProgress
                        variant="determinate"
                        value={Math.min(
                          100,
                          Math.max(
                            0,
                            snapshot.hot_expert_cache.session_hit_rate_percent,
                          ),
                        )}
                        sx={{ height: 7, borderRadius: 4 }}
                      />
                    </Box>

                    <Box>
                      <Box
                        sx={{
                          display: "flex",
                          justifyContent: "space-between",
                          mb: 0.5,
                        }}
                      >
                        <Typography variant="body2" sx={{ fontWeight: 500 }}>
                          Last Turn Hit Rate
                        </Typography>
                        <Typography variant="caption" sx={{ fontWeight: 600 }}>
                          {snapshot.hot_expert_cache.last_turn_hit_rate_percent.toFixed(
                            1,
                          )}
                          %
                        </Typography>
                      </Box>
                      <LinearProgress
                        variant="determinate"
                        value={Math.min(
                          100,
                          Math.max(
                            0,
                            snapshot.hot_expert_cache
                              .last_turn_hit_rate_percent,
                          ),
                        )}
                        color="secondary"
                        sx={{ height: 7, borderRadius: 4 }}
                      />
                    </Box>

                    <Box
                      sx={{
                        display: "flex",
                        justifyContent: "space-between",
                        pt: 0.5,
                      }}
                    >
                      <Typography variant="body2" color="text.secondary">
                        VRAM Experts:{" "}
                        <Box
                          component="span"
                          sx={{ fontWeight: 600, color: "text.primary" }}
                        >
                          {snapshot.hot_expert_cache.vram_experts} /{" "}
                          {snapshot.hot_expert_cache.total_experts}
                        </Box>
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        Total Swaps:{" "}
                        <Box
                          component="span"
                          sx={{ fontWeight: 600, color: "text.primary" }}
                        >
                          {snapshot.hot_expert_cache.total_swaps.toLocaleString()}
                        </Box>
                      </Typography>
                    </Box>
                  </Box>
                ) : (
                  <Typography variant="body2" color="text.secondary">
                    Hot expert caching is not active for the currently loaded
                    model (either dense architecture or all experts fit in
                    VRAM).
                  </Typography>
                )}
              </SectionCard>
            </Grid>

            {/* Registered Models */}
            <Grid size={{ xs: 12, md: 6 }}>
              <SectionCard
                title="Registered Models"
                subtitle={`${snapshot.registered_models.length} model${snapshot.registered_models.length === 1 ? "" : "s"} on this flex-rocm instance`}
                icon={<MemoryIcon />}
              >
                {snapshot.registered_models.length === 0 ? (
                  <Typography variant="body2" color="text.secondary">
                    No registered models reported by this instance.
                  </Typography>
                ) : (
                  <Box
                    sx={{ display: "flex", flexDirection: "column", gap: 1 }}
                  >
                    {snapshot.registered_models.map((m) => {
                      const isImg = m.type === "image";
                      const parkedSessions = m.parked_sessions ?? 0;
                      return (
                        <Box
                          key={m.id}
                          sx={{
                            p: 1.25,
                            borderRadius: 1,
                            bgcolor: "action.hover",
                            border: "1px solid",
                            borderColor: m.is_active
                              ? "primary.main"
                              : "divider",
                            display: "flex",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 1,
                            flexWrap: "wrap",
                          }}
                        >
                          <Box sx={{ minWidth: 0, flex: 1 }}>
                            <Box
                              sx={{
                                display: "flex",
                                alignItems: "center",
                                gap: 0.75,
                                flexWrap: "wrap",
                              }}
                            >
                              <Box
                                sx={{
                                  width: 8,
                                  height: 8,
                                  borderRadius: "50%",
                                  bgcolor: m.is_active ? "#4caf50" : "#9e9e9e",
                                  flexShrink: 0,
                                }}
                              />
                              <Typography
                                variant="body2"
                                sx={{ fontWeight: 600 }}
                                noWrap
                              >
                                {m.id}
                              </Typography>
                              {m.type && (
                                <Chip
                                  label={isImg ? "Image" : "Chat"}
                                  size="small"
                                  color={isImg ? "secondary" : "primary"}
                                  variant="outlined"
                                  sx={{ height: 18, fontSize: "0.65rem" }}
                                />
                              )}
                              {parkedSessions > 0 && (
                                <Chip
                                  label={`${parkedSessions} parked (${formatMbToGb(m.parked_kv_ram_mb || 0)} RAM)`}
                                  size="small"
                                  color="info"
                                  variant="outlined"
                                  sx={{ height: 18, fontSize: "0.65rem" }}
                                />
                              )}
                            </Box>
                            <Typography
                              variant="caption"
                              color="text.secondary"
                              sx={{
                                display: "block",
                                fontFamily: "monospace",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                              }}
                              noWrap
                              title={m.path}
                            >
                              {m.architecture} | {m.format} |{" "}
                              {formatMbToGb(m.size_mb)}
                            </Typography>
                          </Box>

                          <Box
                            sx={{
                              display: "flex",
                              alignItems: "center",
                              gap: 1,
                            }}
                          >
                            <Chip
                              label={
                                m.is_active ? "Loaded" : m.status || "Standby"
                              }
                              size="small"
                              color={m.is_active ? "success" : "default"}
                              variant={m.is_active ? "filled" : "outlined"}
                              sx={{ height: 20, fontSize: "0.68rem" }}
                            />
                            {!m.is_active && activeInstance?.online && (
                              <Button
                                size="small"
                                variant="outlined"
                                startIcon={<SwapHorizIcon fontSize="small" />}
                                disabled={snapshot.hot_swap?.in_progress || switchingModel}
                                onClick={() => {
                                  setSwitchResult(null);
                                  setSwitchTargetModel(m.id);
                                }}
                                sx={{
                                  minWidth: 0,
                                  py: 0.25,
                                  px: 1,
                                  fontSize: "0.7rem",
                                }}
                              >
                                Load
                              </Button>
                            )}
                          </Box>
                        </Box>
                      );
                    })}
                  </Box>
                )}
              </SectionCard>
            </Grid>

            {/* LoRA Status & Global Deployment */}
            {selectedId && (
              <Grid size={{ xs: 12 }}>
                <FlexLoraDeploymentCard
                  instanceId={selectedId}
                  instanceOnline={Boolean(activeInstance?.online)}
                  activeModelId={snapshot.active_model?.id ?? null}
                  registeredModels={snapshot.registered_models}
                  hotSwapInProgress={Boolean(snapshot.hot_swap?.in_progress)}
                  onModelSwitchTriggered={() => {
                    void fetchLatestAndDelta(selectedId, true);
                  }}
                />
              </Grid>
            )}
          </Grid>
        </>
      )}

      {/* Manual Hot-Swap Confirmation Dialog */}
      <Dialog
        open={Boolean(switchTargetModel)}
        onClose={handleCloseSwitchDialog}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>Hot-Swap Active Model?</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 1.5 }}>
            Switch <strong>{activeInstance?.label}</strong> from{" "}
            <strong>{snapshot?.active_model?.id || "none"}</strong> to{" "}
            <strong>{switchTargetModel}</strong>? Active LLM KV caches will be
            parked in Host RAM / SSD while the target model loads.
          </DialogContentText>
        </DialogContent>
        <DialogActions sx={{ px: 2, pb: 2 }}>
          <Button onClick={handleCloseSwitchDialog} variant="outlined">
            Cancel
          </Button>
          <Button
            onClick={handleConfirmSwitchModel}
            variant="contained"
            disabled={switchingModel}
          >
            Confirm Swap
          </Button>
        </DialogActions>
      </Dialog>

      {/* Emergency Purge KV Cache Confirmation Dialog */}
      <Dialog
        open={purgeDialogOpen}
        onClose={handleClosePurgeDialog}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle sx={{ color: "error.main" }}>
          Purge KV Cache on {activeInstance?.label}?
        </DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 1.5 }}>
            This sends{" "}
            <Box component="code" sx={{ fontFamily: "monospace" }}>
              POST {activeInstance?.purgeUrl}
            </Box>{" "}
            with{" "}
            <Box component="code" sx={{ fontFamily: "monospace" }}>
              {"{\"all\":true}"}
            </Box>
            , immediately resetting all active and parked KV/prefix caches on
            this flex-rocm-inference instance. Subsequent requests will
            re-prefill from scratch.
          </DialogContentText>
          {snapshot && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: "block", mb: 1.5 }}
            >
              Current KV Cache: VRAM{" "}
              {formatMbToGb(snapshot.storage_tiers.tier1_vram.kv_cache_mb)} |
              Host RAM{" "}
              {formatMbToGb(snapshot.storage_tiers.tier2_host_ram.kv_cache_mb)}{" "}
              | SSD{" "}
              {formatMbToGb(snapshot.storage_tiers.tier3_ssd.cache_used_mb)}
            </Typography>
          )}
          {purgeResult && (
            <Alert
              severity={purgeResult.success ? "success" : "error"}
              sx={{ mt: 1 }}
            >
              {purgeResult.message}
            </Alert>
          )}
        </DialogContent>
        <DialogActions sx={{ px: 2, pb: 2 }}>
          <Button
            onClick={handleClosePurgeDialog}
            variant="outlined"
            disabled={purging}
          >
            {purgeResult?.success ? "Close" : "Cancel"}
          </Button>
          <Button
            onClick={handleConfirmPurgeCache}
            variant="contained"
            color="error"
            disabled={purging}
          >
            {purging ? "Purging..." : "Confirm Purge All"}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
};

export default FlexTelemetry;
