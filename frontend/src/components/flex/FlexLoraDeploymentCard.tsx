import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  Chip,
  CircularProgress,
  Divider,
  FormControl,
  FormControlLabel,
  Grid,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import TuneIcon from "@mui/icons-material/Tune";
import RefreshIcon from "@mui/icons-material/Refresh";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
import { FlexRegisteredModel } from "../../types/flexTelemetry";
import { FlexAbliterateStatus } from "../../types/flexAbliterate";
import FlexLoraLoadedList from "./FlexLoraLoadedList";
import {
  findOverlappingLoraIds,
  formatApiError,
  getLoraModeChipProps,
  isNoneLoraSpec,
} from "./loraSpecUtils";

const CUSTOM_LORA_OPTION = "__custom__";

interface FlexLoraDeploymentCardProps {
  instanceId: string;
  instanceOnline: boolean;
  activeModelId: string | null;
  registeredModels: FlexRegisteredModel[];
  hotSwapInProgress: boolean;
  onModelSwitchTriggered?: () => void;
}

const FlexLoraDeploymentCard: React.FC<FlexLoraDeploymentCardProps> = ({
  instanceId,
  instanceOnline,
  activeModelId,
  registeredModels,
  hotSwapInProgress,
  onModelSwitchTriggered,
}) => {
  const [status, setStatus] = useState<FlexAbliterateStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [unsupported, setUnsupported] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [actionAlert, setActionAlert] = useState<{
    severity: "success" | "error" | "info" | "warning";
    message: string;
  } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Global reload / bake form state
  const [deployModel, setDeployModel] = useState<string>(activeModelId || "");
  const [deployLoraChoice, setDeployLoraChoice] = useState<string>("none");
  const [customLoraSpec, setCustomLoraSpec] = useState<string>("");
  const [mergeOnLoad, setMergeOnLoad] = useState<boolean>(true);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Keep deployModel initialized to the active model when switching instances
  useEffect(() => {
    if (activeModelId) {
      setDeployModel((prev) => {
        const known = registeredModels.some((m) => m.id === prev);
        return known ? prev : activeModelId;
      });
    }
  }, [activeModelId, registeredModels, instanceId]);

  const fetchStatus = useCallback(
    async (showSpinner = false) => {
      if (!instanceId) return;
      if (showSpinner) setLoading(true);
      try {
        const res = await fetch(
          `/api/flex/abliterate/status?id=${encodeURIComponent(instanceId)}`,
          { credentials: "include", cache: "no-store" },
        );
        if (!mountedRef.current) return;

        if (res.status === 404) {
          setUnsupported(true);
          setStatus(null);
          setFetchError(null);
          return;
        }

        const data = await res.json().catch(() => ({}));
        if (!mountedRef.current) return;

        if (!res.ok) {
          setFetchError(
            formatApiError(data, `Failed to load LoRA status (HTTP ${res.status})`),
          );
          return;
        }

        setUnsupported(false);
        setFetchError(null);
        setStatus(data as FlexAbliterateStatus);
      } catch (err) {
        if (!mountedRef.current) return;
        setFetchError(
          err instanceof Error ? err.message : "Failed to fetch LoRA status",
        );
      } finally {
        if (mountedRef.current) setLoading(false);
      }
    },
    [instanceId],
  );

  // Reset and fetch when instance changes
  useEffect(() => {
    setStatus(null);
    setUnsupported(false);
    setFetchError(null);
    setActionAlert(null);
    void fetchStatus(true);
  }, [instanceId, fetchStatus]);

  // Adaptive polling: 2s during active job or switch, 5s otherwise
  const isFastPoll = Boolean(
    status?.job?.running ||
      status?.switch_state?.in_progress ||
      hotSwapInProgress,
  );

  useEffect(() => {
    if (!instanceId || unsupported) return;
    const intervalMs = isFastPoll ? 2000 : 5000;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void fetchStatus(false);
      }
    }, intervalMs);
    return () => clearInterval(timer);
  }, [instanceId, unsupported, isFastPoll, fetchStatus]);

  // Refresh immediately whenever the active model changes via telemetry
  useEffect(() => {
    if (instanceId && activeModelId && !unsupported) {
      void fetchStatus(false);
    }
  }, [activeModelId, instanceId, unsupported, fetchStatus]);

  const modelOptions = useMemo(() => {
    const ids = new Set<string>();
    const list: FlexRegisteredModel[] = [];
    for (const m of registeredModels) {
      if (!ids.has(m.id)) {
        ids.add(m.id);
        list.push(m);
      }
    }
    if (activeModelId && !ids.has(activeModelId)) {
      list.unshift({
        id: activeModelId,
        type: "chat",
        path: "",
        architecture: "",
        format: "",
        size_mb: 0,
        is_active: true,
        status: "loaded",
      });
    }
    return list;
  }, [registeredModels, activeModelId]);

  const selectableLoras = useMemo(() => {
    if (!status) return [];
    const seen = new Set<string>();
    const items: Array<{ value: string; label: string; group: string }> = [];

    for (const l of status.loaded_loras || []) {
      if (!deployModel || l.model_id === deployModel) {
        if (!seen.has(l.id)) {
          seen.add(l.id);
          items.push({
            value: l.id,
            label: `${l.id} (loaded, r=${l.rank})`,
            group: "Loaded",
          });
        }
      }
    }
    for (const folder of status.available_on_disk || []) {
      if (!seen.has(folder)) {
        seen.add(folder);
        items.push({
          value: folder,
          label: `${folder} (disk)`,
          group: "Disk",
        });
      }
    }
    return items;
  }, [status, deployModel]);

  const resolvedLoraSpec =
    deployLoraChoice === CUSTOM_LORA_OPTION
      ? customLoraSpec.trim()
      : deployLoraChoice;

  const jobRunning = Boolean(status?.job?.running);
  const switchInProgress = Boolean(
    status?.switch_state?.in_progress || hotSwapInProgress,
  );
  const controlsDisabled =
    !instanceOnline || jobRunning || switchInProgress || unsupported;

  const runMutation = async (
    actionName: string,
    url: string,
    body: Record<string, unknown>,
    successMessage: (data: Record<string, unknown>) => string,
    triggersSwitch = false,
  ) => {
    setBusyAction(actionName);
    setActionAlert(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instance_id: instanceId, ...body }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) {
        setActionAlert({
          severity: "error",
          message: formatApiError(data, `${actionName} failed (HTTP ${res.status})`),
        });
        return;
      }

      setActionAlert({
        severity: "success",
        message: successMessage(data),
      });

      if (data.ok === true && "lora_mode" in data) {
        setStatus(data as unknown as FlexAbliterateStatus);
      } else {
        await fetchStatus(false);
      }

      if (triggersSwitch && onModelSwitchTriggered) {
        onModelSwitchTriggered();
      }
    } catch (err) {
      setActionAlert({
        severity: "error",
        message:
          err instanceof Error ? err.message : `${actionName} request failed`,
      });
    } finally {
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const handleSelectLora = async (loraSpec: string) => {
    await runMutation(
      "select",
      "/api/flex/abliterate/loras/select",
      { lora: loraSpec, model_id: status?.active_model || undefined },
      () =>
        isNoneLoraSpec(loraSpec)
          ? "Disabled live GPU LoRA overlay."
          : `Activated GPU overlay: ${loraSpec}`,
    );
  };

  const handleLoadFromDisk = async (folder: string, activate: boolean) => {
    await runMutation(
      "load",
      "/api/flex/abliterate/loras/load",
      {
        path: folder,
        model_id: status?.active_model || undefined,
        activate,
        scale: 1.0,
      },
      () =>
        activate
          ? `Loaded and activated ${folder} on GPU overlay.`
          : `Loaded ${folder} into memory.`,
    );
  };

  const handleSaveLora = async (loraId: string, outDir?: string) => {
    await runMutation(
      "save",
      "/api/flex/abliterate/loras/save",
      {
        id: loraId,
        out_dir: outDir,
        model_id: status?.active_model || undefined,
      },
      (data) =>
        typeof data.saved_dir === "string"
          ? `Saved PEFT LoRA to ${data.saved_dir}`
          : `Saved PEFT LoRA ${loraId}.`,
    );
  };

  const handleUnloadLora = async (loraId: string, modelId?: string) => {
    await runMutation(
      "delete",
      "/api/flex/abliterate/loras/delete",
      { id: loraId, model_id: modelId || status?.active_model || undefined },
      () => `Unloaded ${loraId} from memory (disk files preserved).`,
    );
  };

  const handleApplyAndReload = async () => {
    const targetModel = deployModel || status?.active_model || activeModelId;
    if (!targetModel) return;
    const loraToSend = resolvedLoraSpec || "none";
    const willBake = mergeOnLoad && !isNoneLoraSpec(loraToSend);

    await runMutation(
      "switch",
      "/api/flex/switch",
      {
        model: targetModel,
        lora: loraToSend,
        merge_on_load: willBake,
      },
      () =>
        willBake
          ? `Reloading ${targetModel} and baking "${loraToSend}" into VRAM (0.00% overhead)...`
          : isNoneLoraSpec(loraToSend)
            ? `Reloading ${targetModel} with clean base weights...`
            : `Reloading ${targetModel} with GPU overlay "${loraToSend}"...`,
      true,
    );
  };

  const handleRevertToBase = async () => {
    const targetModel = status?.active_model || activeModelId || deployModel;
    if (!targetModel) return;
    await runMutation(
      "revert",
      "/api/flex/switch",
      {
        model: targetModel,
        lora: "none",
        merge_on_load: false,
      },
      () => `Reverting ${targetModel} to clean unmerged base weights...`,
      true,
    );
  };

  const modeChip = getLoraModeChipProps(status?.lora_mode);
  const hasBaked = Boolean(status && !isNoneLoraSpec(status.merged_lora));
  const hasOverlay = Boolean(status && !isNoneLoraSpec(status.active_lora));
  const overlapIds = status
    ? findOverlappingLoraIds(status.merged_lora, status.active_lora)
    : [];

  return (
    <Card
      sx={{
        bgcolor: "background.paper",
        boxShadow: "0 2px 4px rgba(0,0,0,0.05), 0 4px 12px rgba(0,0,0,0.05)",
      }}
    >
      <CardContent>
        {/* Header */}
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 1.5,
            mb: 2,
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
              <TuneIcon />
            </Box>
            <Box>
              <Typography
                variant="subtitle1"
                sx={{ fontWeight: 600, letterSpacing: 0.3, lineHeight: 1.2 }}
              >
                LoRA Status &amp; Global Deployment
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Live GPU overlay control and load-time baked VRAM deployment (
                <code>merge_on_load</code>)
              </Typography>
            </Box>
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, flexWrap: "wrap" }}>
            {status && (
              <>
                <Tooltip title={modeChip.description}>
                  <Chip
                    label={`Mode: ${modeChip.label}`}
                    size="small"
                    color={modeChip.color}
                    sx={{ fontWeight: 600 }}
                  />
                </Tooltip>
                {hasBaked && (
                  <Chip
                    label={`Baked: ${status.merged_lora}`}
                    size="small"
                    color="success"
                    variant="outlined"
                    sx={{ fontFamily: "monospace", fontSize: "0.72rem" }}
                  />
                )}
                {hasOverlay && (
                  <Chip
                    label={`Overlay: ${status.active_lora}`}
                    size="small"
                    color="info"
                    variant="outlined"
                    sx={{ fontFamily: "monospace", fontSize: "0.72rem" }}
                  />
                )}
              </>
            )}
            <Tooltip title="Refresh LoRA status">
              <span>
                <IconButton
                  size="small"
                  onClick={() => void fetchStatus(true)}
                  disabled={loading}
                >
                  <RefreshIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
          </Box>
        </Box>

        {/* Loading / Unsupported / Error States */}
        {loading && !status ? (
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, py: 2 }}>
            <CircularProgress size={18} />
            <Typography variant="body2" color="text.secondary">
              Loading LoRA status from flex-rocm-inference...
            </Typography>
          </Box>
        ) : unsupported ? (
          <Typography variant="body2" color="text.secondary">
            This flex-rocm-inference instance does not expose{" "}
            <code>/v1/abliterate/status</code> yet. Upgrade{" "}
            <code>flex-cli</code> to enable live LoRA overlays and load-time
            baked deployment.
          </Typography>
        ) : (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {fetchError && <Alert severity="error">{fetchError}</Alert>}
            {actionAlert && (
              <Alert
                severity={actionAlert.severity}
                onClose={() => setActionAlert(null)}
              >
                {actionAlert.message}
              </Alert>
            )}

            {/* Double-application warning */}
            {hasBaked && hasOverlay && (
              <Alert severity="warning" icon={<WarningAmberIcon />}>
                {overlapIds.length > 0 ? (
                  <>
                    <strong>Possible double-application detected:</strong>{" "}
                    <code>{overlapIds.join(", ")}</code> is present in both{" "}
                    <strong>Baked LoRA</strong> (<code>{status?.merged_lora}</code>
                    ) and <strong>Live Overlay</strong> (
                    <code>{status?.active_lora}</code>), which applies{" "}
                    <code>W_0 + 2*B*A</code>. Disable the overlay or revert base
                    weights.
                  </>
                ) : (
                  <>
                    Both a <strong>Baked LoRA</strong> (
                    <code>{status?.merged_lora}</code>) and a{" "}
                    <strong>Live Overlay</strong> (
                    <code>{status?.active_lora}</code>) are active
                    simultaneously. Make sure they are distinct adapters.
                  </>
                )}
              </Alert>
            )}

            {/* Active sweep busy banner */}
            {jobRunning && status?.job && (
              <Alert severity="info">
                <strong>
                  {status.job.kind === "extract"
                    ? "Direction extraction"
                    : "ARA sweep"}{" "}
                  in progress
                </strong>{" "}
                ({status.job.phase || status.job.status}
                {status.job.total_trials > 0
                  ? ` — Trial ${status.job.completed_trials} / ${status.job.total_trials}`
                  : ""}
                ). Normal chat inference returns HTTP 503 and LoRA mutations are
                paused until the job finishes.
              </Alert>
            )}

            {/* Background bake / switch status */}
            {status?.switch_state?.in_progress && (
              <Alert severity="info" icon={<CircularProgress size={16} />}>
                {status.switch_state.merge_on_load
                  ? `Baking LoRA "${status.switch_state.lora}" into VRAM and reloading ${status.switch_state.target_model}... Large models may take 15-120+ seconds.`
                  : `Reloading ${status.switch_state.target_model}...`}
              </Alert>
            )}
            {!status?.switch_state?.in_progress &&
              status?.switch_state?.last_error && (
                <Alert severity="error">
                  Last model switch/bake failed:{" "}
                  {status.switch_state.last_error}
                </Alert>
              )}

            {status && (
              <Grid container spacing={2.5}>
                {/* Left Column: Global Model Reload & Bake Form */}
                <Grid size={{ xs: 12, lg: 5 }}>
                  <Box
                    sx={{
                      p: 1.75,
                      borderRadius: 1.5,
                      border: "1px solid",
                      borderColor: "divider",
                      bgcolor: "action.hover",
                      display: "flex",
                      flexDirection: "column",
                      gap: 1.5,
                    }}
                  >
                    <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                      Global Model Reload / Bake LoRA
                    </Typography>

                    <FormControl fullWidth size="small">
                      <InputLabel id="flex-deploy-model-label">Model</InputLabel>
                      <Select
                        labelId="flex-deploy-model-label"
                        label="Model"
                        value={deployModel}
                        disabled={controlsDisabled || Boolean(busyAction)}
                        onChange={(e) => setDeployModel(e.target.value)}
                      >
                        {modelOptions.map((m) => (
                          <MenuItem key={m.id} value={m.id}>
                            {m.id}
                            {m.is_active ? " (active)" : ""}
                          </MenuItem>
                        ))}
                      </Select>
                    </FormControl>

                    <FormControl fullWidth size="small">
                      <InputLabel id="flex-deploy-lora-label">LoRA</InputLabel>
                      <Select
                        labelId="flex-deploy-lora-label"
                        label="LoRA"
                        value={deployLoraChoice}
                        disabled={controlsDisabled || Boolean(busyAction)}
                        onChange={(e) => setDeployLoraChoice(e.target.value)}
                      >
                        <MenuItem value="none">none (Clean Base Model)</MenuItem>
                        {selectableLoras.map((item) => (
                          <MenuItem key={item.value} value={item.value}>
                            {item.label}
                          </MenuItem>
                        ))}
                        <MenuItem value={CUSTOM_LORA_OPTION}>
                          Custom stack / path...
                        </MenuItem>
                      </Select>
                    </FormControl>

                    {deployLoraChoice === CUSTOM_LORA_OPTION && (
                      <TextField
                        fullWidth
                        size="small"
                        label="Custom LoRA spec"
                        placeholder="ara_v1:1.0,anti_slop:0.5"
                        value={customLoraSpec}
                        disabled={controlsDisabled || Boolean(busyAction)}
                        onChange={(e) => setCustomLoraSpec(e.target.value)}
                        helperText="Comma-separated IDs, disk folder names, or absolute paths with optional :scale."
                      />
                    )}

                    <Tooltip title="Bakes W_0 + B*A directly into native BF16/F16/F32/MXFP4 weights on load for 0.00% runtime overhead. Base model files on disk are untouched. Triggers a model reload (falls back to GPU overlay on unsupported GGUF k-quants).">
                      <FormControlLabel
                        control={
                          <Checkbox
                            size="small"
                            checked={mergeOnLoad}
                            disabled={
                              controlsDisabled ||
                              Boolean(busyAction) ||
                              isNoneLoraSpec(resolvedLoraSpec)
                            }
                            onChange={(e) => setMergeOnLoad(e.target.checked)}
                          />
                        }
                        label={
                          <Typography variant="body2">
                            Bake into VRAM on load (<code>merge_on_load</code>)
                          </Typography>
                        }
                      />
                    </Tooltip>

                    <Divider />

                    <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
                      <Button
                        variant="contained"
                        size="small"
                        startIcon={<SwapHorizIcon fontSize="small" />}
                        disabled={
                          controlsDisabled ||
                          Boolean(busyAction) ||
                          !deployModel ||
                          (deployLoraChoice === CUSTOM_LORA_OPTION &&
                            !customLoraSpec.trim())
                        }
                        onClick={() => void handleApplyAndReload()}
                      >
                        {busyAction === "switch"
                          ? "Starting..."
                          : "Apply & Reload Model"}
                      </Button>

                      <Button
                        variant="outlined"
                        size="small"
                        color="inherit"
                        startIcon={<RestartAltIcon fontSize="small" />}
                        disabled={
                          controlsDisabled ||
                          Boolean(busyAction) ||
                          (!hasBaked && !hasOverlay)
                        }
                        onClick={() => void handleRevertToBase()}
                      >
                        Revert to Clean Base Model
                      </Button>
                    </Box>
                  </Box>
                </Grid>

                {/* Right Column: Loaded In-Memory & Disk LoRAs */}
                <Grid size={{ xs: 12, lg: 7 }}>
                  <FlexLoraLoadedList
                    activeModel={status.active_model}
                    activeLora={status.active_lora}
                    mergedLora={status.merged_lora}
                    lorasDir={status.loras_dir}
                    loadedLoras={status.loaded_loras || []}
                    availableOnDisk={status.available_on_disk || []}
                    disabled={controlsDisabled}
                    busyAction={busyAction}
                    onSelectLora={handleSelectLora}
                    onLoadFromDisk={handleLoadFromDisk}
                    onSaveLora={handleSaveLora}
                    onUnloadLora={handleUnloadLora}
                  />
                </Grid>
              </Grid>
            )}
          </Box>
        )}
      </CardContent>
    </Card>
  );
};

export default FlexLoraDeploymentCard;
