import type { CoreResult, InferenceCoreOptions, InitMetrics } from "../engine/InferenceCore";
import type { MetricName } from "../perf/metrics";

declare const __KRIDA_VERSION__: string;

/** Krida version, set at build time. The main bundle and `worker.js` must match. */
export const KRIDA_VERSION = __KRIDA_VERSION__;

export type MetricSample = [name: MetricName, ms: number];

export type MainToWorkerMessage =
  | { type: "init"; version: string; options: InferenceCoreOptions; monitoring: boolean }
  /** `frame` is transferred and the worker closes it. */
  | { type: "frame"; id: number; frame: VideoFrame; startTimeMs: number };

export type WorkerToMainMessage =
  | { type: "ready"; initMetrics: InitMetrics }
  | { type: "initError"; error: Error }
  /** `metrics` holds the samples recorded since the previous result. */
  | { type: "result"; id: number; result: CoreResult; metrics: MetricSample[] }
  | { type: "error"; id: number; error: Error };

/** Normalize a thrown value into an `Error`. Its `cause` may not be cloneable: send it with `postError`. */
export function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
