import React, { useState } from "react";
import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import DownloadIcon from "@mui/icons-material/Download";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import SaveIcon from "@mui/icons-material/Save";
import BlockIcon from "@mui/icons-material/Block";
import { FlexLoadedLora } from "../../types/flexAbliterate";
import { isNoneLoraSpec, parseLoraSpec } from "./loraSpecUtils";

interface FlexLoraLoadedListProps {
  activeModel: string;
  activeLora: string;
  mergedLora: string;
  lorasDir: string;
  loadedLoras: FlexLoadedLora[];
  availableOnDisk: string[];
  disabled: boolean;
  busyAction: string | null;
  onSelectLora: (loraSpec: string) => Promise<void>;
  onLoadFromDisk: (folder: string, activate: boolean) => Promise<void>;
  onSaveLora: (loraId: string, outDir?: string) => Promise<void>;
  onUnloadLora: (loraId: string, modelId?: string) => Promise<void>;
}

const FlexLoraLoadedList: React.FC<FlexLoraLoadedListProps> = ({
  activeModel,
  activeLora,
  mergedLora,
  lorasDir,
  loadedLoras,
  availableOnDisk,
  disabled,
  busyAction,
  onSelectLora,
  onLoadFromDisk,
  onSaveLora,
  onUnloadLora,
}) => {
  const [showAllModels, setShowAllModels] = useState(false);
  const [saveDialogLora, setSaveDialogLora] = useState<FlexLoadedLora | null>(null);
  const [saveOutDir, setSaveOutDir] = useState("");

  const activeIds = new Set(parseLoraSpec(activeLora).map((e) => e.id));
  const mergedIds = new Set(parseLoraSpec(mergedLora).map((e) => e.id));

  const visibleLoaded = showAllModels
    ? loadedLoras
    : loadedLoras.filter((l) => !activeModel || l.model_id === activeModel);

  const otherModelCount = loadedLoras.length - loadedLoras.filter(
    (l) => !activeModel || l.model_id === activeModel,
  ).length;

  const openSaveDialog = (lora: FlexLoadedLora) => {
    setSaveDialogLora(lora);
    setSaveOutDir("");
  };

  const handleConfirmSave = async () => {
    if (!saveDialogLora) return;
    const targetId = saveDialogLora.id;
    const outDir = saveOutDir.trim() || undefined;
    setSaveDialogLora(null);
    await onSaveLora(targetId, outDir);
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {/* Loaded in-memory LoRAs */}
      <Box>
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 1,
            mb: 1,
          }}
        >
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
            Loaded in Memory ({visibleLoaded.length})
          </Typography>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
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
                    All models (+{otherModelCount})
                  </Typography>
                }
                sx={{ mr: 0 }}
              />
            )}
            {!isNoneLoraSpec(activeLora) && (
              <Button
                size="small"
                variant="outlined"
                color="inherit"
                startIcon={<BlockIcon fontSize="small" />}
                disabled={disabled || Boolean(busyAction)}
                onClick={() => void onSelectLora("none")}
                sx={{ py: 0.25, px: 1, fontSize: "0.72rem" }}
              >
                Disable Overlay
              </Button>
            )}
          </Box>
        </Box>

        {visibleLoaded.length === 0 ? (
          <Typography variant="caption" color="text.secondary">
            No LoRAs currently loaded in memory
            {activeModel && !showAllModels ? ` for ${activeModel}` : ""}.
          </Typography>
        ) : (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
            {visibleLoaded.map((lora) => {
              const isSelected = activeIds.has(lora.id);
              const isBaked = mergedIds.has(lora.id);
              const isUnsavedTrial =
                lora.source === "ara_trial" ||
                lora.source === "abliteration_trial";
              const isForActiveModel =
                !activeModel || lora.model_id === activeModel;

              return (
                <Box
                  key={`${lora.model_id}:${lora.id}`}
                  sx={{
                    p: 1,
                    borderRadius: 1,
                    bgcolor: "action.hover",
                    border: "1px solid",
                    borderColor: isSelected ? "info.main" : "divider",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 1,
                    flexWrap: "wrap",
                  }}
                >
                  <Box sx={{ minWidth: 0, flex: 1 }}>
                    <Box
                      sx={{
                        display: "flex",
                        alignItems: "center",
                        gap: 0.5,
                        flexWrap: "wrap",
                      }}
                    >
                      <Typography variant="body2" sx={{ fontWeight: 600 }}>
                        {lora.id}
                      </Typography>
                      <Chip
                        label={lora.source}
                        size="small"
                        variant="outlined"
                        color={isUnsavedTrial ? "warning" : "default"}
                        sx={{ height: 18, fontSize: "0.65rem" }}
                      />
                      {isUnsavedTrial && (
                        <Tooltip title="In-memory only until saved to disk. Will be lost on restart or next sweep.">
                          <Chip
                            label="Unsaved"
                            size="small"
                            color="warning"
                            sx={{ height: 18, fontSize: "0.65rem" }}
                          />
                        </Tooltip>
                      )}
                      {isSelected && (
                        <Chip
                          label="Overlay Active"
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
                      {showAllModels && lora.model_id && (
                        <Chip
                          label={lora.model_id}
                          size="small"
                          variant="outlined"
                          sx={{ height: 18, fontSize: "0.65rem" }}
                        />
                      )}
                    </Box>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ fontFamily: "monospace", display: "block" }}
                    >
                      r={lora.rank} | {lora.module_count} modules |{" "}
                      {lora.memory_mb.toFixed(1)} MB
                    </Typography>
                  </Box>

                  <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                    <Tooltip
                      title={
                        !isForActiveModel
                          ? `Loaded for ${lora.model_id}, not active model ${activeModel}`
                          : isBaked
                            ? "Warning: this LoRA is already baked into VRAM"
                            : "Activate as live GPU overlay"
                      }
                    >
                      <span>
                        <Button
                          size="small"
                          variant={isSelected ? "contained" : "outlined"}
                          color="info"
                          startIcon={<PlayArrowIcon fontSize="small" />}
                          disabled={
                            disabled ||
                            Boolean(busyAction) ||
                            !isForActiveModel ||
                            isSelected
                          }
                          onClick={() => void onSelectLora(lora.id)}
                          sx={{ minWidth: 0, py: 0.25, px: 0.9, fontSize: "0.7rem" }}
                        >
                          {isSelected ? "Active" : "Overlay"}
                        </Button>
                      </span>
                    </Tooltip>
                    <Tooltip title="Export to PEFT folder on disk">
                      <span>
                        <Button
                          size="small"
                          variant="outlined"
                          startIcon={<SaveIcon fontSize="small" />}
                          disabled={disabled || Boolean(busyAction)}
                          onClick={() => openSaveDialog(lora)}
                          sx={{ minWidth: 0, py: 0.25, px: 0.9, fontSize: "0.7rem" }}
                        >
                          Save
                        </Button>
                      </span>
                    </Tooltip>
                    <Tooltip title="Unload from memory (keeps files on disk)">
                      <span>
                        <Button
                          size="small"
                          variant="outlined"
                          color="error"
                          disabled={disabled || Boolean(busyAction)}
                          onClick={() =>
                            void onUnloadLora(lora.id, lora.model_id || undefined)
                          }
                          sx={{ minWidth: 0, py: 0.25, px: 0.75, fontSize: "0.7rem" }}
                        >
                          <DeleteOutlineIcon fontSize="small" />
                        </Button>
                      </span>
                    </Tooltip>
                  </Box>
                </Box>
              );
            })}
          </Box>
        )}
      </Box>

      {/* Available on disk */}
      <Box>
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 1,
            mb: 0.75,
          }}
        >
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
            Available on Disk ({availableOnDisk.length})
          </Typography>
          {lorasDir && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{
                fontFamily: "monospace",
                overflow: "hidden",
                textOverflow: "ellipsis",
                maxWidth: 260,
              }}
              noWrap
              title={lorasDir}
            >
              {lorasDir}
            </Typography>
          )}
        </Box>

        {availableOnDisk.length === 0 ? (
          <Typography variant="caption" color="text.secondary">
            {lorasDir
              ? "No PEFT adapter folders discovered in --loras-dir."
              : "Server started without --loras-dir or no PEFT adapters found on disk."}
          </Typography>
        ) : (
          <Box sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}>
            {availableOnDisk.map((folder) => {
              const alreadyLoaded = loadedLoras.some(
                (l) =>
                  (!activeModel || l.model_id === activeModel) &&
                  (l.id === folder || l.path.endsWith(`/${folder}`) || l.path.endsWith(`\\${folder}`)),
              );
              return (
                <Box
                  key={folder}
                  sx={{
                    p: 0.9,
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
                  <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                    <Typography
                      variant="body2"
                      sx={{ fontFamily: "monospace", fontWeight: 500 }}
                      noWrap
                      title={folder}
                    >
                      {folder}
                    </Typography>
                    {alreadyLoaded && (
                      <Chip
                        label="Loaded"
                        size="small"
                        color="success"
                        variant="outlined"
                        sx={{ height: 18, fontSize: "0.65rem" }}
                      />
                    )}
                  </Box>
                  <Box sx={{ display: "flex", gap: 0.5 }}>
                    <Button
                      size="small"
                      variant="outlined"
                      startIcon={<DownloadIcon fontSize="small" />}
                      disabled={disabled || Boolean(busyAction)}
                      onClick={() => void onLoadFromDisk(folder, false)}
                      sx={{ minWidth: 0, py: 0.2, px: 0.9, fontSize: "0.7rem" }}
                    >
                      Load
                    </Button>
                    <Button
                      size="small"
                      variant="contained"
                      color="info"
                      startIcon={<PlayArrowIcon fontSize="small" />}
                      disabled={disabled || Boolean(busyAction)}
                      onClick={() => void onLoadFromDisk(folder, true)}
                      sx={{ minWidth: 0, py: 0.2, px: 0.9, fontSize: "0.7rem" }}
                    >
                      Load &amp; Overlay
                    </Button>
                  </Box>
                </Box>
              );
            })}
          </Box>
        )}
      </Box>

      {/* Save PEFT Dialog */}
      <Dialog
        open={Boolean(saveDialogLora)}
        onClose={() => setSaveDialogLora(null)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>Save LoRA to Disk (PEFT)</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            Export <strong>{saveDialogLora?.id}</strong> as HuggingFace PEFT (
            <code>adapter_model.safetensors</code>,{" "}
            <code>adapter_config.json</code>, <code>SHA256SUMS.txt</code>).
          </Typography>
          <TextField
            fullWidth
            size="small"
            label="Output directory (optional)"
            placeholder={
              lorasDir && saveDialogLora
                ? `${lorasDir}/${activeModel}_${saveDialogLora.id}`
                : "Leave blank for server default in --loras-dir"
            }
            value={saveOutDir}
            onChange={(e) => setSaveOutDir(e.target.value)}
            helperText="Leave blank to let flex-cli save under --loras-dir automatically."
          />
        </DialogContent>
        <DialogActions sx={{ px: 2, pb: 2 }}>
          <Button variant="outlined" onClick={() => setSaveDialogLora(null)}>
            Cancel
          </Button>
          <Button variant="contained" onClick={() => void handleConfirmSave()}>
            Save PEFT
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
};

export default FlexLoraLoadedList;
