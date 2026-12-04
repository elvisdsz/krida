import {
  DrawingUtils,
  HandLandmarker,
  type NormalizedLandmark,
  PoseLandmarker,
} from "@mediapipe/tasks-vision";
import type { VisionEngine } from "../engine/VisionEngine";
import type { FrameResult, HandTrackerResult, PoseTrackerResult } from "../engine/results";
import type { PerformanceMonitor } from "../perf/PerformanceMonitor";
import { fitCanvasToVideo } from "../dom/canvas";

export interface FrameProcessorOptions {
  /**
   * Target frames per second. Set to `null` for uncapped rendering.
   * Default: `30`
   */
  targetFPS?: number | null;
  /**
   * Canvas to render debug overlays: landmark connections, dots, and index labels.
   * Default: `null` (no debug view). If provided, debug view is enabled.
   */
  debugCanvas?: HTMLCanvasElement | null;
}

/**
 * Passes video frames to a {@link VisionEngine} and hands each {@link FrameResult} to a callback.
 * Run it in a loop with `startLoop()`, or call `update()` yourself.
 *
 * Usage:
 * ```ts
 * const visionEngine = await VisionEngine.create({ handLandmarkerEnabled: true, ... });
 *
 * const processor = new FrameProcessor(visionEngine, { targetFPS: 24 });
 * processor.bind(videoElement, (frameResult) => { console.log(frameResult); });
 * processor.startLoop();
 *
 * // Later:
 * processor.destroy();
 * visionEngine.destroy();
 * ```
 */
export class FrameProcessor {
  private _video: HTMLVideoElement | null = null;
  private _frameId: number | null = null;
  private _lastFrameTime: number = 0;
  private _lastVideoTime: number = -1;
  private readonly _frameInterval: number | null;
  private _debugCanvasCtx: CanvasRenderingContext2D | null = null;
  private _drawingUtils: DrawingUtils | null = null;
  private _resultCallback: ((frameResult: FrameResult) => void) | null = null;
  private readonly _visionEngine: VisionEngine;
  private readonly _monitor: PerformanceMonitor | null;
  private _lastAcceptedFrameTime: number = 0;
  private _deliveredResult: FrameResult | null = null;
  private _abortController: AbortController | null = null;

  constructor(
    visionEngine: VisionEngine,
    options: FrameProcessorOptions = {},
    monitor: PerformanceMonitor | null = null,
  ) {
    this._visionEngine = visionEngine;
    const targetFPS = options.targetFPS !== undefined ? options.targetFPS : 30;
    this._frameInterval = targetFPS !== null ? 1000 / targetFPS : null;
    this.debugCanvas = options.debugCanvas ?? null;
    this._monitor = monitor;
  }

  /**
   * Bind the video and result callback, replacing any previous binding. Stops a running loop, so
   * call {@link startLoop} afterwards to resume, or drive it with {@link update}.
   *
   * @param video     The `<video>` element providing the webcam stream.
   * @param onResult  Receives the {@link FrameResult} for every processed frame.
   */
  bind(video: HTMLVideoElement, onResult?: (result: FrameResult) => void): void {
    this.unbind();
    this._video = video;
    this._resultCallback = onResult ?? null;
    this._lastFrameTime = 0;
    this._lastVideoTime = -1;
    this._lastAcceptedFrameTime = 0;
    this._deliveredResult = this._visionEngine.latestResult;
    this._abortController = new AbortController();

    if (this._debugCanvasCtx) {
      fitCanvasToVideo(this._debugCanvasCtx.canvas, video, this._abortController.signal);
    }
  }

  /**
   * Start the frame loop.
   * Has no effect when called on an already running loop.
   *
   * @throws If the processor isn't yet configured using `bind`.
   */
  startLoop(): void {
    if (this._frameId !== null) {
      return;
    }

    if (this._video === null) {
      throw new Error("FrameProcessor cannot start its loop without being configured first.");
    }

    const makeFrame = (currentTime: number) => {
      try {
        this.update(currentTime);
      } catch (error) {
        this._frameId = null; // so isLooping and startLoop() reflect the stopped loop
        throw error;
      }
      this._frameId = requestAnimationFrame(makeFrame);
    };

    this._frameId = requestAnimationFrame(makeFrame);
  }

  /**
   * Submit the current video frame to the engine, and deliver any new {@link FrameResult} to the
   * callback and debug view.
   *
   * Returns the new result, or `null` if there isn't one. `targetFPS` limits how often frames are
   * submitted, not how often finished results are delivered. In worker mode, results are usually
   * one frame behind (compare `startTimeMs`).
   *
   * @param timestampMs  Frame time in ms. Should be monotonic, in the `performance.now()` timebase.
   * Default: `performance.now()`.
   */
  update(timestampMs = performance.now()): FrameResult | null {
    const video = this._video;
    if (video === null) {
      return null;
    }
    if (this._frameInterval == null || timestampMs - this._lastFrameTime >= this._frameInterval) {
      this._lastFrameTime = timestampMs;
      this.recordFrameTime(video, timestampMs);
      this._visionEngine.getFrameResult(video, timestampMs);
    }

    const result = this._visionEngine.latestResult;
    if (result === null || result === this._deliveredResult) {
      return null;
    }
    this.deliver(result);
    return result;
  }

