import React, { useEffect, useMemo, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  Slider,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import LayersIcon from "@mui/icons-material/Layers";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import SaveIcon from "@mui/icons-material/Save";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import BlockIcon from "@mui/icons-material/Block";
import SyncIcon from "@mui/icons-material/Sync";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
import { FlexAbliterateStatus } from "../../types/flexAbliterate";
import {
  findOverlappingLoraIds,
  formatApiError,
  isNoneLoraSpec,
  parseLoraSpec,
} from "../flex/loraSpecUtils";

interface LoraStackerCardProps {
  instanceId: string;
  flexStatus: FlexAbliterateStatus | null;
  disabled: boolean;
  onStatusUpdated: (status: FlexAbliterateStatus) => void;
  onRefreshStatus: () => Promise<void>;
}

const LoraStackerCard: React.FC<LoraStackerCardProps> = ({
  instanceId,
  flexStatus,
  disabled,
  onStatusUpdated,
  onRefreshStatus,
}) => {
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [scales, setScales] = useState<Record<string, number>>({});
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFolder, setExportFolder] = useState("");
  const [copiedAlias, setCopiedAlias] = useState(false);
  const [alert, setAlert] = useState<{
    severity: "success" | "error" | "info" | "warning";
    message: string;
  } | null>(null);

  const activeModel = flexStatus?.active_model || "";

  const activeModelLoras = useMemo(() => {
    return (flexStatus?.loaded_loras || []).filter(
      (l) => !activeModel || l.model_id === activeModel,
    );
  }, [flexStatus?.loaded_loras, activeModel]);

  const syncFromActiveOverlay = () => {
    const parsed = parseLoraSpec(flexStatus?.active_lora);
    const nextSelected: Record<string, boolean> = {};
    const nextScales: Record<string, number> = {};
    for (const entry of parsed) {
      nextSelected[entry.id] = true;
      nextScales[entry.id] = entry.scale;
    }
    setSelectedIds(nextSelected);
    setScales((prev) => ({ ...prev, ...nextScales }));
  };

  // Initialize from active_lora once when model changes or first loaded
  useEffect(() => {
    syncFromActiveOverlay();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instanceId, activeModel]);

  const stackSpec = useMemo(() => {
    const parts: string[] = [];
    for (const lora of activeModelLoras) {
      if (!selectedIds[lora.id]) continue;
      const scale = scales[lora.id] ?? 1.0;
      parts.push(`${lora.id}:${scale.toFixed(2)}`);
    }
    return parts.join(",");
  }, [activeModelLoras, selectedIds, scales]);

  const overlapWithBaked = useMemo(() => {
    if (!flexStatus || !stackSpec) return [];
    return findOverlappingLoraIds(flexStatus.merged_lora, stackSpec);
  }, [flexStatus, stackSpec]);

  const virtualModelAlias =
    activeModel && stackSpec ? `${activeModel}@${stackSpec}` : "";

  const toggleLora = (id: string, checked: boolean) => {
    setSelectedIds((prev) => ({ ...prev, [id]: checked }));
    if (checked && scales[id] === undefined) {
      setScales((prev) => ({ ...prev, [id]: 1.0 }));
    }
  };

  const handleScaleChange = (id: string, value: number) => {
    setScales((prev) => ({ ...prev, [id]: value }));
  };

  const selectOverlaySpec = async (spec: string): Promise<boolean> => {
    const res = await fetch("/api/flex/abliterate/loras/select", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        instance_id: instanceId,
        lora: spec,
        model_id: activeModel || undefined,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setAlert({
        severity: "error",
        message: formatApiError(data, `Select LoRA failed (HTTP ${res.status})`),
      });
      return false;
    }
    if (data?.ok) {
      onStatusUpdated(data as FlexAbliterateStatus);
    } else {
      await onRefreshStatus();
    }
    return true;
  };

  const handleApplyLive = async () => {
    if (!stackSpec || !instanceId) return;
    setBusyAction("apply");
    setAlert(null);
    try {
      const ok = await selectOverlaySpec(stackSpec);
      if (ok) {
        setAlert({
          severity: "success",
          message: `Applied live GPU overlay stack: ${stackSpec}`,
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisableOverlay = async () => {
    if (!instanceId) return;
    setBusyAction("disable");
    setAlert(null);
    try {
      const ok = await selectOverlaySpec("none");
      if (ok) {
        setAlert({
          severity: "info",
          message: "Disabled live GPU LoRA overlay (reverted to none).",
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmExportStack = async () => {
    if (!stackSpec || !instanceId) return;
    const folder = exportFolder.trim();
    setExportOpen(false);
    setBusyAction("export");
    setAlert(null);

    try {
      // Ensure the active stacked combination matches our spec before calling save with empty id
      if (flexStatus?.active_lora !== stackSpec) {
        const applied = await selectOverlaySpec(stackSpec);
        if (!applied) return;
      }

      let outDir: string | undefined;
      if (folder) {
        if (folder.includes("/") || folder.includes("\\")) {
          outDir = folder;
        } else if (flexStatus?.loras_dir) {
          const sep = flexStatus.loras_dir.includes("\\") ? "\\" : "/";
          outDir = `${flexStatus.loras_dir.replace(/[\\/]+$/, "")}${sep}${folder}`;
        } else {
          outDir = folder;
        }
      }

      const res = await fetch("/api/flex/abliterate/loras/save", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instance_id: instanceId,
          id: "",
          out_dir: outDir,
          model_id: activeModel || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAlert({
          severity: "error",
          message: formatApiError(data, `Export stack failed (HTTP ${res.status})`),
        });
        return;
      }
      setAlert({
        severity: "success",
        message:
          typeof data.saved_dir === "string"
            ? `Exported combined stack as PEFT LoRA to ${data.saved_dir}`
            : "Exported combined stack as single PEFT LoRA.",
      });
      await onRefreshStatus();
    } catch (err) {
      setAlert({
        severity: "error",
        message: err instanceof Error ? err.message : "Export stack failed",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleBakeStack = async () => {
    if (!stackSpec || !instanceId || !activeModel) return;
    setBusyAction("bake");
    setAlert(null);
    try {
      const res = await fetch("/api/flex/switch", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instance_id: instanceId,
          model: activeModel,
          lora: stackSpec,
          merge_on_load: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAlert({
          severity: "error",
          message: formatApiError(data, `Bake reload failed (HTTP ${res.status})`),
        });
        return;
      }
      setAlert({
        severity: "info",
        message: `Reloading ${activeModel} and baking "${stackSpec}" into VRAM (0.00% runtime overhead)...`,
      });
      await onRefreshStatus();
    } catch (err) {
      setAlert({
        severity: "error",
        message: err instanceof Error ? err.message : "Bake stack request failed",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyAlias = async () => {
    if (!virtualModelAlias) return;
    try {
      await navigator.clipboard.writeText(virtualModelAlias);
      setCopiedAlias(true);
      setTimeout(() => setCopiedAlias(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <Card
      sx={{
        bgcolor: "background.paper",
        boxShadow: "0 2px 4px rgba(0,0,0,0.05), 0 4px 12px rgba(0,0,0,0.05)",
      }}
    >
      <CardContent sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 1,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
            <LayersIcon color="primary" />
            <Box>
              <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                Multi-LoRA Linear Stacker
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Combine multiple loaded adapters with custom scales (0.00 to
                2.00), export the merged stack to PEFT, or bake it into VRAM on
                reload.
              </Typography>
            </Box>
          </Box>

          <Button
            size="small"
            variant="outlined"
            startIcon={<SyncIcon fontSize="small" />}
            disabled={activeModelLoras.length === 0}
            onClick={syncFromActiveOverlay}
          >
            Sync from Active Overlay
          </Button>
        </Box>

        {alert && (
          <Alert severity={alert.severity} onClose={() => setAlert(null)}>
            {alert.message}
          </Alert>
        )}

        {overlapWithBaked.length > 0 && (
          <Alert severity="warning" icon={<WarningAmberIcon />}>
            <strong>Double-application warning:</strong>{" "}
            <code>{overlapWithBaked.join(", ")}</code> is already baked into
            base weights (<code>merged_lora: {flexStatus?.merged_lora}</code>).
            Applying it as a live overlay would double-apply it.
          </Alert>
        )}

        {activeModelLoras.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            Load one or more LoRAs for{" "}
            <strong>{activeModel || "the active model"}</strong> below (or
            activate an ARA trial) to build a weighted LoRA stack.
          </Typography>
        ) : (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
            {activeModelLoras.map((lora) => {
              const checked = Boolean(selectedIds[lora.id]);
              const scale = scales[lora.id] ?? 1.0;

              return (
                <Box
                  key={lora.id}
                  sx={{
                    px: 1.25,
                    py: 0.75,
                    borderRadius: 1,
                    border: "1px solid",
                    borderColor: checked ? "primary.main" : "divider",
                    bgcolor: "action.hover",
                    display: "flex",
                    alignItems: "center",
                    gap: 1.5,
                    flexWrap: "wrap",
                  }}
                >
                  <Box
                    sx={{
                      display: "flex",
                      alignItems: "center",
                      minWidth: 190,
                      gap: 0.5,
                    }}
                  >
                    <Checkbox
                      size="small"
                      checked={checked}
                      disabled={disabled || Boolean(busyAction)}
                      onChange={(e) => toggleLora(lora.id, e.target.checked)}
                    />
                    <Box sx={{ minWidth: 0 }}>
                      <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap>
                        {lora.id}
                      </Typography>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        sx={{ fontFamily: "monospace" }}
                      >
                        r={lora.rank} | {lora.source}
                      </Typography>
                    </Box>
                  </Box>

                  <Box sx={{ flex: 1, minWidth: 180, px: 1 }}>
                    <Slider
                      size="small"
                      min={0}
                      max={2}
                      step={0.05}
                      value={scale}
                      disabled={!checked || disabled || Boolean(busyAction)}
                      onChange={(_e, val) =>
                        handleScaleChange(lora.id, Number(val))
                      }
                      valueLabelDisplay="auto"
                    />
                  </Box>

                  <Chip
                    label={scale.toFixed(2)}
                    size="small"
                    color={checked ? "primary" : "default"}
                    variant={checked ? "filled" : "outlined"}
                    sx={{
                      width: 60,
                      fontFamily: "monospace",
                      fontWeight: 600,
                    }}
                  />
                </Box>
              );
            })}
          </Box>
        )}

        {/* Live Spec Preview & Virtual Model Alias */}
        <Box
          sx={{
            p: 1.25,
            borderRadius: 1,
            bgcolor: "action.hover",
            border: "1px solid",
            borderColor: "divider",
            display: "flex",
            flexDirection: "column",
            gap: 0.75,
          }}
        >
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 1,
              flexWrap: "wrap",
            }}
          >
            <Typography variant="caption" color="text.secondary">
              Resulting Spec:{" "}
              <Box
                component="code"
                sx={{
                  fontFamily: "monospace",
                  fontWeight: 600,
                  color: "text.primary",
                }}
              >
                {stackSpec || "none"}
              </Box>
            </Typography>
            {virtualModelAlias && (
              <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                <Typography variant="caption" color="text.secondary">
                  OpenAI Alias:{" "}
                  <Box
                    component="code"
                    sx={{ fontFamily: "monospace", color: "primary.main" }}
                  >
                    {virtualModelAlias}
                  </Box>
                </Typography>
                <Tooltip
                  title={
                    copiedAlias
                      ? "Copied!"
                      : "Copy virtual model alias for OpenAI clients"
                  }
                >
                  <IconButton
                    size="small"
                    onClick={() => void handleCopyAlias()}
                  >
                    <ContentCopyIcon sx={{ fontSize: 15 }} />
                  </IconButton>
                </Tooltip>
              </Box>
            )}
          </Box>
        </Box>

        <Divider />

        {/* Action Buttons */}
        <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
          <Button
            size="small"
            variant="contained"
            color="info"
            startIcon={<PlayArrowIcon fontSize="small" />}
            disabled={!stackSpec || disabled || Boolean(busyAction)}
            onClick={() => void handleApplyLive()}
          >
            {busyAction === "apply"
              ? "Applying..."
              : "Apply Live (GPU Overlay)"}
          </Button>

          <Button
            size="small"
            variant="outlined"
            startIcon={<SaveIcon fontSize="small" />}
            disabled={!stackSpec || disabled || Boolean(busyAction)}
            onClick={() => {
              setExportFolder("");
              setExportOpen(true);
            }}
          >
            {busyAction === "export"
              ? "Exporting..."
              : "Export Combined Stack as PEFT"}
          </Button>

          <Button
            size="small"
            variant="contained"
            color="success"
            startIcon={<SwapHorizIcon fontSize="small" />}
            disabled={
              !stackSpec || !activeModel || disabled || Boolean(busyAction)
            }
            onClick={() => void handleBakeStack()}
          >
            {busyAction === "bake"
              ? "Starting Bake..."
              : "Bake Stack into VRAM (Reload)"}
          </Button>

          <Button
            size="small"
            variant="outlined"
            color="inherit"
            startIcon={<BlockIcon fontSize="small" />}
            disabled={
              disabled ||
              Boolean(busyAction) ||
              isNoneLoraSpec(flexStatus?.active_lora)
            }
            onClick={() => void handleDisableOverlay()}
          >
            Disable Overlay (none)
          </Button>
        </Box>
      </CardContent>

      {/* Export Combined Stack Modal */}
      <Dialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>Export Combined Stack as PEFT LoRA</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            Activates <code>{stackSpec}</code> and exports the combined stack to
            a single HuggingFace PEFT folder (
            <code>adapter_model.safetensors</code>,{" "}
            <code>adapter_config.json</code>, <code>SHA256SUMS.txt</code>).
          </Typography>
          <TextField
            autoFocus
            fullWidth
            size="small"
            label="Output folder name or path (optional)"
            placeholder={
              activeModel ? `${activeModel}_stacked_lora` : "stacked_lora"
            }
            value={exportFolder}
            onChange={(e) => setExportFolder(e.target.value)}
            helperText={
              flexStatus?.loras_dir
                ? `Relative names save under ${flexStatus.loras_dir}.`
                : "Leave blank for server default in --loras-dir."
            }
          />
        </DialogContent>
        <DialogActions sx={{ px: 2, pb: 2 }}>
          <Button variant="outlined" onClick={() => setExportOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={() => void handleConfirmExportStack()}
          >
            Export Stack
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
};

export default LoraStackerCard;
