import { measure } from "../perf/metrics";
import type { PerformanceMonitor } from "../perf/PerformanceMonitor";
import {
  KRIDA_VERSION,
  type MainToWorkerMessage,
  type MetricSample,
  type WorkerToMainMessage,
} from "../worker/protocol";
import type { CoreResult, InferenceCoreOptions, InitMetrics } from "./InferenceCore";
import type { InferenceRunner, SubmitResultHandler } from "./InferenceRunner";

interface PendingFrame {
  id: number;
  /** Owned by this runner until transferred to the worker. */
  frame: VideoFrame;
  startTimeMs: number;
  /** Main-thread `performance.now()` at capture, for the latency metric. */
  capturedAt: number;
  /** Set for {@link WorkerRunner.submitAndWait} calls only. */
  caller?: { resolve: (result: CoreResult) => void; reject: (error: Error) => void };
}

/**
 * Runs inference in a web worker, one frame at a time. {@link submit} skips frames while the
 * worker is busy, and one {@link submitAndWait} call may wait its turn.
 */
export class WorkerRunner implements InferenceRunner {
  private readonly _worker: Worker;
  private readonly _monitor: PerformanceMonitor | null;
  private readonly _onSubmitResult: SubmitResultHandler;
  private _error: Error | null = null;
  private _nextId: number = 0;
  private _inFlight: PendingFrame | null = null;
  private _waiting: PendingFrame | null = null;
  private _captureCtx: OffscreenCanvasRenderingContext2D | null = null;

  private constructor(
    worker: Worker,
    monitor: PerformanceMonitor | null,
    onSubmitResult: SubmitResultHandler,
  ) {
    this._worker = worker;
    this._monitor = monitor;
    this._onSubmitResult = onSubmitResult;
    worker.onmessage = (event: MessageEvent<WorkerToMainMessage>) => this.handleMessage(event.data);
    worker.onerror = (event) =>
      this.fail(new Error(`VisionEngine: worker error: ${event.message}`));
    worker.onmessageerror = () =>
      this.fail(new Error("VisionEngine: failed to deserialize a worker message."));
  }

