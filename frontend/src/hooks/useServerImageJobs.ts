import { useCallback, useEffect, useRef, useState } from "react";
import type {
  GalleryAsset,
  ImageJobSnapshot,
  StartServerJobParams,
} from "./useImageApi";

interface UseServerImageJobsOptions {
  /** When false, only tracks jobs explicitly started via `startJob()` in this hook instance. */
  autoAttach?: boolean;
  listJobs: () => Promise<ImageJobSnapshot[]>;
  startJobApi: (params: StartServerJobParams) => Promise<ImageJobSnapshot>;
  cancelServerJobApi: (
    jobId: string,
  ) => Promise<{ job: ImageJobSnapshot; gatewayRequestId: string | null }>;
  onAssetsProduced?: (assets: GalleryAsset[]) => void;
  onJobCompleted?: (job: ImageJobSnapshot) => void;
  onJobFailed?: (message: string) => void;
}

const POLL_MS = 1100;

/**
 * Reconciles Image Studio with server-managed async image jobs so page reloads,
 * mobile backgrounding, and brief network drops seamlessly reconnect to running
 * single or multi-image (1..4) generation tasks.
 */
export function useServerImageJobs({
  autoAttach = true,
  listJobs,
  startJobApi,
  cancelServerJobApi,
  onAssetsProduced,
  onJobCompleted,
  onJobFailed,
}: UseServerImageJobsOptions) {
  const [activeJob, setActiveJob] = useState<ImageJobSnapshot | null>(null);
  const [jobError, setJobError] = useState<string | null>(null);

  const trackedJobIdRef = useRef<string | null>(null);
  const seenAssetIdsRef = useRef<Set<string>>(new Set());
  const callbacksRef = useRef({ onAssetsProduced, onJobCompleted, onJobFailed });
  callbacksRef.current = { onAssetsProduced, onJobCompleted, onJobFailed };

  const emitNewAssets = useCallback((job: ImageJobSnapshot) => {
    const fresh: GalleryAsset[] = [];
    for (const a of job.assets) {
      if (!seenAssetIdsRef.current.has(a.assetId)) {
        seenAssetIdsRef.current.add(a.assetId);
        fresh.push(a);
      }
    }
    if (fresh.length > 0) {
      callbacksRef.current.onAssetsProduced?.(fresh);
    }
  }, []);

  const syncJobsNow = useCallback(async () => {
    const trackedId = trackedJobIdRef.current;
    if (!autoAttach && !trackedId) {
      setActiveJob(null);
      return;
    }

    try {
      const jobs = await listJobs();
      const running = trackedId
        ? jobs.find(
            (j) =>
              j.jobId === trackedId &&
              (j.status === "running" || j.status === "queued"),
          )
        : autoAttach
          ? jobs.find((j) => j.status === "running" || j.status === "queued")
          : undefined;

      if (running) {
        trackedJobIdRef.current = running.jobId;
        setActiveJob(running);
        emitNewAssets(running);
        return;
      }

      // Check if our previously tracked job just transitioned to a terminal state
      if (trackedId) {
        const finished = jobs.find((j) => j.jobId === trackedId);
        trackedJobIdRef.current = null;
        setActiveJob(null);
        if (finished) {
          emitNewAssets(finished);
          if (finished.status === "completed") {
            callbacksRef.current.onJobCompleted?.(finished);
          } else if (finished.status === "failed" && finished.error) {
            setJobError(finished.error);
            callbacksRef.current.onJobFailed?.(finished.error);
          }
        }
      } else {
        setActiveJob(null);
      }
    } catch {
      // Transient disconnect: keep polling silently until connection returns
    }
  }, [autoAttach, emitNewAssets, listJobs]);

  // Initial reconnect check on mount + reconnect when tab regains focus or network returns
  useEffect(() => {
    if (autoAttach) {
      void syncJobsNow();
    }
    const onReconnect = () => {
      if (autoAttach || trackedJobIdRef.current) {
        void syncJobsNow();
      }
    };
    window.addEventListener("online", onReconnect);
    window.addEventListener("focus", onReconnect);
    return () => {
      window.removeEventListener("online", onReconnect);
      window.removeEventListener("focus", onReconnect);
    };
  }, [autoAttach, syncJobsNow]);

  // Poll while a job is active
  useEffect(() => {
    if (!activeJob) return;
    const timer = window.setInterval(() => {
      void syncJobsNow();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [activeJob, syncJobsNow]);

  const startJob = useCallback(
    async (params: StartServerJobParams) => {
      setJobError(null);
      const job = await startJobApi(params);
      trackedJobIdRef.current = job.jobId;
      seenAssetIdsRef.current = new Set(job.assets.map((a) => a.assetId));
      setActiveJob(job);
      return job;
    },
    [startJobApi],
  );

  const cancelActiveJob = useCallback(async () => {
    const id = trackedJobIdRef.current || activeJob?.jobId;
    if (!id) return null;
    try {
      const res = await cancelServerJobApi(id);
      emitNewAssets(res.job);
      trackedJobIdRef.current = null;
      setActiveJob(null);
      return res.gatewayRequestId;
    } catch {
      return null;
    }
  }, [activeJob?.jobId, cancelServerJobApi, emitNewAssets]);

  return {
    activeJob,
    generating: Boolean(activeJob),
    jobError,
    startJob,
    cancelActiveJob,
    syncJobsNow,
  };
}