  /**
   * Resolve with the result for exactly the current video frame, and deliver it to the callback
   * and debug view. Ignores `targetFPS`. Await each call before starting the next.
   *
   * @param timestampMs  See {@link update}.
   * @returns The frame's result, or `null` if the processor isn't bound.
   */
  async updateAsync(timestampMs = performance.now()): Promise<FrameResult | null> {
    const video = this._video;
    if (video === null) {
      return null;
    }
    // Aborted when this binding ends, so a result isn't delivered to a later binding.
    const binding = this._abortController;
    this.recordFrameTime(video, timestampMs);
    const result = await this._visionEngine.getFrameResultAsync(video, timestampMs);
    if (!binding?.signal.aborted && result !== this._deliveredResult) {
      this.deliver(result);
    }
    return result;
  }

  /**
   * Stop the frame loop. Safe to call when already stopped.
   *
   * Keeps the bound video and tracker callback, so {@link startLoop} resumes the loop.
   */
  stopLoop(): void {
    if (this._frameId !== null) {
      cancelAnimationFrame(this._frameId);
      this._frameId = null;
    }
  }

  /**
   * Release processor-owned resources.
   * Does not destroy the engine so shared engine instances can outlive the processor.
   */
  destroy(): void {
    this.unbind();
    this._lastFrameTime = 0;
    this._lastVideoTime = -1;
    this._lastAcceptedFrameTime = 0;
    this._deliveredResult = null;
  }

  /** Set the debug canvas. */
  set debugCanvas(canvas: HTMLCanvasElement | null) {
    const ctx = canvas?.getContext("2d");
    if (ctx) {
      this._debugCanvasCtx = ctx;
    } else {
      this._debugCanvasCtx = null;
    }
  }

  /** `true` while the loop is running. */
  get isLooping(): boolean {
    return this._frameId !== null;
  }

  // ── Private helpers ──────────────────────────────────────────────────────

  private unbind(): void {
    this.stopLoop();
    this._abortController?.abort();
    this._abortController = null;
    this._resultCallback = null;
    this._drawingUtils = null;
    this._video = null;
  }

  /** Record the interval between frames where the video advanced. */
  private recordFrameTime(video: HTMLVideoElement, timestampMs: number): void {
    if (this._lastVideoTime === video.currentTime) {
      return;
    }
    this._lastVideoTime = video.currentTime;

    if (this._lastAcceptedFrameTime > 0) {
      this._monitor?.record("frameTime", timestampMs - this._lastAcceptedFrameTime);
    }
    this._lastAcceptedFrameTime = timestampMs;
  }

  private deliver(result: FrameResult): void {
    this._deliveredResult = result;
    this._resultCallback?.(result);

    if (this._debugCanvasCtx) {
      const { canvas } = this._debugCanvasCtx;
      this._debugCanvasCtx.clearRect(0, 0, canvas.width, canvas.height);
      if (result.hand || result.pose) {
        this.drawDebugFrame(this._debugCanvasCtx, result);
      }
    }
  }

  private drawDebugFrame(ctx: CanvasRenderingContext2D, result: FrameResult): void {
    if (result.hand) {
      this.drawDebugHandsFrame(ctx, result.hand);
    }
    if (result.pose) {
      this.drawDebugPoseFrame(ctx, result.pose);
    }
  }

  private drawDebugHandsFrame(ctx: CanvasRenderingContext2D, result: HandTrackerResult): void {
    this._drawingUtils ??= new DrawingUtils(ctx);
    const drawingUtils = this._drawingUtils;

    for (const landmarks of result.landmarks) {
      drawingUtils.drawConnectors(landmarks, HandLandmarker.HAND_CONNECTIONS, {
        color: "#00FF00",
        lineWidth: 5,
      });
      drawingUtils.drawLandmarks(landmarks, { color: "#FF0000", lineWidth: 2 });

      this.drawLandmarkLabels(ctx, landmarks);
    }
  }

  private drawDebugPoseFrame(ctx: CanvasRenderingContext2D, result: PoseTrackerResult): void {
    this._drawingUtils ??= new DrawingUtils(ctx);
    const drawingUtils = this._drawingUtils;

    for (const landmarks of result.landmarks) {
      drawingUtils.drawConnectors(landmarks, PoseLandmarker.POSE_CONNECTIONS, {
        color: "#9755b1",
        lineWidth: 5,
      });
      drawingUtils.drawLandmarks(landmarks, { color: "#3033d8", lineWidth: 2 });

      this.drawLandmarkLabels(ctx, landmarks);
    }
  }

  private drawLandmarkLabels(ctx: CanvasRenderingContext2D, landmarks: NormalizedLandmark[]): void {
    ctx.fillStyle = "blue";
    ctx.font = "12px Arial";
    for (let i = 0; i < landmarks.length; i++) {
      const x = landmarks[i].x * ctx.canvas.width;
      const y = landmarks[i].y * ctx.canvas.height;
      ctx.fillText(i.toString(), x, y);
    }
  }
}
