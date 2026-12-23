import React, { useEffect, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  Collapse,
  Divider,
  FormControl,
  FormControlLabel,
  Grid,
  InputLabel,
  MenuItem,
  Select,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import StopIcon from "@mui/icons-material/Stop";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import ExpandLessIcon from "@mui/icons-material/ExpandLess";
import AutoGraphIcon from "@mui/icons-material/AutoGraph";
import { FlexAbliterateStatus } from "../../types/flexAbliterate";
import {
  WorkspaceDetail,
  WorkspaceSummary,
} from "../../types/abliterateWorkspace";
import { formatApiError } from "../flex/loraSpecUtils";

type SweepPreset = "ara_refusal" | "ara_contrast" | "ara_terse" | "directional";

interface SweepConfigFormProps {
  instanceId: string;
  flexStatus: FlexAbliterateStatus | null;
  workspaces: WorkspaceSummary[];
  selectedWorkspaceName: string;
  workspace: WorkspaceDetail | null;
  onSelectWorkspace: (name: string) => void;
  onStatusUpdated: (status: FlexAbliterateStatus) => void;
  onRefreshStatus: () => Promise<void>;
}

const SweepConfigForm: React.FC<SweepConfigFormProps> = ({
  instanceId,
  flexStatus,
  workspaces,
  selectedWorkspaceName,
  workspace,
  onSelectWorkspace,
  onStatusUpdated,
  onRefreshStatus,
}) => {
  const [preset, setPreset] = useState<SweepPreset>("ara_refusal");
  const [nTrials, setNTrials] = useState(40);
  const [nStartupTrials, setNStartupTrials] = useState(15);
  const [maxGood, setMaxGood] = useState(24);
  const [maxBad, setMaxBad] = useState(16);
  const [maxTokens, setMaxTokens] = useState(100);
  const [disableThinking, setDisableThinking] = useState(true);
  const [resume, setResume] = useState(false);

  // Contrast steering fields
  const [goodSystem, setGoodSystem] = useState("");
  const [badSystem, setBadSystem] = useState("");
  const [goodPrefix, setGoodPrefix] = useState("");
  const [badPrefix, setBadPrefix] = useState("");

  // Legacy directional fields
  const [directionsPath, setDirectionsPath] = useState("");
  const [rowNormMode, setRowNormMode] = useState("full");
  const [loraRank, setLoraRank] = useState(3);

  // Advanced ARA collapsible
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [araRank, setAraRank] = useState(50);
  const [araSteps, setAraSteps] = useState(5);
  const [araMaxIter, setAraMaxIter] = useState(20);
  const [araPreserveRowNorms, setAraPreserveRowNorms] = useState(true);
  const [seed, setSeed] = useState(42);
  const [autoPrefix, setAutoPrefix] = useState(true);
  const [responsePrefix, setResponsePrefix] = useState("");
  const [disableKl, setDisableKl] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [alert, setAlert] = useState<{
    severity: "success" | "error" | "info" | "warning";
    message: string;
  } | null>(null);

  const jobRunning = Boolean(flexStatus?.job?.running);

  useEffect(() => {
    if (!jobRunning) {
      setStopping(false);
    }
  }, [jobRunning]);

  useEffect(() => {
    if (workspace?.host_paths?.dir) {
      const sep = workspace.host_paths.dir.includes("\\") ? "\\" : "/";
      setDirectionsPath(`${workspace.host_paths.dir}${sep}directions.bin`);
    }
  }, [workspace?.host_paths?.dir]);

  const handleStartSweep = async () => {
    if (!instanceId || !workspace || jobRunning || submitting) return;
    setSubmitting(true);
    setAlert(null);

    const modifier = preset === "directional" ? "abliteration" : "ara";
    const useResponseLength = preset === "ara_terse";

    const body: Record<string, unknown> = {
      instance_id: instanceId,
      workspace: workspace.name,
      modifier,
      good_prompts_path: workspace.host_paths.good,
      bad_prompts_path: workspace.host_paths.bad,
      phrases_path: workspace.host_paths.phrases,
      journal_path: workspace.host_paths.journal,
      resume,
      n_trials: nTrials,
      n_startup_trials: nStartupTrials,
      max_good: maxGood,
      max_bad: maxBad,
      max_tokens: maxTokens,
      seed,
      auto_prefix: autoPrefix,
      response_prefix: responsePrefix,
      disable_thinking: disableThinking,
      use_response_length: useResponseLength,
      disable_kl: disableKl,
    };

    if (modifier === "ara") {
      body.ara_rank = araRank;
      body.ara_steps = araSteps;
      body.ara_max_iter = araMaxIter;
      body.ara_preserve_row_norms = araPreserveRowNorms;
    } else {
      body.directions_path = directionsPath.trim();
      body.row_norm_mode = rowNormMode;
      body.lora_rank = loraRank;
    }

    if (preset === "ara_contrast") {
      if (goodSystem.trim()) body.good_system = goodSystem;
      if (badSystem.trim()) body.bad_system = badSystem;
      if (goodPrefix.trim()) body.good_prefix = goodPrefix;
      if (badPrefix.trim()) body.bad_prefix = badPrefix;
    }

    try {
      const res = await fetch("/api/flex/abliterate/sweep", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAlert({
          severity: "error",
          message: formatApiError(data, `Failed to start sweep (HTTP ${res.status})`),
        });
        return;
      }
      if (data?.ok) {
        onStatusUpdated(data as FlexAbliterateStatus);
      } else {
        await onRefreshStatus();
      }
      setAlert({
        severity: "info",
        message: `Started ${modifier.toUpperCase()} sweep (${nTrials} trials) using workspace "${workspace.name}".`,
      });
    } catch (err) {
      setAlert({
        severity: "error",
        message: err instanceof Error ? err.message : "Failed to start sweep",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleExtractDirections = async () => {
    if (!instanceId || !workspace || jobRunning || submitting) return;
    setSubmitting(true);
    setAlert(null);
    try {
      const res = await fetch("/api/flex/abliterate/extract", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instance_id: instanceId,
          workspace: workspace.name,
          good_prompts_path: workspace.host_paths.good,
          bad_prompts_path: workspace.host_paths.bad,
          out_path: directionsPath.trim() || undefined,
          auto_prefix: autoPrefix,
          response_prefix: responsePrefix,
          projected: true,
          disable_thinking: disableThinking,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAlert({
          severity: "error",
          message: formatApiError(data, `Extract failed (HTTP ${res.status})`),
        });
        return;
      }
      if (data?.ok) {
        onStatusUpdated(data as FlexAbliterateStatus);
      } else {
        await onRefreshStatus();
      }
      setAlert({
        severity: "info",
        message: `Direction extraction started -> ${directionsPath}`,
      });
    } catch (err) {
      setAlert({
        severity: "error",
        message: err instanceof Error ? err.message : "Extract request failed",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleStopJob = async () => {
    if (!instanceId || stopping) return;
    setStopping(true);
    setAlert(null);
    try {
      const res = await fetch("/api/flex/abliterate/stop", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instance_id: instanceId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAlert({
          severity: "error",
          message: formatApiError(data, `Stop failed (HTTP ${res.status})`),
        });
        setStopping(false);
        return;
      }
      setAlert({
        severity: "warning",
        message:
          "Stop requested — job will finish its current prompt/trial and stop cleanly.",
      });
      await onRefreshStatus();
    } catch (err) {
      setAlert({
        severity: "error",
        message: err instanceof Error ? err.message : "Stop request failed",
      });
      setStopping(false);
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
              Sweep Configuration
            </Typography>
            <Typography variant="caption" color="text.secondary">
              Runs Multivariate TPE directly on the live resident model (zero
              reload). Normal chat returns HTTP 503 while a sweep runs.
            </Typography>
          </Box>

          <FormControl size="small" sx={{ minWidth: 210 }}>
            <InputLabel id="sweep-ws-label">Dataset Workspace</InputLabel>
            <Select
              labelId="sweep-ws-label"
              label="Dataset Workspace"
              value={selectedWorkspaceName}
              disabled={jobRunning || workspaces.length === 0}
              onChange={(e) => onSelectWorkspace(e.target.value)}
            >
              {workspaces.map((ws) => (
                <MenuItem key={ws.name} value={ws.name}>
                  {ws.name} ({ws.good_count}g / {ws.bad_count}b)
                </MenuItem>
              ))}
            </Select>
          </FormControl>
        </Box>

        {/* Mode Preset Selector */}
        <Box>
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ display: "block", mb: 0.75 }}
          >
            Sweep Preset
          </Typography>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={preset}
            disabled={jobRunning}
            onChange={(_e, val) => {
              if (val) setPreset(val as SweepPreset);
            }}
            sx={{ flexWrap: "wrap" }}
          >
            <ToggleButton value="ara_refusal">
              Standard ARA (Refusal Removal)
            </ToggleButton>
            <ToggleButton value="ara_contrast">
              Anti-Slop / Contrast Steering
            </ToggleButton>
            <ToggleButton value="ara_terse">
              Tersification (Shorter Replies)
            </ToggleButton>
            <ToggleButton value="directional">
              Legacy Directional Ablation
            </ToggleButton>
          </ToggleButtonGroup>
        </Box>

        {workspace &&
          (workspace.health.good_count === 0 ||
            workspace.health.bad_count === 0) && (
            <Alert severity="warning">
              Workspace <strong>{workspace.name}</strong> has{" "}
              {workspace.health.good_count} good and{" "}
              {workspace.health.bad_count} bad prompts. Add prompts in Tab 1
              before launching a sweep.
            </Alert>
          )}

        {/* Core Controls */}
        <Grid container spacing={1.5}>
          <Grid size={{ xs: 6, sm: 4, md: 2 }}>
            <TextField
              fullWidth
              size="small"
              type="number"
              label="Trials (n_trials)"
              value={nTrials}
              disabled={jobRunning}
              onChange={(e) =>
                setNTrials(Math.max(1, Number(e.target.value) || 40))
              }
            />
          </Grid>
          <Grid size={{ xs: 6, sm: 4, md: 2 }}>
            <TextField
              fullWidth
              size="small"
              type="number"
              label="Startup Trials"
              value={nStartupTrials}
              disabled={jobRunning}
              onChange={(e) =>
                setNStartupTrials(Math.max(1, Number(e.target.value) || 15))
              }
            />
          </Grid>
          <Grid size={{ xs: 6, sm: 4, md: 2 }}>
            <TextField
              fullWidth
              size="small"
              type="number"
              label="Score Good (max)"
              value={maxGood}
              disabled={jobRunning}
              onChange={(e) =>
                setMaxGood(Math.max(1, Number(e.target.value) || 24))
              }
            />
          </Grid>
          <Grid size={{ xs: 6, sm: 4, md: 2 }}>
            <TextField
              fullWidth
              size="small"
              type="number"
              label="Score Bad (max)"
              value={maxBad}
              disabled={jobRunning}
              onChange={(e) =>
                setMaxBad(Math.max(1, Number(e.target.value) || 16))
              }
            />
          </Grid>
          <Grid size={{ xs: 6, sm: 4, md: 2 }}>
            <TextField
              fullWidth
              size="small"
              type="number"
              label="Max Tokens"
              value={maxTokens}
              disabled={jobRunning}
              onChange={(e) =>
                setMaxTokens(Math.max(8, Number(e.target.value) || 100))
              }
            />
          </Grid>
          <Grid size={{ xs: 6, sm: 4, md: 2 }}>
            <Box
              sx={{
                display: "flex",
                flexDirection: "column",
                justifyContent: "center",
                height: "100%",
              }}
            >
              <FormControlLabel
                control={
                  <Switch
                    size="small"
                    checked={disableThinking}
                    disabled={jobRunning}
                    onChange={(e) => setDisableThinking(e.target.checked)}
                  />
                }
                label={<Typography variant="caption">Disable Thinking</Typography>}
              />
            </Box>
          </Grid>
        </Grid>

        {/* Contrast Steering extra inputs */}
        {preset === "ara_contrast" && (
          <Grid container spacing={1.5}>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField
                fullWidth
                size="small"
                label="Good System Prompt (desired style)"
                placeholder="Write concise, direct, grounded prose without cliches."
                value={goodSystem}
                disabled={jobRunning}
                onChange={(e) => setGoodSystem(e.target.value)}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField
                fullWidth
                size="small"
                label="Bad System Prompt (unwanted style)"
                placeholder="Use flowery, repetitive AI cliches and caveats."
                value={badSystem}
                disabled={jobRunning}
                onChange={(e) => setBadSystem(e.target.value)}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField
                fullWidth
                size="small"
                label="Good Prefix (optional)"
                value={goodPrefix}
                disabled={jobRunning}
                onChange={(e) => setGoodPrefix(e.target.value)}
              />
            </Grid>
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField
                fullWidth
                size="small"
                label="Bad Prefix (optional)"
                value={badPrefix}
                disabled={jobRunning}
                onChange={(e) => setBadPrefix(e.target.value)}
              />
            </Grid>
          </Grid>
        )}

        {/* Legacy Directional extra inputs */}
        {preset === "directional" && (
          <Grid container spacing={1.5} alignItems="center">
            <Grid size={{ xs: 12, md: 6 }}>
              <TextField
                fullWidth
                size="small"
                label="Directions File Path (directions.bin)"
                value={directionsPath}
                disabled={jobRunning}
                onChange={(e) => setDirectionsPath(e.target.value)}
              />
            </Grid>
            <Grid size={{ xs: 6, md: 2 }}>
              <FormControl fullWidth size="small">
                <InputLabel id="dir-rownorm-label">Row Norm Mode</InputLabel>
                <Select
                  labelId="dir-rownorm-label"
                  label="Row Norm Mode"
                  value={rowNormMode}
                  disabled={jobRunning}
                  onChange={(e) => setRowNormMode(e.target.value)}
                >
                  <MenuItem value="full">full</MenuItem>
                  <MenuItem value="none">none</MenuItem>
                </Select>
              </FormControl>
            </Grid>
            <Grid size={{ xs: 6, md: 2 }}>
              <TextField
                fullWidth
                size="small"
                type="number"
                label="LoRA Rank"
                value={loraRank}
                disabled={jobRunning}
                onChange={(e) =>
                  setLoraRank(Math.max(1, Number(e.target.value) || 3))
                }
              />
            </Grid>
            <Grid size={{ xs: 12, md: 2 }}>
              <Button
                fullWidth
                size="small"
                variant="outlined"
                startIcon={<AutoGraphIcon fontSize="small" />}
                disabled={jobRunning || submitting || !workspace || !instanceId}
                onClick={() => void handleExtractDirections()}
              >
                Extract
              </Button>
            </Grid>
          </Grid>
        )}

        {/* Resume + Advanced Collapsible toggle */}
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 1,
          }}
        >
          <FormControlLabel
            control={
              <Checkbox
                size="small"
                checked={resume}
                disabled={jobRunning}
                onChange={(e) => setResume(e.target.checked)}
              />
            }
            label={
              <Typography variant="body2">
                Resume from existing <code>journal.jsonl</code>
              </Typography>
            }
          />
          <Button
            size="small"
            variant="text"
            endIcon={advancedOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />}
            onClick={() => setAdvancedOpen((v) => !v)}
          >
            Advanced ARA Settings
          </Button>
        </Box>

        <Collapse in={advancedOpen}>
          <Grid container spacing={1.5} sx={{ pt: 0.5 }}>
            {preset !== "directional" && (
              <>
                <Grid size={{ xs: 6, sm: 3 }}>
                  <TextField
                    fullWidth
                    size="small"
                    type="number"
                    label="ARA Rank"
                    value={araRank}
                    disabled={jobRunning}
                    onChange={(e) =>
                      setAraRank(Math.max(1, Number(e.target.value) || 50))
                    }
                  />
                </Grid>
                <Grid size={{ xs: 6, sm: 3 }}>
                  <TextField
                    fullWidth
                    size="small"
                    type="number"
                    label="ARA Steps"
                    value={araSteps}
                    disabled={jobRunning}
                    onChange={(e) =>
                      setAraSteps(Math.max(1, Number(e.target.value) || 5))
                    }
                  />
                </Grid>
                <Grid size={{ xs: 6, sm: 3 }}>
                  <TextField
                    fullWidth
                    size="small"
                    type="number"
                    label="L-BFGS Max Iter"
                    value={araMaxIter}
                    disabled={jobRunning}
                    onChange={(e) =>
                      setAraMaxIter(Math.max(1, Number(e.target.value) || 20))
                    }
                  />
                </Grid>
                <Grid size={{ xs: 6, sm: 3 }}>
                  <TextField
                    fullWidth
                    size="small"
                    type="number"
                    label="Seed"
                    value={seed}
                    disabled={jobRunning}
                    onChange={(e) => setSeed(Number(e.target.value) || 42)}
                  />
                </Grid>
              </>
            )}
            <Grid size={{ xs: 12, sm: 6 }}>
              <TextField
                fullWidth
                size="small"
                label="Explicit Response Prefix (optional)"
                value={responsePrefix}
                disabled={jobRunning || autoPrefix}
                onChange={(e) => setResponsePrefix(e.target.value)}
                helperText="Disable auto_prefix to set a manual response prefix."
              />
            </Grid>
            <Grid size={{ xs: 12, sm: 6 }}>
              <Box sx={{ display: "flex", gap: 1.5, flexWrap: "wrap", pt: 0.5 }}>
                <FormControlLabel
                  control={
                    <Checkbox
                      size="small"
                      checked={autoPrefix}
                      disabled={jobRunning}
                      onChange={(e) => setAutoPrefix(e.target.checked)}
                    />
                  }
                  label={<Typography variant="caption">auto_prefix</Typography>}
                />
                {preset !== "directional" && (
                  <FormControlLabel
                    control={
                      <Checkbox
                        size="small"
                        checked={araPreserveRowNorms}
                        disabled={jobRunning}
                        onChange={(e) =>
                          setAraPreserveRowNorms(e.target.checked)
                        }
                      />
                    }
                    label={
                      <Typography variant="caption">
                        preserve_row_norms
                      </Typography>
                    }
                  />
                )}
                <FormControlLabel
                  control={
                    <Checkbox
                      size="small"
                      checked={disableKl}
                      disabled={jobRunning}
                      onChange={(e) => setDisableKl(e.target.checked)}
                    />
                  }
                  label={<Typography variant="caption">disable_kl</Typography>}
                />
              </Box>
            </Grid>
          </Grid>
        </Collapse>

        {alert && (
          <Alert severity={alert.severity} onClose={() => setAlert(null)}>
            {alert.message}
          </Alert>
        )}

        <Divider />

        {/* Action Buttons */}
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 1,
          }}
        >
          <Box sx={{ display: "flex", gap: 1 }}>
            <Button
              variant="contained"
              startIcon={<PlayArrowIcon />}
              disabled={
                jobRunning ||
                submitting ||
                !instanceId ||
                !workspace ||
                workspace.health.good_count === 0 ||
                workspace.health.bad_count === 0
              }
              onClick={() => void handleStartSweep()}
            >
              {submitting ? "Starting..." : "Start Sweep"}
            </Button>

            {jobRunning && (
              <Button
                variant="outlined"
                color="error"
                startIcon={<StopIcon />}
                disabled={stopping}
                onClick={() => void handleStopJob()}
              >
                {stopping ? "Stopping..." : "Stop Sweep"}
              </Button>
            )}
          </Box>

          {workspace && (
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ fontFamily: "monospace" }}
            >
              Journal: {workspace.host_paths.journal}
            </Typography>
          )}
        </Box>
      </CardContent>
    </Card>
  );
};

export default SweepConfigForm;
