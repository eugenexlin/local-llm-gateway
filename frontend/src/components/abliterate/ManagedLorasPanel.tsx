import React, { useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import SaveIcon from "@mui/icons-material/Save";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import DownloadIcon from "@mui/icons-material/Download";
import SwapHorizIcon from "@mui/icons-material/SwapHoriz";
import ScienceIcon from "@mui/icons-material/Science";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import {
  FlexAbliterateStatus,
  FlexLoadedLora,
} from "../../types/flexAbliterate";
import {
  formatApiError,
  isNoneLoraSpec,
  parseLoraSpec,
} from "../flex/loraSpecUtils";

interface ManagedLorasPanelProps {
  instanceId: string;
  flexStatus: FlexAbliterateStatus | null;
  disabled: boolean;
  onStatusUpdated: (status: FlexAbliterateStatus) => void;
  onRefreshStatus: () => Promise<void>;
  onTestLoraInSandbox: (loraId: string) => void;
}

const ManagedLorasPanel: React.FC<ManagedLorasPanelProps> = ({
  instanceId,
  flexStatus,
  disabled,
  onStatusUpdated,
  onRefreshStatus,
  onTestLoraInSandbox,
}) => {
  const [showAllModels, setShowAllModels] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [saveTarget, setSaveTarget] = useState<FlexLoadedLora | null>(null);
  const [saveFolder, setSaveFolder] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [alert, setAlert] = useState<{
    severity: "success" | "error" | "info";
    message: string;
  } | null>(null);

  const activeModel = flexStatus?.active_model || "";
  const loadedLoras = flexStatus?.loaded_loras || [];
  const diskFolders = flexStatus?.available_on_disk || [];
  const activeIds = new Set(
    parseLoraSpec(flexStatus?.active_lora).map((e) => e.id),
  );
  const mergedIds = new Set(
    parseLoraSpec(flexStatus?.merged_lora).map((e) => e.id),
  );

  const visibleLoaded = showAllModels
    ? loadedLoras
    : loadedLoras.filter((l) => !activeModel || l.model_id === activeModel);

  const otherModelCount =
    loadedLoras.length -
    loadedLoras.filter((l) => !activeModel || l.model_id === activeModel).length;

  const totalMemoryMb = visibleLoaded.reduce(
    (sum, l) => sum + (Number.isFinite(l.memory_mb) ? l.memory_mb : 0),
    0,
  );

  const runAction = async (
    key: string,
    url: string,
    body: Record<string, unknown>,
    successMsg: (data: Record<string, unknown>) => string,
  ) => {
    if (!instanceId) return;
    setBusyKey(key);
    setAlert(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instance_id: instanceId, ...body }),
      });
      const data = (await res.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      if (!res.ok) {
        setAlert({
          severity: "error",
          message: formatApiError(data, `Action failed (HTTP ${res.status})`),
        });
        return;
      }
      if (data.ok === true && "lora_mode" in data) {
        onStatusUpdated(data as unknown as FlexAbliterateStatus);
      } else {
        await onRefreshStatus();
      }
      setAlert({ severity: "success", message: successMsg(data) });
    } catch (err) {
      setAlert({
        severity: "error",
        message: err instanceof Error ? err.message : "Request failed",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmSave = async () => {
    if (!saveTarget) return;
    const lora = saveTarget;
    const folder = saveFolder.trim();
    setSaveTarget(null);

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

    await runAction(
      `save:${lora.id}`,
      "/api/flex/abliterate/loras/save",
      { id: lora.id, out_dir: outDir, model_id: lora.model_id || activeModel },
      (data) =>
        typeof data.saved_dir === "string"
          ? `Saved "${lora.id}" to ${data.saved_dir}`
          : `Saved "${lora.id}" to disk.`,
    );
  };

  const handleCopyAlias = async (loraId: string) => {
    if (!activeModel) return;
    try {
      await navigator.clipboard.writeText(`${activeModel}@${loraId}`);
      setCopiedId(loraId);
      setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {alert && (
        <Alert severity={alert.severity} onClose={() => setAlert(null)}>
          {alert.message}
        </Alert>
      )}

      {/* Loaded In-Memory LoRAs Table */}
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
            <Box>
              <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                Loaded In-Memory LoRAs ({visibleLoaded.length})
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Registry memory footprint: {totalMemoryMb.toFixed(1)} MB
                {!isNoneLoraSpec(flexStatus?.merged_lora)
                  ? ` | Baked in VRAM: ${flexStatus?.merged_lora}`
                  : ""}
              </Typography>
            </Box>

            {otherModelCount > 0 && (
              <FormControlLabel
                control={
                  <Switch
                    size="small"
                    checked={showAllModels}
                    onChange={(e) => setShowAllModels(e.target.checked)}
                  />
                }
                label={
                  <Typography variant="caption" color="text.secondary">
                    Show other models (+{otherModelCount})
                  </Typography>
                }
              />
            )}
          </Box>

          {visibleLoaded.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              No LoRAs loaded in memory
              {activeModel && !showAllModels ? ` for ${activeModel}` : ""}.
            </Typography>
          ) : (
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>ID</TableCell>
                    {showAllModels && <TableCell>Model</TableCell>}
                    <TableCell>Source</TableCell>
                    <TableCell align="right">Rank</TableCell>
                    <TableCell align="right">Modules</TableCell>
                    <TableCell align="right">RAM/VRAM</TableCell>
                    <TableCell align="right">Actions</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {visibleLoaded.map((lora) => {
                    const isUnsaved =
                      lora.source === "ara_trial" ||
                      lora.source === "abliteration_trial";
                    const isActive = activeIds.has(lora.id);
                    const isBaked = mergedIds.has(lora.id);
                    const isCurrentModel =
                      !activeModel || lora.model_id === activeModel;

                    return (
                      <TableRow key={`${lora.model_id}:${lora.id}`} hover>
                        <TableCell>
                          <Box
                            sx={{
                              display: "flex",
                              alignItems: "center",
                              gap: 0.75,
                              flexWrap: "wrap",
                            }}
                          >
                            <Typography
                              variant="body2"
                              sx={{ fontWeight: 600, fontFamily: "monospace" }}
                            >
                              {lora.id}
                            </Typography>
                            {isActive && (
                              <Chip
                                label="Overlay"
                                size="small"
                                color="info"
                                sx={{ height: 18, fontSize: "0.65rem" }}
                              />
                            )}
                            {isBaked && (
                              <Chip
                                label="Baked"
                                size="small"
                                color="success"
                                sx={{ height: 18, fontSize: "0.65rem" }}
                              />
                            )}
                            {isCurrentModel && activeModel && (
                              <Tooltip
                                title={
                                  copiedId === lora.id
                                    ? "Copied!"
                                    : `Copy OpenAI alias: ${activeModel}@${lora.id}`
                                }
                              >
                                <IconButton
                                  size="small"
                                  onClick={() => void handleCopyAlias(lora.id)}
                                >
                                  <ContentCopyIcon sx={{ fontSize: 14 }} />
                                </IconButton>
                              </Tooltip>
                            )}
                          </Box>
                        </TableCell>
                        {showAllModels && (
                          <TableCell sx={{ fontFamily: "monospace", fontSize: "0.75rem" }}>
                            {lora.model_id}
                          </TableCell>
                        )}
                        <TableCell>
                          <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                            <Chip
                              label={lora.source}
                              size="small"
                              variant="outlined"
                              color={isUnsaved ? "warning" : "default"}
                              sx={{ height: 18, fontSize: "0.66rem" }}
                            />
                            {isUnsaved && (
                              <Tooltip title="In-memory only! Save to disk before restarting flex-cli or starting a new sweep.">
                                <Chip
                                  label="Unsaved"
                                  size="small"
                                  color="warning"
                                  sx={{ height: 18, fontSize: "0.65rem" }}
                                />
                              </Tooltip>
                            )}
                          </Box>
                        </TableCell>
                        <TableCell align="right" sx={{ fontFamily: "monospace" }}>
                          {lora.rank}
                        </TableCell>
                        <TableCell align="right" sx={{ fontFamily: "monospace" }}>
                          {lora.module_count}
                        </TableCell>
                        <TableCell align="right" sx={{ fontFamily: "monospace" }}>
                          {lora.memory_mb.toFixed(1)} MB
                        </TableCell>
                        <TableCell align="right">
                          <Box
                            sx={{
                              display: "inline-flex",
                              gap: 0.5,
                              flexWrap: "nowrap",
                            }}
                          >
                            <Button
                              size="small"
                              variant={isActive ? "contained" : "outlined"}
                              color="info"
                              startIcon={<PlayArrowIcon fontSize="small" />}
                              disabled={
                                disabled ||
                                Boolean(busyKey) ||
                                !isCurrentModel ||
                                isActive
                              }
                              onClick={() =>
                                void runAction(
                                  `select:${lora.id}`,
                                  "/api/flex/abliterate/loras/select",
                                  { lora: lora.id, model_id: activeModel },
                                  () => `Activated overlay "${lora.id}".`,
                                )
                              }
                              sx={{ py: 0.2, px: 0.8, fontSize: "0.7rem" }}
                            >
                              {isActive ? "Active" : "Select"}
                            </Button>

                            {isCurrentModel && (
                              <Button
                                size="small"
                                variant="outlined"
                                startIcon={<ScienceIcon fontSize="small" />}
                                disabled={disabled || Boolean(busyKey)}
                                onClick={() => onTestLoraInSandbox(lora.id)}
                                sx={{ py: 0.2, px: 0.8, fontSize: "0.7rem" }}
                              >
                                Sandbox
                              </Button>
                            )}

                            <Button
                              size="small"
                              variant="outlined"
                              startIcon={<SaveIcon fontSize="small" />}
                              disabled={disabled || Boolean(busyKey)}
                              onClick={() => {
                                setSaveFolder("");
                                setSaveTarget(lora);
                              }}
                              sx={{ py: 0.2, px: 0.8, fontSize: "0.7rem" }}
                            >
                              Save
                            </Button>

                            <Tooltip title="Unload from memory (disk files untouched)">
                              <span>
                                <Button
                                  size="small"
                                  variant="outlined"
                                  color="error"
                                  disabled={disabled || Boolean(busyKey)}
                                  onClick={() =>
                                    void runAction(
                                      `del:${lora.id}`,
                                      "/api/flex/abliterate/loras/delete",
                                      {
                                        id: lora.id,
                                        model_id: lora.model_id || activeModel,
                                      },
                                      () =>
                                        `Unloaded "${lora.id}" from memory.`,
                                    )
                                  }
                                  sx={{ minWidth: 0, py: 0.2, px: 0.7 }}
                                >
                                  <DeleteOutlineIcon fontSize="small" />
                                </Button>
                              </span>
                            </Tooltip>
                          </Box>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </CardContent>
      </Card>

      {/* Available PEFT LoRAs on Disk */}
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
            <Box>
              <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
                Available PEFT LoRAs on Disk ({diskFolders.length})
              </Typography>
              <Typography variant="caption" color="text.secondary">
                Discovered in <code>--loras-dir</code> (external HuggingFace
                PEFT adapters automatically apply <code>lora_alpha / r</code>{" "}
                scaling).
              </Typography>
            </Box>
            {flexStatus?.loras_dir && (
              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ fontFamily: "monospace" }}
              >
                {flexStatus.loras_dir}
              </Typography>
            )}
          </Box>

          {diskFolders.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              No PEFT adapter folders found on disk.
            </Typography>
          ) : (
            <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
              {diskFolders.map((folder) => (
                <Box
                  key={folder}
                  sx={{
                    p: 1,
                    borderRadius: 1,
                    bgcolor: "action.hover",
                    border: "1px solid",
                    borderColor: "divider",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 1,
                    flexWrap: "wrap",
                  }}
                >
                  <Typography
                    variant="body2"
                    sx={{ fontFamily: "monospace", fontWeight: 500 }}
                  >
                    {folder}
                  </Typography>
                  <Box sx={{ display: "flex", gap: 0.75, flexWrap: "wrap" }}>
                    <Button
                      size="small"
                      variant="outlined"
                      startIcon={<DownloadIcon fontSize="small" />}
                      disabled={disabled || Boolean(busyKey)}
                      onClick={() =>
                        void runAction(
                          `load:${folder}`,
                          "/api/flex/abliterate/loras/load",
                          {
                            path: folder,
                            model_id: activeModel || undefined,
                            activate: false,
                            scale: 1.0,
                          },
                          () => `Loaded "${folder}" into memory.`,
                        )
                      }
                      sx={{ py: 0.2, px: 0.9, fontSize: "0.72rem" }}
                    >
                      Load into Memory
                    </Button>

                    <Button
                      size="small"
                      variant="outlined"
                      color="info"
                      startIcon={<PlayArrowIcon fontSize="small" />}
                      disabled={disabled || Boolean(busyKey)}
                      onClick={() =>
                        void runAction(
                          `load-act:${folder}`,
                          "/api/flex/abliterate/loras/load",
                          {
                            path: folder,
                            model_id: activeModel || undefined,
                            activate: true,
                            scale: 1.0,
                          },
                          () => `Loaded and activated "${folder}" on GPU overlay.`,
                        )
                      }
                      sx={{ py: 0.2, px: 0.9, fontSize: "0.72rem" }}
                    >
                      Load &amp; Overlay
                    </Button>

                    <Button
                      size="small"
                      variant="contained"
                      color="success"
                      startIcon={<SwapHorizIcon fontSize="small" />}
                      disabled={disabled || Boolean(busyKey) || !activeModel}
                      onClick={() =>
                        void runAction(
                          `bake:${folder}`,
                          "/api/flex/switch",
                          {
                            model: activeModel,
                            lora: folder,
                            merge_on_load: true,
                          },
                          () =>
                            `Reloading ${activeModel} and baking "${folder}" into VRAM (0.00% overhead)...`,
                        )
                      }
                      sx={{ py: 0.2, px: 0.9, fontSize: "0.72rem" }}
                    >
                      Bake on Reload
                    </Button>
                  </Box>
                </Box>
              ))}
            </Box>
          )}
        </CardContent>
      </Card>

      {/* Virtual Model Routing Info */}
      <Alert severity="info">
        <Typography variant="body2">
          <strong>OpenAI Virtual Model Routing:</strong> Downstream OpenAI API
          clients can target any loaded LoRA or stack without custom headers by
          setting <code>model</code> to{" "}
          <code>{`${activeModel || "<model>"}@<lora_id>`}</code> or{" "}
          <code>{`${activeModel || "<model>"}@a:1.0,b:0.5`}</code>. The gateway
          rewrites the upstream model and injects <code>X-LoRA</code>{" "}
          automatically. Note: per-request <code>X-LoRA</code> acquires an
          exclusive lock on <code>flex-cli</code>; for high-concurrency traffic,
          prefer a global GPU overlay or <strong>Bake on Reload</strong>.
        </Typography>
      </Alert>

      {/* Save Individual LoRA Modal */}
      <Dialog
        open={Boolean(saveTarget)}
        onClose={() => setSaveTarget(null)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>Save &quot;{saveTarget?.id}&quot; to Disk</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            Exports <strong>{saveTarget?.id}</strong> as HuggingFace PEFT (
            <code>adapter_model.safetensors</code>,{" "}
            <code>adapter_config.json</code>, <code>SHA256SUMS.txt</code>).
          </Typography>
          <TextField
            autoFocus
            fullWidth
            size="small"
            label="Output folder name or path (optional)"
            placeholder={
              saveTarget
                ? `${activeModel || "model"}_${saveTarget.id}`
                : "adapter_name"
            }
            value={saveFolder}
            onChange={(e) => setSaveFolder(e.target.value)}
            helperText={
              flexStatus?.loras_dir
                ? `Relative names save inside ${flexStatus.loras_dir}.`
                : "Leave blank for server default."
            }
          />
        </DialogContent>
        <DialogActions sx={{ px: 2, pb: 2 }}>
          <Button variant="outlined" onClick={() => setSaveTarget(null)}>
            Cancel
          </Button>
          <Button variant="contained" onClick={() => void handleConfirmSave()}>
            Save PEFT LoRA
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default ManagedLorasPanel;
