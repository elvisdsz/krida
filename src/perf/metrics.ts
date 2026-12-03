import type { TaskName } from "../engine/InferenceCore";

/** Name of a per-frame timing series recorded by {@link MetricsRecorder}. */
export type MetricName =
  "frameTime" | "capture" | "latency" | `${TaskName}.${"inference" | "filter" | "postProcessing"}`;

/** Receives per-frame timings. */
export interface MetricsRecorder {
  record(name: MetricName, ms: number): void;
}

/** Run `fn`, recording its duration under `name` when a recorder is given. */
export function measure<T>(recorder: MetricsRecorder | null, name: MetricName, fn: () => T): T {
  if (recorder === null) {
    return fn();
  }
  const start = performance.now();
  const value = fn();
  recorder.record(name, performance.now() - start);
  return value;
}
