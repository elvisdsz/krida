import type { PerformanceMonitor } from "../perf/PerformanceMonitor";
import {
  InferenceCore,
  type CoreResult,
  type InferenceCoreOptions,
  type InitMetrics,
} from "./InferenceCore";
import type { InferenceRunner, SubmitResultHandler } from "./InferenceRunner";

/** Runs inference synchronously on the calling thread. Never busy. */
export class MainThreadRunner implements InferenceRunner {
  readonly error = null;
  private readonly _core: InferenceCore;
  private readonly _monitor: PerformanceMonitor | null;
  private readonly _onSubmitResult: SubmitResultHandler;

  private constructor(
    core: InferenceCore,
    monitor: PerformanceMonitor | null,
    onSubmitResult: SubmitResultHandler,
  ) {
    this._core = core;
    this._monitor = monitor;
    this._onSubmitResult = onSubmitResult;
  }

  static async create(
    options: InferenceCoreOptions,
    monitor: PerformanceMonitor | null,
    onSubmitResult: SubmitResultHandler,
  ): Promise<{ runner: MainThreadRunner; initMetrics: InitMetrics }> {
    const { core, initMetrics } = await InferenceCore.create(options, "script");
    return { runner: new MainThreadRunner(core, monitor, onSubmitResult), initMetrics };
  }

  submit(video: HTMLVideoElement, startTimeMs: number): boolean {
    this._onSubmitResult(this._core.detect(video, startTimeMs, this._monitor));
    return true;
  }

  async submitAndWait(video: HTMLVideoElement, startTimeMs: number): Promise<CoreResult> {
    return this._core.detect(video, startTimeMs, this._monitor);
  }

  destroy(): void {
    this._core.close();
  }
}
