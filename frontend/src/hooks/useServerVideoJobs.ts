import { useCallback, useEffect, useRef, useState } from "react";
import {
  cancelVideoJobRequest,
  fetchVideoJobs,
  startVideoJobRequest,
  type StartVideoJobPayload,
  type VideoJobSnapshot,
} from "./useVideoApi";

export interface UseServerVideoJobsOptions {
  onJobCompleted: (job: VideoJobSnapshot) => void;
  onJobFailed: (message: string) => void;
}

export function useServerVideoJobs({
  onJobCompleted,
  onJobFailed,
}: UseServerVideoJobsOptions) {
  const [activeJob, setActiveJob] = useState<VideoJobSnapshot | null>(null);
  const [jobError, setJobError] = useState<string | null>(null);

  const activeJobRef = useRef<VideoJobSnapshot | null>(null);
  activeJobRef.current = activeJob;
  const seenFinishedIdsRef = useRef<Set<string>>(new Set());

  const onCompletedRef = useRef(onJobCompleted);
  onCompletedRef.current = onJobCompleted;
  const onFailedRef = useRef(onJobFailed);
  onFailedRef.current = onJobFailed;

  const syncJobsNow = useCallback(async () => {
    try {
      const jobs = await fetchVideoJobs();
      const running = jobs.find(
        (j) => j.status === "running" || j.status === "queued",
      );
      if (running) {
        setActiveJob(running);
        return;
      }

      const prev = activeJobRef.current;
      if (prev) {
        const finished = jobs.find((j) => j.jobId === prev.jobId);
        setActiveJob(null);
        if (finished && !seenFinishedIdsRef.current.has(finished.jobId)) {
          seenFinishedIdsRef.current.add(finished.jobId);
          if (finished.status === "completed") {
            setJobError(null);
            onCompletedRef.current(finished);
          } else if (finished.status === "failed") {
            const msg = finished.error || "Video generation failed";
            setJobError(msg);
            onFailedRef.current(msg);
          }
        }
      }
    } catch {
      // Ignore transient polling failures
    }
  }, []);

  useEffect(() => {
    void syncJobsNow();
  }, [syncJobsNow]);

  useEffect(() => {
    if (!activeJob) return;
    const timer = window.setInterval(() => {
      void syncJobsNow();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [activeJob, syncJobsNow]);

  const startJob = useCallback(async (payload: StartVideoJobPayload) => {
    setJobError(null);
    try {
      const job = await startVideoJobRequest(payload);
      setActiveJob(job);
      return job;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to start video job";
      setJobError(msg);
      throw err;
    }
  }, []);

  const cancelActiveJob = useCallback(async () => {
    const cur = activeJobRef.current;
    if (!cur) return;
    seenFinishedIdsRef.current.add(cur.jobId);
    setActiveJob(null);
    try {
      await cancelVideoJobRequest(cur.jobId);
    } catch {
      // Best-effort cancellation
    }
  }, []);

  return {
    activeJob,
    generating: Boolean(activeJob),
    jobError,
    startJob,
    cancelActiveJob,
    syncJobsNow,
  };
}
