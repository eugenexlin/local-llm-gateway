import React, { useEffect, useRef, useState } from "react";
import {
  Alert,
  Box,
  Card,
  CardContent,
  Chip,
  LinearProgress,
  Step,
  StepLabel,
  Stepper,
  Typography,
} from "@mui/material";
import { FlexAbliterateJob } from "../../types/flexAbliterate";

interface SweepProgressCardProps {
  job: FlexAbliterateJob | null | undefined;
}

const ARA_STEPS = [
  "Calibrating",
  "Capturing ARA Activations",
  "Optimizing Trials",
  "Completed",
];

function getActiveStepIndex(job: FlexAbliterateJob): number {
  const phase = (job.phase || "").toLowerCase();
  const status = (job.status || "").toLowerCase();
  if (status === "completed" || phase === "completed" || phase === "done") {
    return 4;
  }
  if (phase === "optimizing") return 2;
  if (phase === "capturing_ara_io" || phase === "extracting") return 1;
  if (phase === "calibrating") return 0;
  return job.running ? 0 : -1;
}

function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0s";
  const s = Math.floor(sec);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  const hrs = Math.floor(mins / 60);
  if (hrs > 0) return `${hrs}h ${mins % 60}m`;
  if (mins > 0) return `${mins}m ${rem}s`;
  return `${rem}s`;
}

function getStatusChipColor(
  status: string,
): "default" | "info" | "success" | "warning" | "error" {
  switch (status.toLowerCase()) {
    case "running":
      return "info";
    case "completed":
      return "success";
    case "stopped":
      return "warning";
    case "error":
      return "error";
    default:
      return "default";
  }
}

const SweepProgressCard: React.FC<SweepProgressCardProps> = ({ job }) => {
  const runStartMsRef = useRef<number | null>(null);
  const trialStartRef = useRef<{ tsMs: number; trials: number } | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);

  const serverStartedAtMs =
    typeof job?.started_at_ms === "number" &&
    Number.isFinite(job.started_at_ms) &&
    job.started_at_ms > 0
      ? job.started_at_ms
      : null;

  useEffect(() => {
    if (job?.running) {
      if (serverStartedAtMs !== null) {
        runStartMsRef.current = serverStartedAtMs;
      } else if (runStartMsRef.current === null) {
        runStartMsRef.current = Date.now();
      }
      const updateElapsed = () => {
        if (runStartMsRef.current !== null) {
          setElapsedSec(Math.max(0, (Date.now() - runStartMsRef.current) / 1000));
        }
      };
      updateElapsed();
      const timer = setInterval(updateElapsed, 1000);
      return () => clearInterval(timer);
    }
    runStartMsRef.current = null;
    trialStartRef.current = null;
    setElapsedSec(0);
  }, [job?.running, serverStartedAtMs]);

  useEffect(() => {
    if (!job?.running) return;
    if (
      job.phase === "optimizing" &&
      job.completed_trials > 0 &&
      trialStartRef.current === null
    ) {
      trialStartRef.current = {
        tsMs: Date.now(),
        trials: job.completed_trials,
      };
    }
  }, [job?.running, job?.phase, job?.completed_trials]);

  if (!job || (job.status === "idle" && !job.running && job.total_trials === 0)) {
    return null;
  }

  const activeStep = getActiveStepIndex(job);
  const trialPct =
    job.total_trials > 0
      ? Math.min(100, (job.completed_trials / job.total_trials) * 100)
      : 0;

  let etaSec: number | null = null;
  if (
    job.running &&
    job.phase === "optimizing" &&
    job.total_trials > job.completed_trials &&
    job.completed_trials > 0
  ) {
    const baseMs = trialStartRef.current?.tsMs ?? runStartMsRef.current;
    const baseTrials = trialStartRef.current?.trials ?? 0;
    const doneSinceBase = job.completed_trials - baseTrials;
    if (baseMs && doneSinceBase > 0) {
      const secPerTrial = (Date.now() - baseMs) / 1000 / doneSinceBase;
      etaSec = secPerTrial * (job.total_trials - job.completed_trials);
    } else if (runStartMsRef.current) {
      const secPerTrial =
        (Date.now() - runStartMsRef.current) / 1000 / job.completed_trials;
      etaSec = secPerTrial * (job.total_trials - job.completed_trials);
    }
  }

  const stepLabels =
    job.kind === "extract"
      ? ["Calibrating", "Extracting Directions", "Done"]
      : ARA_STEPS.map((label, idx) =>
          idx === 2 && job.total_trials > 0
            ? `Optimizing Trials (${job.completed_trials} / ${job.total_trials})`
            : label,
        );

  return (
    <Card
      sx={{
        bgcolor: "background.paper",
        boxShadow: "0 2px 4px rgba(0,0,0,0.05), 0 4px 12px rgba(0,0,0,0.05)",
      }}
    >
      <CardContent sx={{ display: "flex", flexDirection: "column", gap: 1.75 }}>
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: 1,
          }}
        >
          <Box sx={{ display: "flex", alignItems: "center", gap: 1, flexWrap: "wrap" }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
              Live Progress
            </Typography>
            <Chip
              label={`${job.kind || "sweep"}: ${job.status}`}
              size="small"
              color={getStatusChipColor(job.status)}
              sx={{ fontWeight: 600 }}
            />
            {job.modifier && (
              <Chip
                label={job.modifier.toUpperCase()}
                size="small"
                variant="outlined"
              />
            )}
            {job.phase && (
              <Chip
                label={`phase: ${job.phase}`}
                size="small"
                variant="outlined"
                sx={{ fontFamily: "monospace", fontSize: "0.72rem" }}
              />
            )}
          </Box>

          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
            {job.running && (
              <Typography variant="caption" color="text.secondary">
                Elapsed: <strong>{formatDuration(elapsedSec)}</strong>
                {etaSec !== null && (
                  <>
                    {" "}
                    | ETA: <strong>~{formatDuration(etaSec)}</strong>
                  </>
                )}
              </Typography>
            )}
            {job.total_trials > 0 && (
              <Typography variant="caption" color="text.secondary">
                Trials:{" "}
                <strong>
                  {job.completed_trials} / {job.total_trials}
                </strong>{" "}
                ({trialPct.toFixed(0)}%)
              </Typography>
            )}
          </Box>
        </Box>

        <Stepper activeStep={activeStep} alternativeLabel>
          {stepLabels.map((label) => (
            <Step key={label}>
              <StepLabel>{label}</StepLabel>
            </Step>
          ))}
        </Stepper>

        {job.running && (
          <LinearProgress
            variant={
              job.phase === "optimizing" && job.total_trials > 0
                ? "determinate"
                : "indeterminate"
            }
            value={trialPct}
          />
        )}

        {job.status === "error" && job.error && (
          <Alert severity="error">{job.error}</Alert>
        )}

        {job.status === "stopped" && (
          <Alert severity="warning">
            Job was stopped cooperatively. Completed Pareto trials below remain
            available to inspect, activate, or resume from{" "}
            <code>journal.jsonl</code>.
          </Alert>
        )}

        {job.out_path && job.kind === "extract" && job.status === "completed" && (
          <Alert severity="success">
            Directions written to <code>{job.out_path}</code>.
          </Alert>
        )}
      </CardContent>
    </Card>
  );
};

export default SweepProgressCard;
