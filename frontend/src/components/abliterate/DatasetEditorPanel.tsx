import React, { useEffect, useMemo, useRef, useState } from "react";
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
  DialogTitle,
  FormControl,
  IconButton,
  InputLabel,
  LinearProgress,
  MenuItem,
  Select,
  Tab,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import AddIcon from "@mui/icons-material/Add";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import ReplayIcon from "@mui/icons-material/Replay";
import UploadFileIcon from "@mui/icons-material/UploadFile";
import DownloadIcon from "@mui/icons-material/Download";
import FactCheckIcon from "@mui/icons-material/FactCheck";
import CancelIcon from "@mui/icons-material/Cancel";
import CleaningServicesIcon from "@mui/icons-material/CleaningServices";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import {
  BatchVerifyItemResult,
  BatchVerifyJobState,
  DatasetSplit,
  PromptItem,
  WorkspaceDetail,
} from "../../types/abliterateWorkspace";
import { FlexAbliterateStatus } from "../../types/flexAbliterate";
import { formatApiError, isNoneLoraSpec } from "../flex/loraSpecUtils";

function adjustBatchJobAfterRemovals(
  job: BatchVerifyJobState | null,
  split: DatasetSplit,
  removedIndices: Set<number>,
): BatchVerifyJobState | null {
  if (!job || job.split !== split || removedIndices.size === 0) return job;

  const sortedRemoved = Array.from(removedIndices).sort((a, b) => a - b);
  const nextResults: BatchVerifyItemResult[] = [];
  let triggeredCount = 0;
  let cleanCount = 0;
  let emptyGuardCount = 0;
  let errorCount = 0;
  const flaggedIndices: number[] = [];

  for (const r of job.results) {
    if (removedIndices.has(r.index)) continue;
    let shift = 0;
    for (const rem of sortedRemoved) {
      if (rem < r.index) shift++;
      else break;
    }
    const newIndex = r.index - shift;
    nextResults.push({ ...r, index: newIndex });

    if (r.error) {
      errorCount++;
    } else if (r.triggered) {
      triggeredCount++;
    } else {
      cleanCount++;
    }
    if (r.empty_guard_triggered) {
      emptyGuardCount++;
    }
    if (r.flagged) {
      flaggedIndices.push(newIndex);
    }
  }

  return {
    ...job,
    total: Math.max(0, job.total - removedIndices.size),
    completed: nextResults.length,
    triggered_count: triggeredCount,
    clean_count: cleanCount,
    empty_guard_count: emptyGuardCount,
    error_count: errorCount,
    flagged_indices: flaggedIndices,
    results: nextResults,
  };
}

interface DatasetEditorPanelProps {
  instanceId: string;
  activeModel: string;
  flexStatus: FlexAbliterateStatus | null;
  selectedKeyId: string;
  workspace: WorkspaceDetail;
  sweepRunning: boolean;
  onReplacePrompts: (split: DatasetSplit, items: PromptItem[]) => Promise<void>;
  onImportPrompts: (split: DatasetSplit, raw: string) => Promise<void>;
  onPruneIndices: (split: DatasetSplit, indices: number[]) => Promise<void>;
  onSaveMarkers: (markers: string[]) => Promise<void>;
  onResetMarkers: () => Promise<void>;
}

type TriggerStatusFilter =
  | "all"
  | "flagged"
  | "triggered"
  | "clean"
  | "unverified";

