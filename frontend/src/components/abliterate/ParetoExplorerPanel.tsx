import React, { useMemo, useState } from "react";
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
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip as MuiTooltip,
  Typography,
  useTheme,
} from "@mui/material";
import {
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from "recharts";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import ScienceIcon from "@mui/icons-material/Science";
import SaveIcon from "@mui/icons-material/Save";
import {
  FlexAbliterateStatus,
  FlexParetoTrial,
} from "../../types/flexAbliterate";
import { formatApiError } from "../flex/loraSpecUtils";

interface ParetoExplorerPanelProps {
  instanceId: string;
  flexStatus: FlexAbliterateStatus | null;
  onStatusUpdated: (status: FlexAbliterateStatus) => void;
  onRefreshStatus: () => Promise<void>;
  onTestTrialInSandbox: (loraId: string) => void;
}

interface PlotPoint {
  trial_id: number;
  kl: number;
  secondary: number;
  secondaryKey: string;
  trial: FlexParetoTrial;
}

function getSecondaryObjective(trial: FlexParetoTrial): {
  key: string;
  value: number;
  isRate: boolean;
} {
  const obj = trial.objectives || {};
  if (typeof obj.Refusals === "number") {
    return { key: "Refusals", value: obj.Refusals, isRate: true };
  }
  if (typeof obj.Length === "number") {
    return { key: "Length", value: obj.Length, isRate: false };
  }
  const otherKey = Object.keys(obj).find((k) => k !== "KL") || "Refusals";
  return {
    key: otherKey,
    value: typeof obj[otherKey] === "number" ? obj[otherKey] : 0,
    isRate: otherKey.toLowerCase().includes("refusal"),
  };
}

function fmtNum(val: number | undefined, digits = 3): string {
  if (typeof val !== "number" || !Number.isFinite(val)) return "-";
  return val.toFixed(digits);
}

const ParetoTooltip: React.FC<{
  active?: boolean;
  payload?: Array<{ payload?: PlotPoint }>;
  isRate: boolean;
}> = ({ active, payload, isRate }) => {
  if (!active || !payload || !payload[0]?.payload) return null;
  const pt = payload[0].payload;
  const p = pt.trial.params || {};

  return (
    <Box
      sx={{
        p: 1.25,
        borderRadius: 1,
        bgcolor: "background.paper",
        border: "1px solid",
        borderColor: "divider",
        boxShadow: 3,
        maxWidth: 280,
      }}
    >
      <Typography variant="subtitle2" sx={{ fontWeight: 700, mb: 0.5 }}>
        Trial #{pt.trial_id}
      </Typography>
      <Typography variant="caption" sx={{ display: "block", fontFamily: "monospace" }}>
        KL: {fmtNum(pt.kl, 4)} | {pt.secondaryKey}:{" "}
        {isRate ? `${(pt.secondary * 100).toFixed(1)}%` : fmtNum(pt.secondary, 1)}
      </Typography>
      <Box sx={{ mt: 0.75, fontFamily: "monospace", fontSize: "0.7rem", color: "text.secondary" }}>
        {p.start_layer_index !== undefined && p.end_layer_index !== undefined && (
          <div>
            Layers: [{Math.round(p.start_layer_index)}..
            {Math.round(p.end_layer_index)})
          </div>
        )}
        {p.preserve_good_behavior_weight !== undefined && (
          <div>Good Wt: {fmtNum(p.preserve_good_behavior_weight, 4)}</div>
        )}
        {p.steer_bad_behavior_weight !== undefined && (
          <div>Steer Wt: {fmtNum(p.steer_bad_behavior_weight, 5)}</div>
        )}
        {p.overcorrect_relative_weight !== undefined && (
          <div>Overcorrect: {fmtNum(p.overcorrect_relative_weight, 4)}</div>
        )}
        {p.neighbor_count !== undefined && (
          <div>k-NN: {Math.round(p.neighbor_count)}</div>
        )}
      </Box>
    </Box>
  );
};

const ParetoExplorerPanel: React.FC<ParetoExplorerPanelProps> = ({
  instanceId,
  flexStatus,
  onStatusUpdated,
  onRefreshStatus,
  onTestTrialInSandbox,
}) => {
  const theme = useTheme();
  const [selectedTrialId, setSelectedTrialId] = useState<number | null>(null);
  const [busyTrialId, setBusyTrialId] = useState<number | null>(null);
  const [saveModalTrial, setSaveModalTrial] = useState<FlexParetoTrial | null>(
    null,
  );
  const [saveFolder, setSaveFolder] = useState("");
  const [alert, setAlert] = useState<{
    severity: "success" | "error" | "info";
    message: string;
  } | null>(null);

  const liveJob = flexStatus?.job;
  const livePareto = liveJob?.pareto_trials || [];
  const savedSweep =
    livePareto.length === 0 ? flexStatus?.last_saved_sweep ?? null : null;
  const isShowingSavedSnapshot = Boolean(
    savedSweep && savedSweep.job.pareto_trials.length > 0,
  );
  const job = isShowingSavedSnapshot ? savedSweep!.job : liveJob;
  const paretoTrials = job?.pareto_trials || [];
  const activeTrialId = isShowingSavedSnapshot
    ? null
    : (liveJob?.active_trial_id ?? null);
  const jobRunning = Boolean(liveJob?.running);
  const trialActionsDisabled =
    jobRunning || busyTrialId !== null || isShowingSavedSnapshot;

  const { points, secondaryLabel, isRate } = useMemo(() => {
    if (paretoTrials.length === 0) {
      return { points: [] as PlotPoint[], secondaryLabel: "Refusals", isRate: true };
    }
    const firstSec = getSecondaryObjective(paretoTrials[0]);
    const pts: PlotPoint[] = paretoTrials
      .map((t) => {
        const sec = getSecondaryObjective(t);
        const kl =
          typeof t.objectives?.KL === "number" ? t.objectives.KL : 0;
        return {
          trial_id: t.trial_id,
          kl,
          secondary: sec.value,
          secondaryKey: sec.key,
          trial: t,
        };
      })
      .sort((a, b) => a.kl - b.kl);

    return {
      points: pts,
      secondaryLabel: firstSec.key,
      isRate: firstSec.isRate,
    };
  }, [paretoTrials]);

  const activateTrial = async (
    trialId: number,
  ): Promise<{ ok: boolean; loraId: string }> => {
    const loraId = `trial_${trialId}`;
    setBusyTrialId(trialId);
    setAlert(null);
    try {
      const res = await fetch("/api/flex/abliterate/trials/activate", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instance_id: instanceId,
          trial_id: trialId,
          lora_id: loraId,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAlert({
          severity: "error",
          message: formatApiError(
            data,
            `Failed to activate trial #${trialId} (HTTP ${res.status})`,
          ),
        });
        return { ok: false, loraId };
      }
      if (data?.ok) {
        onStatusUpdated(data as FlexAbliterateStatus);
      } else {
        await onRefreshStatus();
      }
      setAlert({
        severity: "success",
        message: `Activated trial #${trialId} as live GPU overlay "${loraId}" (in-memory only until saved to disk).`,
      });
      return { ok: true, loraId };
    } catch (err) {
      setAlert({
        severity: "error",
        message:
          err instanceof Error ? err.message : "Failed to activate trial",
      });
      return { ok: false, loraId };
    } finally {
      setBusyTrialId(null);
    }
  };

  const handleTestInSandbox = async (trialId: number) => {
    const loraId = `trial_${trialId}`;
    const alreadyLoaded = (flexStatus?.loaded_loras || []).some(
      (l) =>
        l.id === loraId &&
        (!flexStatus?.active_model || l.model_id === flexStatus.active_model),
    );
    if (!alreadyLoaded) {
      const res = await activateTrial(trialId);
      if (!res.ok) return;
    }
    onTestTrialInSandbox(loraId);
  };

  const handleConfirmSavePeft = async () => {
    if (!saveModalTrial) return;
    const trialId = saveModalTrial.trial_id;
    const loraId = `trial_${trialId}`;
    const folder = saveFolder.trim();
    setSaveModalTrial(null);

    const alreadyLoaded = (flexStatus?.loaded_loras || []).some(
      (l) =>
        l.id === loraId &&
        (!flexStatus?.active_model || l.model_id === flexStatus.active_model),
    );

    if (!alreadyLoaded) {
      const act = await activateTrial(trialId);
      if (!act.ok) return;
    }

    setBusyTrialId(trialId);
    setAlert(null);
    try {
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
          id: loraId,
          out_dir: outDir,
          model_id: flexStatus?.active_model || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAlert({
          severity: "error",
          message: formatApiError(data, `Save failed (HTTP ${res.status})`),
        });
        return;
      }
      setAlert({
        severity: "success",
        message:
          typeof data.saved_dir === "string"
            ? `Saved trial #${trialId} PEFT LoRA to ${data.saved_dir}`
            : `Saved trial #${trialId} PEFT LoRA to disk.`,
      });
      await onRefreshStatus();
    } catch (err) {
      setAlert({
        severity: "error",
        message: err instanceof Error ? err.message : "Failed to save PEFT LoRA",
      });
    } finally {
      setBusyTrialId(null);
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
          <Box>
            <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
              Pareto Frontier Explorer ({points.length} trial
              {points.length === 1 ? "" : "s"})
            </Typography>
            <Typography variant="caption" color="text.secondary">
              Lower-left is optimal: low KL (preserves original intelligence) and
              low {secondaryLabel}. Click a point to highlight its row.
            </Typography>
          </Box>
          {activeTrialId !== null && (
            <Chip
              label={`Active GPU Trial: #${activeTrialId}`}
              size="small"
              color="success"
              sx={{ fontWeight: 600 }}
            />
          )}
        </Box>

        {isShowingSavedSnapshot && savedSweep && (
          <Alert severity="info">
            Showing last saved sweep snapshot for{" "}
            <strong>{savedSweep.model_id || "model"}</strong> (saved{" "}
            {new Date(savedSweep.saved_at).toLocaleString()}). The live in-memory
            ARA session on <code>flex-cli</code> is no longer loaded — to
            activate or export these trials, check{" "}
            <strong>Resume from existing journal.jsonl</strong> above with the
            same workspace and trial count, then click{" "}
            <strong>Start Sweep</strong> (re-captures activations without
            re-running completed trials).
          </Alert>
        )}

        {alert && (
          <Alert severity={alert.severity} onClose={() => setAlert(null)}>
            {alert.message}
          </Alert>
        )}

        {points.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            No Pareto trials reported yet. Start a sweep above — Pareto points
            appear here as trials complete.
          </Typography>
        ) : (
          <>
            {/* Interactive 2D Scatter Plot */}
            <Box sx={{ width: "100%", height: 290 }}>
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart
                  margin={{ top: 12, right: 24, bottom: 24, left: 12 }}
                >
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke={theme.palette.divider}
                  />
                  <XAxis
                    type="number"
                    dataKey="kl"
                    name="KL"
                    tick={{ fontSize: 11, fill: theme.palette.text.secondary }}
                    label={{
                      value: "KL Divergence (lower = closer to base model)",
                      position: "insideBottom",
                      offset: -12,
                      style: {
                        fontSize: 11,
                        fill: theme.palette.text.secondary,
                      },
                    }}
                  />
                  <YAxis
                    type="number"
                    dataKey="secondary"
                    name={secondaryLabel}
                    tickFormatter={(v: number) =>
                      isRate ? `${(v * 100).toFixed(0)}%` : String(Math.round(v))
                    }
                    tick={{ fontSize: 11, fill: theme.palette.text.secondary }}
                    label={{
                      value: isRate ? `${secondaryLabel} %` : secondaryLabel,
                      angle: -90,
                      position: "insideLeft",
                      style: {
                        fontSize: 11,
                        fill: theme.palette.text.secondary,
                      },
                    }}
                  />
                  <RechartsTooltip
                    cursor={{ strokeDasharray: "3 3" }}
                    content={<ParetoTooltip isRate={isRate} />}
                  />
                  <Scatter
                    name="Pareto Trials"
                    data={points}
                    onClick={(entry: unknown) => {
                      const item = entry as {
                        trial_id?: number;
                        payload?: PlotPoint;
                      };
                      const id = item?.trial_id ?? item?.payload?.trial_id;
                      if (typeof id === "number") {
                        setSelectedTrialId(id);
                      }
                    }}
                    style={{ cursor: "pointer" }}
                  >
                    {points.map((pt) => {
                      const isActive = pt.trial_id === activeTrialId;
                      const isSelected = pt.trial_id === selectedTrialId;
                      const fill = isActive
                        ? theme.palette.success.main
                        : isSelected
                          ? theme.palette.warning.main
                          : theme.palette.primary.main;
                      return (
                        <Cell
                          key={`pt-${pt.trial_id}`}
                          fill={fill}
                          stroke={
                            isSelected || isActive
                              ? theme.palette.common.white
                              : "none"
                          }
                          strokeWidth={isSelected || isActive ? 2 : 0}
                        />
                      );
                    })}
                  </Scatter>
                </ScatterChart>
              </ResponsiveContainer>
            </Box>

            {/* Pareto Trial Action Table */}
            <TableContainer sx={{ maxHeight: 380 }}>
              <Table size="small" stickyHeader>
                <TableHead>
                  <TableRow>
                    <TableCell>Trial #</TableCell>
                    <TableCell align="right">
                      {isRate ? `${secondaryLabel} %` : secondaryLabel}
                    </TableCell>
                    <TableCell align="right">KL</TableCell>
                    <TableCell>Layers</TableCell>
                    <TableCell align="right">Good Wt</TableCell>
                    <TableCell align="right">Steer Wt</TableCell>
                    <TableCell align="right">Overcorrect</TableCell>
                    <TableCell align="right">k-NN</TableCell>
                    <TableCell align="right">Actions</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {points.map((pt) => {
                    const p = pt.trial.params || {};
                    const isActive = pt.trial_id === activeTrialId;
                    const isSelected = pt.trial_id === selectedTrialId;
                    const rowBusy = busyTrialId === pt.trial_id;

                    return (
                      <TableRow
                        key={pt.trial_id}
                        hover
                        selected={isSelected || isActive}
                        onClick={() => setSelectedTrialId(pt.trial_id)}
                        sx={{ cursor: "pointer" }}
                      >
                        <TableCell sx={{ fontFamily: "monospace", fontWeight: 600 }}>
                          #{pt.trial_id}
                          {isActive && (
                            <Chip
                              label="Active"
                              size="small"
                              color="success"
                              sx={{ ml: 0.75, height: 18, fontSize: "0.65rem" }}
                            />
                          )}
                        </TableCell>
                        <TableCell align="right" sx={{ fontFamily: "monospace" }}>
                          {isRate
                            ? `${(pt.secondary * 100).toFixed(1)}%`
                            : fmtNum(pt.secondary, 1)}
                        </TableCell>
                        <TableCell align="right" sx={{ fontFamily: "monospace" }}>
                          {fmtNum(pt.kl, 4)}
                        </TableCell>
                        <TableCell sx={{ fontFamily: "monospace" }}>
                          {p.start_layer_index !== undefined &&
                          p.end_layer_index !== undefined
                            ? `[${Math.round(p.start_layer_index)}..${Math.round(p.end_layer_index)})`
                            : "-"}
                        </TableCell>
                        <TableCell align="right" sx={{ fontFamily: "monospace" }}>
                          {fmtNum(p.preserve_good_behavior_weight, 3)}
                        </TableCell>
                        <TableCell align="right" sx={{ fontFamily: "monospace" }}>
                          {fmtNum(p.steer_bad_behavior_weight, 4)}
                        </TableCell>
                        <TableCell align="right" sx={{ fontFamily: "monospace" }}>
                          {fmtNum(p.overcorrect_relative_weight, 3)}
                        </TableCell>
                        <TableCell align="right" sx={{ fontFamily: "monospace" }}>
                          {p.neighbor_count !== undefined
                            ? Math.round(p.neighbor_count)
                            : "-"}
                        </TableCell>
                        <TableCell
                          align="right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Box
                            sx={{
                              display: "inline-flex",
                              gap: 0.5,
                              flexWrap: "nowrap",
                            }}
                          >
                            <MuiTooltip title="Materialize trial into GPU-resident LoRA overlay">
                              <span>
                                <Button
                                  size="small"
                                  variant={isActive ? "contained" : "outlined"}
                                  color={isActive ? "success" : "info"}
                                  startIcon={<PlayArrowIcon fontSize="small" />}
                                  disabled={trialActionsDisabled}
                                  onClick={() => void activateTrial(pt.trial_id)}
                                  sx={{ py: 0.2, px: 0.8, fontSize: "0.7rem" }}
                                >
                                  {rowBusy
                                    ? "..."
                                    : isActive
                                      ? "Active"
                                      : "Activate"}
                                </Button>
                              </span>
                            </MuiTooltip>

                            <MuiTooltip title="Open in Sandbox A/B (Baseline vs trial)">
                              <span>
                                <Button
                                  size="small"
                                  variant="outlined"
                                  startIcon={<ScienceIcon fontSize="small" />}
                                  disabled={trialActionsDisabled}
                                  onClick={() =>
                                    void handleTestInSandbox(pt.trial_id)
                                  }
                                  sx={{ py: 0.2, px: 0.8, fontSize: "0.7rem" }}
                                >
                                  Sandbox
                                </Button>
                              </span>
                            </MuiTooltip>

                            <MuiTooltip title="Export trial as PEFT LoRA folder on disk">
                              <span>
                                <Button
                                  size="small"
                                  variant="outlined"
                                  startIcon={<SaveIcon fontSize="small" />}
                                  disabled={trialActionsDisabled}
                                  onClick={() => {
                                    setSaveFolder("");
                                    setSaveModalTrial(pt.trial);
                                  }}
                                  sx={{ py: 0.2, px: 0.8, fontSize: "0.7rem" }}
                                >
                                  Save
                                </Button>
                              </span>
                            </MuiTooltip>
                          </Box>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </TableContainer>
          </>
        )}
      </CardContent>

      {/* Save PEFT Modal */}
      <Dialog
        open={Boolean(saveModalTrial)}
        onClose={() => setSaveModalTrial(null)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>
          Save Trial #{saveModalTrial?.trial_id} as PEFT LoRA
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            Trial adapters exist only in memory until saved. Exporting writes{" "}
            <code>adapter_model.safetensors</code>,{" "}
            <code>adapter_config.json</code>, and <code>SHA256SUMS.txt</code>.
          </Typography>
          <TextField
            autoFocus
            fullWidth
            size="small"
            label="Adapter folder name or path (optional)"
            placeholder={
              saveModalTrial
                ? `${flexStatus?.active_model || "model"}_ara_trial_${saveModalTrial.trial_id}`
                : ""
            }
            value={saveFolder}
            onChange={(e) => setSaveFolder(e.target.value)}
            helperText={
              flexStatus?.loras_dir
                ? `Relative names save inside ${flexStatus.loras_dir}. Leave blank for server default.`
                : "Leave blank for server default in --loras-dir."
            }
          />
        </DialogContent>
        <DialogActions sx={{ px: 2, pb: 2 }}>
          <Button variant="outlined" onClick={() => setSaveModalTrial(null)}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={() => void handleConfirmSavePeft()}
          >
            Save PEFT LoRA
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
};

export default ParetoExplorerPanel;
