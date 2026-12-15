import { useState, useEffect, useRef, useCallback } from "react";
import { FlexJobStatusResponse } from "../types/flexTelemetry";

export interface UseFlexJobStatusOptions {
  modelName?: string;
  instanceId?: string;
  requestId?: string | null;
  active: boolean;
  pollPreflight?: boolean;
  pollIntervalMs?: number;
}

export interface UseFlexJobStatusResult {
  status: FlexJobStatusResponse | null;
  isFlexBackend: boolean;
  needsHotSwap: boolean;
  denoiseEtaSec: number | null;
  denoiseSecPerStep: number | null;
  cancelling: boolean;
  cancelJob: () => Promise<boolean>;
  refreshNow: () => Promise<void>;
}

interface StepSample {
  step: number;
  tsMs: number;
}

const PREFLIGHT_INTERVAL_MS = 10000;
const MAX_STEP_SAMPLES = 6;

export function computeDenoiseEta(
  samples: StepSample[],
  currentStep: number,
  totalSteps: number,
): { etaSec: number | null; secPerStep: number | null } {
  if (totalSteps <= 0 || currentStep <= 0) {
    return { etaSec: null, secPerStep: null };
  }
  if (currentStep >= totalSteps) {
    return { etaSec: 0, secPerStep: null };
  }
  if (samples.length < 2) {
    return { etaSec: null, secPerStep: null };
  }
  const first = samples[0];
  const last = samples[samples.length - 1];
  const stepDelta = last.step - first.step;
  const timeDeltaSec = (last.tsMs - first.tsMs) / 1000;
  if (stepDelta <= 0 || timeDeltaSec <= 0.05) {
    return { etaSec: null, secPerStep: null };
  }
  const secPerStep = timeDeltaSec / stepDelta;
  const remainingSteps = Math.max(0, totalSteps - currentStep);
  return {
    etaSec: remainingSteps * secPerStep,
    secPerStep,
  };
}

export function useFlexJobStatus({
  modelName,
  instanceId,
  requestId,
  active,
  pollPreflight = false,
  pollIntervalMs = 850,
}: UseFlexJobStatusOptions): UseFlexJobStatusResult {
  const [status, setStatus] = useState<FlexJobStatusResponse | null>(null);
  const [isFlexBackend, setIsFlexBackend] = useState<boolean>(true);
  const [cancelling, setCancelling] = useState<boolean>(false);
  const [denoiseEta, setDenoiseEta] = useState<{
    etaSec: number | null;
    secPerStep: number | null;
  }>({ etaSec: null, secPerStep: null });

  const stepSamplesRef = useRef<StepSample[]>([]);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset step samples when request changes or stops
  useEffect(() => {
    stepSamplesRef.current = [];
    setDenoiseEta({ etaSec: null, secPerStep: null });
    if (!active) {
      setCancelling(false);
    }
  }, [active, requestId]);

  // Reset flex-backend detection when model/instance changes
  useEffect(() => {
    setIsFlexBackend(true);
    setStatus(null);
  }, [modelName, instanceId]);

  const fetchStatus = useCallback(async () => {
    if (!modelName && !instanceId && !requestId) return;

    const params = new URLSearchParams();
    if (instanceId) params.set("id", instanceId);
    if (modelName) params.set("model", modelName);
    if (requestId) params.set("requestId", requestId);

    try {
      const response = await fetch(
        `/api/flex-telemetry/job-status?${params.toString()}`,
        {
          credentials: "include",
          cache: "no-store",
        },
      );
      if (!response.ok || !mountedRef.current) return;

      const data: FlexJobStatusResponse = await response.json();
      if (!mountedRef.current) return;

      if (!data.instanceId) {
        setIsFlexBackend(false);
        setStatus(null);
        return;
      }

      setIsFlexBackend(true);
      setStatus(data);

      const img = data.imageGeneration;
      if (img?.active && img.total_steps > 0 && img.current_step > 0) {
        // Prefer server-derived ETA (now that Flex CLI reports it directly);
        // fall back to client-side step-sampling estimate when unavailable.
        if (typeof img.estimated_remaining_sec === "number" && img.estimated_remaining_sec >= 0) {
          setDenoiseEta((prev) => ({
            etaSec: img.estimated_remaining_sec as number,
            secPerStep: prev.secPerStep,
          }));
        } else {
          const samples = stepSamplesRef.current;
          const last = samples[samples.length - 1];
          if (!last || img.current_step < last.step) {
            stepSamplesRef.current = [
              { step: img.current_step, tsMs: Date.now() },
            ];
          } else if (img.current_step > last.step) {
            const next = [
              ...samples,
              { step: img.current_step, tsMs: Date.now() },
            ].slice(-MAX_STEP_SAMPLES);
            stepSamplesRef.current = next;
          }
          setDenoiseEta(
            computeDenoiseEta(
              stepSamplesRef.current,
              img.current_step,
              img.total_steps,
            ),
          );
        }
      } else if (!img?.active) {
        if (stepSamplesRef.current.length > 0) {
          stepSamplesRef.current = [];
          setDenoiseEta({ etaSec: null, secPerStep: null });
        }
      }
    } catch {
      // Non-fatal: telemetry banner degrades silently
    }
  }, [modelName, instanceId, requestId]);

  // Active polling loop
  useEffect(() => {
    if (!active || !isFlexBackend) return;
    if (!modelName && !instanceId && !requestId) return;

    fetchStatus();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        fetchStatus();
      }
    }, pollIntervalMs);

    return () => clearInterval(timer);
  }, [active, isFlexBackend, modelName, instanceId, requestId, pollIntervalMs, fetchStatus]);

  // Preflight check when idle
  useEffect(() => {
    if (active || !pollPreflight || !isFlexBackend) return;
    if (!modelName && !instanceId) return;

    fetchStatus();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        fetchStatus();
      }
    }, PREFLIGHT_INTERVAL_MS);

    return () => clearInterval(timer);
  }, [active, pollPreflight, isFlexBackend, modelName, instanceId, fetchStatus]);

  const cancelJob = useCallback(async (): Promise<boolean> => {
    if (!requestId) return false;
    setCancelling(true);
    try {
      const response = await fetch(
        `/api/flex-telemetry/jobs/${encodeURIComponent(requestId)}/cancel`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            status?.instanceId ? { id: status.instanceId } : {},
          ),
        },
      );
      return response.ok;
    } catch {
      return false;
    } finally {
      if (mountedRef.current) {
        fetchStatus();
      }
    }
  }, [requestId, status?.instanceId, fetchStatus]);

  const needsHotSwap = Boolean(
    isFlexBackend &&
      status?.online &&
      modelName &&
      status.activeModel &&
      status.activeModel !== modelName &&
      !status.hotSwap?.in_progress,
  );

  return {
    status,
    isFlexBackend,
    needsHotSwap,
    denoiseEtaSec: denoiseEta.etaSec,
    denoiseSecPerStep: denoiseEta.secPerStep,
    cancelling,
    cancelJob,
    refreshNow: fetchStatus,
  };
}