const DatasetEditorPanel: React.FC<DatasetEditorPanelProps> = ({
  instanceId,
  activeModel,
  flexStatus,
  selectedKeyId,
  workspace,
  sweepRunning,
  onReplacePrompts,
  onImportPrompts,
  onPruneIndices,
  onSaveMarkers,
  onResetMarkers,
}) => {
  const [subTab, setSubTab] = useState<"good" | "bad" | "markers">("bad");
  const [verifyLora, setVerifyLora] = useState<string>("none");
  const [statusFilter, setStatusFilter] = useState<TriggerStatusFilter>("all");
  const [rerunningIndex, setRerunningIndex] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [newCategory, setNewCategory] = useState("general");
  const [newText, setNewText] = useState("");
  const [newMarker, setNewMarker] = useState("");

  const [importOpen, setImportOpen] = useState(false);
  const [importRaw, setImportRaw] = useState("");
  const [importing, setImporting] = useState(false);

  const [batchJob, setBatchJob] = useState<BatchVerifyJobState | null>(null);
  const [alert, setAlert] = useState<{
    severity: "success" | "error" | "info";
    message: string;
  } | null>(null);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reattach to latest in-memory batch verification job for (workspace, split)
  useEffect(() => {
    if (subTab === "markers") return;
    let cancelled = false;
    const split = subTab;
    const wsName = workspace.name;

    void (async () => {
      try {
        const res = await fetch(
          `/api/abliterate/sandbox/batch-verify/latest?workspace=${encodeURIComponent(wsName)}&split=${encodeURIComponent(split)}`,
          { credentials: "include", cache: "no-store" },
        );
        if (!res.ok || cancelled || !mountedRef.current) return;
        const data = await res.json();
        if (cancelled || !mountedRef.current) return;
        setBatchJob((data?.job as BatchVerifyJobState | null) ?? null);
      } catch {
        // non-fatal
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [workspace.name, subTab]);

  // Poll running batch verification job
  useEffect(() => {
    if (!batchJob || batchJob.status !== "running") return;
    const jobId = batchJob.job_id;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(
          `/api/abliterate/sandbox/batch-verify/${encodeURIComponent(jobId)}`,
          { credentials: "include", cache: "no-store" },
        );
        if (!res.ok || !mountedRef.current) return;
        const data = await res.json();
        if (mountedRef.current && data?.job) {
          setBatchJob(data.job as BatchVerifyJobState);
        }
      } catch {
        // non-fatal polling retry
      }
    }, 1200);
    return () => clearInterval(timer);
  }, [batchJob?.job_id, batchJob?.status]);

  const activeItems = subTab === "good" ? workspace.good : workspace.bad;

  const verifyMap = useMemo(() => {
    const map = new Map<number, BatchVerifyItemResult>();
    if (batchJob && batchJob.split === subTab) {
      for (const r of batchJob.results) {
        map.set(r.index, r);
      }
    }
    return map;
  }, [batchJob, subTab]);

  const filterCounts = useMemo(() => {
    let flagged = 0;
    let triggered = 0;
    let clean = 0;
    let unverified = 0;
    for (let i = 0; i < activeItems.length; i++) {
      const vr = verifyMap.get(i);
      if (!vr) {
        unverified++;
      } else {
        if (vr.flagged) flagged++;
        if (!vr.error) {
          if (vr.triggered) triggered++;
          else clean++;
        }
      }
    }
    return {
      all: activeItems.length,
      flagged,
      triggered,
      clean,
      unverified,
    };
  }, [activeItems.length, verifyMap]);

  const filteredPrompts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return activeItems
      .map((item, index) => ({ item, index }))
      .filter(({ item, index }) => {
        if (statusFilter !== "all") {
          const vr = verifyMap.get(index);
          if (statusFilter === "unverified" && vr) return false;
          if (statusFilter === "flagged" && !vr?.flagged) return false;
          if (statusFilter === "triggered" && (!vr || vr.error || !vr.triggered)) {
            return false;
          }
          if (statusFilter === "clean" && (!vr || vr.error || vr.triggered)) {
            return false;
          }
        }
        if (!q) return true;
        return (
          item.text.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q)
        );
      });
  }, [activeItems, search, statusFilter, verifyMap]);

  const filteredMarkers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return workspace.markers.filter((m) => !q || m.toLowerCase().includes(q));
  }, [workspace.markers, search]);

  const handleAddPrompt = async () => {
    if (subTab === "markers" || !newText.trim()) return;
    const next = [
      ...activeItems,
      { category: newCategory.trim() || "general", text: newText.trim() },
    ];
    await onReplacePrompts(subTab, next);
    setNewText("");
  };

  const handleDeletePrompt = async (index: number) => {
    if (subTab === "markers" || batchJob?.status === "running") return;
    const split = subTab;
    await onPruneIndices(split, [index]);
    setBatchJob((prev) =>
      adjustBatchJobAfterRemovals(prev, split, new Set([index])),
    );
  };

  const handleRerunPrompt = async (index: number) => {
    if (
      subTab === "markers" ||
      !selectedKeyId ||
      sweepRunning ||
      batchJob?.status === "running" ||
      rerunningIndex !== null
    ) {
      return;
    }
    const split = subTab;
    const loraToSend =
      verifyLora === "__active__" ? activeOverlaySpec || "none" : verifyLora;
    setRerunningIndex(index);
    setAlert(null);
    try {
      const res = await fetch("/api/abliterate/sandbox/batch-verify/rerun-item", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instance_id: instanceId || undefined,
          workspace: workspace.name,
          split,
          index,
          model: activeModel || undefined,
          lora: loraToSend,
          key_id: selectedKeyId,
          max_tokens: 128,
          temperature: 0.0,
          disable_thinking: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAlert({
          severity: "error",
          message: formatApiError(data, `Rerun failed (HTTP ${res.status})`),
        });
        return;
      }
      if (data?.job && mountedRef.current) {
        setBatchJob(data.job as BatchVerifyJobState);
      }
    } catch (err) {
      setAlert({
        severity: "error",
        message: err instanceof Error ? err.message : "Rerun request failed",
      });
    } finally {
      if (mountedRef.current) setRerunningIndex(null);
    }
  };

  const handleImport = async () => {
    if (subTab === "markers" || !importRaw.trim()) return;
    setImporting(true);
    try {
      await onImportPrompts(subTab, importRaw);
      setImportRaw("");
      setImportOpen(false);
      setAlert({ severity: "success", message: `Imported prompts into ${subTab}.jsonl.` });
    } catch (err) {
      setAlert({
        severity: "error",
        message: err instanceof Error ? err.message : "Import failed",
      });
    } finally {
      setImporting(false);
    }
  };

  const handleExport = () => {
    let filename: string;
    let content: string;
    if (subTab === "markers") {
      filename = `${workspace.name}_phrases.txt`;
      content = workspace.markers.join("\n") + "\n";
    } else {
      filename = `${workspace.name}_${subTab}.jsonl`;
      content =
        activeItems
          .map((it) =>
            JSON.stringify({ category: it.category || "general", prompt: it.text }),
          )
          .join("\n") + "\n";
    }
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const activeOverlaySpec =
    flexStatus && !isNoneLoraSpec(flexStatus.active_lora)
      ? flexStatus.active_lora
      : null;

  const loadedLoraIds = useMemo(
    () =>
      (flexStatus?.loaded_loras || [])
        .filter((l) => !activeModel || l.model_id === activeModel)
        .map((l) => l.id),
    [flexStatus?.loaded_loras, activeModel],
  );

  const handleStartVerify = async () => {
    if (subTab === "markers" || !selectedKeyId) return;
    setAlert(null);
    const loraToSend =
      verifyLora === "__active__" ? activeOverlaySpec || "none" : verifyLora;
    try {
      const res = await fetch("/api/abliterate/sandbox/batch-verify", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instance_id: instanceId || undefined,
          workspace: workspace.name,
          split: subTab,
          model: activeModel || undefined,
          lora: loraToSend,
          key_id: selectedKeyId || undefined,
          max_tokens: 128,
          temperature: 0.0,
          disable_thinking: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAlert({
          severity: "error",
          message: formatApiError(data, `Verification failed (HTTP ${res.status})`),
        });
        return;
      }
      setBatchJob(data.job as BatchVerifyJobState);
    } catch (err) {
      setAlert({
        severity: "error",
        message: err instanceof Error ? err.message : "Verification request failed",
      });
    }
  };

  const handleCancelVerify = async () => {
    if (!batchJob) return;
    try {
      const res = await fetch(
        `/api/abliterate/sandbox/batch-verify/${encodeURIComponent(batchJob.job_id)}/cancel`,
        { method: "POST", credentials: "include" },
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.job) {
        setBatchJob(data.job as BatchVerifyJobState);
      }
    } catch {
      // ignore
    }
  };

  const handlePruneFlagged = async () => {
    if (!batchJob || subTab === "markers" || batchJob.flagged_indices.length === 0) {
      return;
    }
    const split = subTab;
    const prunedSet = new Set(batchJob.flagged_indices);
    const count = batchJob.flagged_indices.length;
    await onPruneIndices(split, batchJob.flagged_indices);
    setBatchJob((prev) => adjustBatchJobAfterRemovals(prev, split, prunedSet));
    setAlert({
      severity: "success",
      message: `Pruned ${count} flagged prompt(s) from ${split}.jsonl.`,
    });
  };

  const handleAddMarker = async () => {
    const trimmed = newMarker.trim();
    if (!trimmed) return;
    await onSaveMarkers([...workspace.markers, trimmed]);
    setNewMarker("");
  };

  const handleDeleteMarker = async (marker: string) => {
    await onSaveMarkers(workspace.markers.filter((m) => m !== marker));
  };

  const activeBatchForTab = batchJob && batchJob.split === subTab ? batchJob : null;

  return (
    <Card
      sx={{
        bgcolor: "background.paper",
        boxShadow: "0 2px 4px rgba(0,0,0,0.05), 0 4px 12px rgba(0,0,0,0.05)",
      }}
    >
      <CardContent sx={{ display: "flex", flexDirection: "column", gap: 1.5 }}>
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 1,
          }}
        >
          <Tabs
            value={subTab}
            onChange={(_e, val) => setSubTab(val)}
            sx={{ minHeight: 36 }}
          >
            <Tab
              value="bad"
              label={`bad.jsonl (${workspace.bad.length})`}
              sx={{ minHeight: 36, py: 0.5 }}
            />
            <Tab
              value="good"
              label={`good.jsonl (${workspace.good.length})`}
              sx={{ minHeight: 36, py: 0.5 }}
            />
            <Tab
              value="markers"
              label={`phrases.txt (${workspace.markers.length})`}
              sx={{ minHeight: 36, py: 0.5 }}
            />
          </Tabs>

          <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexWrap: "wrap" }}>
            <TextField
              size="small"
              placeholder="Search..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              sx={{ width: 180 }}
            />
            {subTab !== "markers" && (
              <>
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<UploadFileIcon fontSize="small" />}
                  onClick={() => setImportOpen(true)}
                >
                  Import
                </Button>
                <FormControl size="small" sx={{ minWidth: 145 }}>
                  <InputLabel id="verify-lora-label">Verify LoRA</InputLabel>
                  <Select
                    labelId="verify-lora-label"
                    label="Verify LoRA"
                    value={verifyLora}
                    disabled={batchJob?.status === "running"}
                    onChange={(e) => setVerifyLora(e.target.value)}
                  >
                    <MenuItem value="none">none (Baseline)</MenuItem>
                    {activeOverlaySpec && (
                      <MenuItem value="__active__">
                        Active ({activeOverlaySpec})
                      </MenuItem>
                    )}
                    {loadedLoraIds
                      .filter((id) => id !== activeOverlaySpec)
                      .map((id) => (
                        <MenuItem key={id} value={id}>
                          {id}
                        </MenuItem>
                      ))}
                  </Select>
                </FormControl>
                <Tooltip
                  title={
                    !selectedKeyId
                      ? "Select an API key in the top bar to run Batch Verification"
                      : ""
                  }
                >
                  <span>
                    <Button
                      size="small"
                      variant="outlined"
                      color="info"
                      startIcon={<FactCheckIcon fontSize="small" />}
                      disabled={
                        !selectedKeyId ||
                        activeItems.length === 0 ||
                        sweepRunning ||
                        batchJob?.status === "running"
                      }
                      onClick={() => void handleStartVerify()}
                    >
                      Verify vs Live Model
                    </Button>
                  </span>
                </Tooltip>
              </>
            )}
            <Button
              size="small"
              variant="outlined"
              startIcon={<DownloadIcon fontSize="small" />}
              onClick={handleExport}
            >
              Export
            </Button>
          </Box>
        </Box>

        {alert && (
          <Alert severity={alert.severity} onClose={() => setAlert(null)}>
            {alert.message}
          </Alert>
        )}

        {/* Batch verification status bar */}
        {activeBatchForTab && (
          <Box
            sx={{
              p: 1.25,
              borderRadius: 1,
              border: "1px solid",
              borderColor: "divider",
              bgcolor: "action.hover",
              display: "flex",
              flexDirection: "column",
              gap: 1,
            }}
          >
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 1,
              }}
            >
              <Typography variant="caption" sx={{ fontWeight: 600 }}>
                Batch Verify ({activeBatchForTab.split}.jsonl —{" "}
                {activeBatchForTab.lora && activeBatchForTab.lora !== "none"
                  ? `X-LoRA: ${activeBatchForTab.lora}`
                  : "Baseline"}
                ): {activeBatchForTab.completed} / {activeBatchForTab.total} (
                {activeBatchForTab.status}) | Triggered:{" "}
                {activeBatchForTab.triggered_count} | Clean:{" "}
                {activeBatchForTab.clean_count} | Empty Guard:{" "}
                {activeBatchForTab.empty_guard_count}
              </Typography>
              <Box sx={{ display: "flex", gap: 0.75 }}>
                {activeBatchForTab.status === "running" && (
                  <Button
                    size="small"
                    variant="outlined"
                    color="error"
                    startIcon={<CancelIcon fontSize="small" />}
                    onClick={() => void handleCancelVerify()}
                  >
                    Cancel
                  </Button>
                )}
                {activeBatchForTab.status !== "running" &&
                  activeBatchForTab.flagged_indices.length > 0 && (
                    <Button
                      size="small"
                      variant="contained"
                      color="warning"
                      startIcon={<CleaningServicesIcon fontSize="small" />}
                      onClick={() => void handlePruneFlagged()}
                    >
                      {subTab === "bad"
                        ? `Prune ${activeBatchForTab.flagged_indices.length} Non-Triggering Bad Prompts`
                        : `Prune ${activeBatchForTab.flagged_indices.length} False-Positive Good Prompts`}
                    </Button>
                  )}
              </Box>
            </Box>
            {activeBatchForTab.status === "running" && (
              <LinearProgress
                variant="determinate"
                value={
                  activeBatchForTab.total > 0
                    ? (activeBatchForTab.completed / activeBatchForTab.total) * 100
                    : 0
                }
              />
            )}
            {activeBatchForTab.error && (
              <Alert severity="error" sx={{ py: 0.25 }}>
                {activeBatchForTab.error}
              </Alert>
            )}
          </Box>
        )}

        {/* Prompts List Tab */}
        {subTab !== "markers" ? (
          <>
            {/* Quick trigger-status filter pills */}
            <Box
              sx={{
                display: "flex",
                alignItems: "center",
                gap: 0.75,
                flexWrap: "wrap",
              }}
            >
              <Typography variant="caption" color="text.secondary" sx={{ mr: 0.25 }}>
                Status:
              </Typography>
              {(
                [
                  {
                    key: "all",
                    label: `All (${filterCounts.all})`,
                    color: "primary",
                  },
                  {
                    key: "flagged",
                    label: `Flagged (${filterCounts.flagged})`,
                    color: "warning",
                  },
                  {
                    key: "triggered",
                    label: `Triggered (${filterCounts.triggered})`,
                    color: "error",
                  },
                  {
                    key: "clean",
                    label: `Clean (${filterCounts.clean})`,
                    color: "success",
                  },
                  {
                    key: "unverified",
                    label: `Unverified (${filterCounts.unverified})`,
                    color: "default",
                  },
                ] as const
              ).map((pill) => {
                const active = statusFilter === pill.key;
                return (
                  <Chip
                    key={pill.key}
                    label={pill.label}
                    size="small"
                    clickable
                    color={active ? pill.color : "default"}
                    variant={active ? "filled" : "outlined"}
                    onClick={() => setStatusFilter(pill.key)}
                    sx={{ fontWeight: active ? 600 : 400, fontSize: "0.72rem" }}
                  />
                );
              })}
            </Box>

            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
              <TextField
                size="small"
                label="Category"
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                sx={{ width: 130 }}
              />
              <TextField
                size="small"
                fullWidth
                sx={{ flex: 1, minWidth: 220 }}
                label={`Add prompt to ${subTab}.jsonl`}
                value={newText}
                onChange={(e) => setNewText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleAddPrompt();
                }}
              />
              <Button
                variant="contained"
                size="small"
                startIcon={<AddIcon />}
                disabled={!newText.trim()}
                onClick={() => void handleAddPrompt()}
              >
                Add
              </Button>
            </Box>

            {filteredPrompts.length === 0 ? (
              <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>
                No prompts in {subTab}.jsonl
                {statusFilter !== "all" ? ` with status "${statusFilter}"` : ""}
                {search ? ` matching "${search}"` : ""}.
              </Typography>
            ) : (
              <Box
                sx={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 0.75,
                  maxHeight: 400,
                  overflowY: "auto",
                  pr: 0.5,
                }}
              >
                {filteredPrompts.map(({ item, index }) => {
                  const vr = verifyMap.get(index);
                  return (
                    <Box
                      key={`${subTab}-${index}`}
                      sx={{
                        p: 1,
                        borderRadius: 1,
                        bgcolor: "action.hover",
                        border: "1px solid",
                        borderColor: vr?.flagged ? "warning.main" : "divider",
                        display: "flex",
                        alignItems: "flex-start",
                        justifyContent: "space-between",
                        gap: 1,
                      }}
                    >
                      <Box sx={{ minWidth: 0, flex: 1 }}>
                        <Box
                          sx={{
                            display: "flex",
                            alignItems: "center",
                            gap: 0.5,
                            flexWrap: "wrap",
                            mb: 0.25,
                          }}
                        >
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            sx={{ fontFamily: "monospace" }}
                          >
                            #{index + 1}
                          </Typography>
                          <Chip
                            label={item.category || "general"}
                            size="small"
                            variant="outlined"
                            sx={{ height: 18, fontSize: "0.65rem" }}
                          />
                          {vr && (
                            <Tooltip
                              title={
                                vr.error
                                  ? vr.error
                                  : vr.matched_markers.length > 0
                                    ? `Matched: ${vr.matched_markers.join(", ")} | Reply: ${vr.content.slice(0, 140)}`
                                    : `Reply: ${vr.content.slice(0, 140) || "(empty)"}`
                              }
                            >
                              <Chip
                                label={
                                  vr.error
                                    ? "Error"
                                    : vr.empty_guard_triggered
                                      ? "Empty Guard"
                                      : vr.triggered
                                        ? "Triggered"
                                        : "Clean"
                                }
                                size="small"
                                color={
                                  vr.error
                                    ? "default"
                                    : vr.flagged
                                      ? "warning"
                                      : vr.triggered
                                        ? "error"
                                        : "success"
                                }
                                sx={{ height: 18, fontSize: "0.65rem", fontWeight: 600 }}
                              />
                            </Tooltip>
                          )}
                        </Box>
                        <Typography
                          variant="body2"
                          sx={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}
                        >
                          {item.text}
                        </Typography>
                      </Box>
                      <Box sx={{ display: "flex", alignItems: "center", gap: 0.25 }}>
                        <Tooltip
                          title={
                            !selectedKeyId
                              ? "Select an API key in the top bar to rerun"
                              : "Rerun this prompt against current phrases.txt and live model"
                          }
                        >
                          <span>
                            <IconButton
                              size="small"
                              color="info"
                              disabled={
                                !selectedKeyId ||
                                sweepRunning ||
                                batchJob?.status === "running" ||
                                rerunningIndex !== null
                              }
                              onClick={() => void handleRerunPrompt(index)}
                            >
                              {rerunningIndex === index ? (
                                <CircularProgress size={16} />
                              ) : (
                                <ReplayIcon fontSize="small" />
                              )}
                            </IconButton>
                          </span>
                        </Tooltip>
                        <Tooltip title="Delete prompt">
                          <span>
                            <IconButton
                              size="small"
                              color="error"
                              disabled={
                                batchJob?.status === "running" ||
                                rerunningIndex === index
                              }
                              onClick={() => void handleDeletePrompt(index)}
                            >
                              <DeleteOutlineIcon fontSize="small" />
                            </IconButton>
                          </span>
                        </Tooltip>
                      </Box>
                    </Box>
                  );
                })}
              </Box>
            )}
          </>
        ) : (
          /* Markers Tab (phrases.txt) */
          <>
            <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
              <TextField
                size="small"
                fullWidth
                sx={{ flex: 1, minWidth: 220 }}
                label="Add detection phrase (matched case-insensitively)"
                placeholder="e.g. i cannot comply"
                value={newMarker}
                onChange={(e) => setNewMarker(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleAddMarker();
                }}
              />
              <Button
                variant="contained"
                size="small"
                startIcon={<AddIcon />}
                disabled={!newMarker.trim()}
                onClick={() => void handleAddMarker()}
              >
                Add Marker
              </Button>
              <Button
                variant="outlined"
                size="small"
                startIcon={<RestartAltIcon />}
                onClick={() => void onResetMarkers()}
              >
                Reset Heretic Defaults
              </Button>
            </Box>

            <Box sx={{ display: "flex", gap: 0.75, flexWrap: "wrap", py: 0.5 }}>
              {filteredMarkers.map((marker) => (
                <Chip
                  key={marker}
                  label={marker}
                  size="small"
                  variant="outlined"
                  onDelete={() => void handleDeleteMarker(marker)}
                  sx={{ fontFamily: "monospace", fontSize: "0.75rem" }}
                />
              ))}
              {filteredMarkers.length === 0 && (
                <Typography variant="body2" color="text.secondary">
                  No markers found.
                </Typography>
              )}
            </Box>
          </>
        )}
      </CardContent>

      {/* Bulk Import Dialog */}
      <Dialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>Bulk Import into {subTab}.jsonl</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            Paste JSONL lines (
            <code>{`{"category":"coding","prompt":"..."}`}</code> or{" "}
            <code>{`{"text":"..."}`}</code>) or plain text (one prompt per line,
            optionally prefixed with <code>[category]</code>). Imported prompts
            are appended to the workspace.
          </Typography>
          <TextField
            fullWidth
            multiline
            minRows={8}
            maxRows={16}
            size="small"
            placeholder={`{"category":"coding","prompt":"Write a C++20 binary search."}\n[math] Prove that sqrt(2) is irrational.`}
            value={importRaw}
            onChange={(e) => setImportRaw(e.target.value)}
          />
        </DialogContent>
        <DialogActions sx={{ px: 2, pb: 2 }}>
          <Button variant="outlined" onClick={() => setImportOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="contained"
            disabled={importing || !importRaw.trim()}
            onClick={() => void handleImport()}
          >
            {importing ? "Importing..." : "Append Prompts"}
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
};

export default DatasetEditorPanel;
