import React, { useCallback, useEffect, useState } from "react";
import { Alert, Box, Button, Typography } from "@mui/material";
import StopIcon from "@mui/icons-material/Stop";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import { useLocation, useNavigate } from "react-router-dom";
import { FlexActiveSweepSummary } from "../../types/flexAbliterate";

const IDLE_POLL_MS = 10000;
const ACTIVE_POLL_MS = 2500;

const AbliterateBusyBanner: React.FC = () => {
  const [activeJobs, setActiveJobs] = useState<FlexActiveSweepSummary[]>([]);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const navigate = useNavigate();
  const location = useLocation();

  const fetchActiveJobs = useCallback(async () => {
    try {
      const res = await fetch("/api/flex/abliterate/active-jobs", {
        credentials: "include",
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = await res.json();
      const jobs: FlexActiveSweepSummary[] = Array.isArray(data?.active_jobs)
        ? data.active_jobs
        : [];
      setActiveJobs(jobs);
      if (jobs.length === 0) {
        setStoppingId(null);
      }
    } catch {
      // Non-fatal: global banner degrades silently
    }
  }, []);

  const hasActive = activeJobs.length > 0;

  useEffect(() => {
    void fetchActiveJobs();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        void fetchActiveJobs();
      }
    }, hasActive ? ACTIVE_POLL_MS : IDLE_POLL_MS);
    return () => clearInterval(timer);
  }, [hasActive, fetchActiveJobs]);

  if (!hasActive) return null;

  const handleStop = async (instanceId: string) => {
    setStoppingId(instanceId);
    try {
      await fetch("/api/flex/abliterate/stop", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instance_id: instanceId }),
      });
      await fetchActiveJobs();
    } catch {
      setStoppingId(null);
    }
  };

  const onAraStudio = location.pathname.startsWith("/ara-studio");

  return (
    <Box sx={{ display: "flex", flexDirection: "column", gap: 1, mb: 1.5 }}>
      {activeJobs.map((entry) => {
        const { job } = entry;
        const progressText =
          job.total_trials > 0
            ? `Trial ${job.completed_trials}/${job.total_trials}`
            : job.phase || job.status;
        return (
          <Alert
            key={entry.instance_id}
            severity="warning"
            sx={{ py: 0.5, alignItems: "center" }}
            action={
              <Box sx={{ display: "flex", gap: 0.75, alignItems: "center" }}>
                {!onAraStudio && (
                  <Button
                    size="small"
                    color="inherit"
                    variant="outlined"
                    endIcon={<OpenInNewIcon fontSize="small" />}
                    onClick={() => navigate("/ara-studio?tab=sweep")}
                    sx={{ py: 0.2, fontSize: "0.72rem" }}
                  >
                    Open Sweep
                  </Button>
                )}
                <Button
                  size="small"
                  color="error"
                  variant="outlined"
                  startIcon={<StopIcon fontSize="small" />}
                  disabled={stoppingId === entry.instance_id}
                  onClick={() => void handleStop(entry.instance_id)}
                  sx={{ py: 0.2, fontSize: "0.72rem" }}
                >
                  {stoppingId === entry.instance_id ? "Stopping..." : "Stop"}
                </Button>
              </Box>
            }
          >
            <Typography variant="body2">
              <strong>
                {job.kind === "extract" ? "Direction Extraction" : "ARA Sweep"}
              </strong>{" "}
              in progress on <strong>{entry.instance_label}</strong> (
              {progressText}) — chat requests on this instance are paused.
            </Typography>
          </Alert>
        );
      })}
    </Box>
  );
};

export default AbliterateBusyBanner;
