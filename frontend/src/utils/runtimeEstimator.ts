import { useEffect, useState } from "react";

export interface RuntimeEstimate {
  known: boolean;
  exact: boolean;
  sampleCount: number;
  seconds: number | null;
  label: string;
  severity: "normal" | "warn";
  serverKey: string | null;
}

export interface MediaEstimateQuery {
  enabled: boolean;
  kind: "image" | "video";
  model: string;
  width: number;
  height: number;
  numFrames?: number;
  steps?: number;
  twoStage?: boolean;
  hasAudio?: boolean;
  batchCount?: number;
  refreshKey?: number;
}

export async function fetchMediaRuntimeEstimate(
  q: Omit<MediaEstimateQuery, "enabled" | "refreshKey">,
  signal?: AbortSignal,
): Promise<RuntimeEstimate> {
  const params = new URLSearchParams();
  params.set("kind", q.kind);
  params.set("model", q.model);
  params.set("width", String(Math.round(q.width)));
  params.set("height", String(Math.round(q.height)));
  if (q.numFrames !== undefined) params.set("num_frames", String(Math.round(q.numFrames)));
  if (q.steps !== undefined && q.steps > 0) params.set("steps", String(Math.round(q.steps)));
  if (q.twoStage !== undefined) params.set("two_stage", String(q.twoStage));
  if (q.hasAudio !== undefined) params.set("audio", String(q.hasAudio));
  if (q.batchCount !== undefined && q.batchCount > 1) {
    params.set("batch_count", String(Math.round(q.batchCount)));
  }

  const res = await fetch(`/api/media/estimate?${params.toString()}`, {
    credentials: "include",
    cache: "no-store",
    signal,
  });
  if (!res.ok) {
    return {
      known: false,
      exact: false,
      sampleCount: 0,
      seconds: null,
      label: "Est. unknown",
      severity: "normal",
      serverKey: null,
    };
  }
  return (await res.json()) as RuntimeEstimate;
}

export function useMediaRuntimeEstimate(query: MediaEstimateQuery): RuntimeEstimate | null {
  const [estimate, setEstimate] = useState<RuntimeEstimate | null>(null);

  const {
    enabled,
    kind,
    model,
    width,
    height,
    numFrames,
    steps,
    twoStage,
    hasAudio,
    batchCount,
    refreshKey = 0,
  } = query;

  useEffect(() => {
    if (!enabled || !model || !width || !height) {
      setEstimate(null);
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      void fetchMediaRuntimeEstimate(
        { kind, model, width, height, numFrames, steps, twoStage, hasAudio, batchCount },
        ctrl.signal,
      )
        .then((res) => {
          if (!ctrl.signal.aborted) setEstimate(res);
        })
        .catch(() => {
          // ignore aborted requests
        });
    }, 100);

    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [enabled, kind, model, width, height, numFrames, steps, twoStage, hasAudio, batchCount, refreshKey]);

  return estimate;
}