  /**
   * Start the worker and load the models in it.
   * @throws If the worker fails to load or initialize, or `signal` aborts. The worker is terminated.
   */
  static async create(
    workerUrl: string,
    options: InferenceCoreOptions,
    monitor: PerformanceMonitor | null,
    onSubmitResult: SubmitResultHandler,
    signal?: AbortSignal,
  ): Promise<{ runner: WorkerRunner; initMetrics: InitMetrics }> {
    signal?.throwIfAborted();
    const worker = new Worker(workerUrl, { type: "module" });
    let onAbort: (() => void) | undefined;
    try {
      const initMetrics = await new Promise<InitMetrics>((resolve, reject) => {
        onAbort = () => reject(signal?.reason);
        signal?.addEventListener("abort", onAbort, { once: true });
        worker.onmessage = ({ data }: MessageEvent<WorkerToMainMessage>) => {
          if (data.type === "ready") resolve(data.initMetrics);
          if (data.type === "initError") reject(data.error);
        };
        worker.onerror = (event) =>
          reject(
            new Error(
              // Load failures fire a plain Event, without `message`.
              `VisionEngine: failed to start worker from ${workerUrl}: ${event.message || "could not load the script"}`,
            ),
          );
        worker.onmessageerror = () =>
          reject(new Error("VisionEngine: failed to deserialize a worker message."));
        post(worker, {
          type: "init",
          version: KRIDA_VERSION,
          options,
          monitoring: monitor !== null,
        });
      });
      return { runner: new WorkerRunner(worker, monitor, onSubmitResult), initMetrics };
    } catch (error) {
      worker.terminate();
      throw error;
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  }

  get error(): Error | null {
    return this._error;
  }

  submit(video: HTMLVideoElement, startTimeMs: number): boolean {
    if (this._inFlight !== null || this._waiting !== null) {
      return false;
    }
    this.send(this.capture(video, startTimeMs));
    return true;
  }

  submitAndWait(video: HTMLVideoElement, startTimeMs: number): Promise<CoreResult> {
    if (this._waiting !== null) {
      return Promise.reject(
        new Error(
          "VisionEngine: another getFrameResultAsync call is already waiting for the worker. Await each call before starting the next.",
        ),
      );
    }
    return new Promise((resolve, reject) => {
      const pending: PendingFrame = {
        ...this.capture(video, startTimeMs),
        caller: { resolve, reject },
      };
      if (this._inFlight === null) {
        this.send(pending);
      } else {
        this._waiting = pending;
      }
    });
  }

  destroy(): void {
    this.terminate(new Error("VisionEngine: destroyed."));
  }

  private capture(video: HTMLVideoElement, startTimeMs: number): PendingFrame {
    const capturedAt = performance.now();
    const frame = measure(this._monitor, "capture", () => this.captureFrame(video));
    return { id: this._nextId++, frame, startTimeMs, capturedAt };
  }

  private captureFrame(video: HTMLVideoElement): VideoFrame {
    const frame = new VideoFrame(video);
    const { videoWidth: width, videoHeight: height } = video;
    if (frame.displayWidth === width && frame.displayHeight === height) return frame;

    // iOS WebKit reports rotated camera frames in the sensor's orientation without a rotation, so
    // MediaPipe would scale landmarks by the wrong size. Redraw at the size the page sees.
    const { timestamp } = frame;
    frame.close();
    const ctx = (this._captureCtx ??= createCaptureContext(width, height));
    // Setting the size reallocates the canvas and resets the context even if it's unchanged, so only
    // resize when the video's size changes, e.g. after a device rotation.
    if (ctx.canvas.width !== width || ctx.canvas.height !== height) {
      ctx.canvas.width = width;
      ctx.canvas.height = height;
    }
    ctx.drawImage(video, 0, 0);
    return new VideoFrame(ctx.canvas, { timestamp });
  }

  private send(pending: PendingFrame): void {
    this._inFlight = pending;
    const { id, frame, startTimeMs } = pending;
    post(this._worker, { type: "frame", id, frame, startTimeMs }, [frame]);
  }

  private handleMessage(message: WorkerToMainMessage): void {
    switch (message.type) {
      case "result":
        return this.handleResult(message.id, message.result, message.metrics);
      case "error":
        return this.fail(message.error);
    }
  }

  private handleResult(id: number, result: CoreResult, metrics: MetricSample[]): void {
    const pending = this._inFlight;
    if (pending === null || pending.id !== id) {
      return this.fail(
        new Error(`VisionEngine: worker returned a result for unknown frame ${id}.`),
      );
    }
    this._inFlight = null;

    if (this._monitor) {
      for (const [name, ms] of metrics) {
        this._monitor.record(name, ms);
      }
      this._monitor.record("latency", performance.now() - pending.capturedAt);
    }

    const waiting = this._waiting;
    this._waiting = null;
    if (waiting !== null) this.send(waiting);

    if (pending.caller) {
      pending.caller.resolve(result);
    } else {
      this._onSubmitResult(result);
    }
  }

  /** Make the runner unusable after a runtime error. */
  private fail(error: Error): void {
    if (this._error !== null) return;
    this._error = error;
    this.terminate(error);
  }

  private terminate(reason: Error): void {
    this._worker.onmessage = null;
    this._worker.terminate();
    this._captureCtx = null;
    // The in-flight frame belongs to the worker and is released when it terminates.
    // The waiting one is still ours to close.
    this._waiting?.frame.close();
    this._inFlight?.caller?.reject(reason);
    this._waiting?.caller?.reject(reason);
    this._inFlight = null;
    this._waiting = null;
  }
}

function createCaptureContext(width: number, height: number): OffscreenCanvasRenderingContext2D {
  const ctx = new OffscreenCanvas(width, height).getContext("2d", { alpha: false });
  if (!ctx) {
    throw new Error("VisionEngine: failed to create a 2D canvas context for frame capture.");
  }
  return ctx;
}

function post(worker: Worker, message: MainToWorkerMessage, transfer: Transferable[] = []): void {
  worker.postMessage(message, transfer);
}
