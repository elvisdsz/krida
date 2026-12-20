import type {
  HandLandmarkerResult,
  NormalizedLandmark,
  PoseLandmarkerResult,
} from "@mediapipe/tasks-vision";
import { LandmarkSmoother } from "../filters/LandmarkSmoother";
import { measure } from "../perf/metrics";
import type { PerformanceMonitor } from "../perf/PerformanceMonitor";
import { GestureDetector } from "../gestures/GestureDetector";
import { GestureProcessor } from "../gestures/GestureProcessor";
import type { CoreResult, InferenceCoreOptions, TaskName } from "./InferenceCore";
import type { InferenceRunner } from "./InferenceRunner";
import { MainThreadRunner } from "./MainThreadRunner";
import type { FrameResult, HandTrackerResult, PoseTrackerResult, TrackerResult } from "./results";
import { WorkerRunner } from "./WorkerRunner";

/** Default values for {@link VisionEngineOptions}. */
export const VisionEngineDefaults = {
  /** Path to directory containing MediaPipe vision task WASM files. */
  visionTaskFilesetPath: "/models/tasks-vision-wasm",
  /** Path to the hand landmarker model file. */
  handLandmarkerModelPath: "/models/hand_landmarker.task",
  /** Path to the pose landmarker model file. */
  poseLandmarkerModelPath: "/models/pose_landmarker.task",
  /** Delegate to use for model inference. */
  delegate: "CPU",
  /** Thread that loads the models and runs inference. */
  inferenceThread: "main",
  /** EMA smoothing factor for landmarks. (0, 1]. Lower = smoother. */
  smoothingAlpha: 0.35,
  /** Maximum number of hands to detect. */
  numHands: 2,
} as const satisfies Partial<VisionEngineOptions>;

export interface VisionEngineOptions {
  /**
   * Path to directory containing MediaPipe vision task WASM files. Worker mode loads
   * `vision_wasm_module_internal.js` and `.wasm` from it. Default: {@link VisionEngineDefaults.visionTaskFilesetPath}
   */
  visionTaskFilesetPath?: string;
  /** Enable the hand landmark detector. */
  handLandmarkerEnabled?: boolean;
  /** Enable the pose landmarker. */
  poseLandmarkerEnabled?: boolean;
  /** Path to the hand landmarker model file (.task). Default: {@link VisionEngineDefaults.handLandmarkerModelPath} */
  handLandmarkerModelPath?: string;
  /** Path to the pose landmarker model file (.task). Default: {@link VisionEngineDefaults.poseLandmarkerModelPath} */
  poseLandmarkerModelPath?: string;
  /** Delegate to use for model inference. Default: {@link VisionEngineDefaults.delegate} */
  delegate?: "CPU" | "GPU";
  /**
   * Thread that loads the models and runs inference. With `"worker"`, inference doesn't block the
   * main thread, and {@link VisionEngine.getFrameResult} returns the latest completed result,
   * usually one frame behind. Smoothing and gesture detectors always run on the main thread.
   * Default: {@link VisionEngineDefaults.inferenceThread}
   */
  inferenceThread?: "main" | "worker";
  /**
   * URL of the Krida `worker.js` script, used when `inferenceThread` is `"worker"`. It is started
   * as a module worker. Default: `worker.js` next to the Krida ES module. Required with the
   * CommonJS build.
   */
  workerUrl?: string | URL;
  /** EMA smoothing factor for landmarks. (0, 1]. Lower = smoother. Default: {@link VisionEngineDefaults.smoothingAlpha} */
  smoothingAlpha?: number;
  /** Maximum number of hands to detect (1 or 2). Default: {@link VisionEngineDefaults.numHands} */
  numHands?: number;
  /** Optional array of gesture detectors to run on hand tracking results. */
  handGestureDetectors?: GestureDetector<HandTrackerResult>[];
  /** Optional array of gesture detectors to run on pose tracking results. */
  poseGestureDetectors?: GestureDetector<PoseTrackerResult>[];
}

export class VisionEngine {
  private _runner!: InferenceRunner;
  private _isDestroyed: boolean = false;
  private _lastVideoTime: number = -1;
  private _seenVideoTime: number = -1;
  private _latestResult: FrameResult | null = null;
  /** Video time of `_latestResult`, or `null` if unknown (results from `submit()` don't carry it). */
  private _latestVideoTime: number | null = null;
  private readonly _emptyResult: FrameResult;
  private readonly _monitor: PerformanceMonitor | null;
  private readonly _hand: ResultPipeline<HandLandmarkerResult>;
  private readonly _pose: ResultPipeline<PoseLandmarkerResult>;

  private constructor(options: VisionEngineOptions, monitor: PerformanceMonitor | null) {
    const alpha = options.smoothingAlpha ?? VisionEngineDefaults.smoothingAlpha;
    this._monitor = monitor;
    this._hand = new ResultPipeline("hand", alpha, options.handGestureDetectors);
    this._pose = new ResultPipeline("pose", alpha, options.poseGestureDetectors);
    this._emptyResult = {
      hand: options.handLandmarkerEnabled
        ? {
            landmarks: [],
            worldLandmarks: [],
            handedness: [],
            handednesses: [],
            startTimeMs: -1,
            imageWidth: 0,
            imageHeight: 0,
          }
        : undefined,
      pose: options.poseLandmarkerEnabled
        ? {
            landmarks: [],
            worldLandmarks: [],
            startTimeMs: -1,
            imageWidth: 0,
            imageHeight: 0,
            close() {},
          }
        : undefined,
    };
  }

  /**
   * Create and initialize a new VisionEngine with the given options.
   *
   * Loads the enabled tracking models (in the worker when `inferenceThread` is `"worker"`) and
   * returns a fully initialized instance ready for use with {@link getFrameResult}. The returned
   * instance has no invalid intermediate state — it is either fully ready or this method throws.
   *
   * @param signal Aborts creation. In worker mode the worker is terminated at once. Main mode
   * can't interrupt loading, so it rejects once loading finishes.
   *
   * @throws If neither `handLandmarkerEnabled` nor `poseLandmarkerEnabled` is `true`.
   * @throws If the worker or any model fails to load. There is no fallback to the main thread.
   * @throws `signal.reason` if `signal` aborts.
   */
  static async create(
    options: VisionEngineOptions,
    performanceMonitor: PerformanceMonitor | null = null,
    signal?: AbortSignal,
  ): Promise<VisionEngine> {
    if (!options.handLandmarkerEnabled && !options.poseLandmarkerEnabled) {
      throw new Error(
        "VisionEngine: At least one of handLandmarkerEnabled or poseLandmarkerEnabled must be true.",
      );
    }

    const engine = new VisionEngine(options, performanceMonitor);
    const coreOptions = resolveCoreOptions(options);
    const onSubmitResult = engine.processCoreResult;

    const createStart = performance.now();
    const { runner, initMetrics } =
      (options.inferenceThread ?? VisionEngineDefaults.inferenceThread) === "worker"
        ? await WorkerRunner.create(
            resolveWorkerUrl(options.workerUrl),
            coreOptions,
            performanceMonitor,
            onSubmitResult,
            signal,
          )
        : await MainThreadRunner.create(coreOptions, performanceMonitor, onSubmitResult);
    if (signal?.aborted) {
      runner.destroy();
      signal.throwIfAborted();
    }
    engine._runner = runner;

    if (performanceMonitor) {
      performanceMonitor.recordWasmFilesetInit(initMetrics.wasmFilesetInitMs);
      if (initMetrics.hand) {
        performanceMonitor.recordHandModelInit(
          initMetrics.hand.downloadMs,
          initMetrics.hand.loadMs,
        );
      }
      if (initMetrics.pose) {
        performanceMonitor.recordPoseModelInit(
          initMetrics.pose.downloadMs,
          initMetrics.pose.loadMs,
        );
      }
      performanceMonitor.recordEngineInit(performance.now() - createStart);
      performanceMonitor.setRequestedDelegate(coreOptions.delegate);
    }
    return engine;
  }

  /**
   * The latest completed result, or `null` before the first one. A new object for each
   * processed frame, so `===` shows whether it changed.
   */
  get latestResult(): FrameResult | null {
    return this._latestResult;
  }

  /**
   * Submit the video's current frame for tracking, and return the latest completed result.
   * Calling again with the same video frame doesn't submit it again.
   *
   * - `"main"`: this frame's result.
   * - `"worker"`: the latest finished result, usually one frame behind. Frames are skipped
   *   while the worker is busy.
   *
   * Before the first result arrives, returns an empty result (no landmarks, `startTimeMs: -1`).
   *
   * @param video The video element containing the current frame to process.
   * @param startTimeMs Timestamp in milliseconds for the current frame.
   * `performance.now()` is preferred but `video.currentTime` is also a valid source.
   * If a non-monotonic value is provided (for example from playback timeline time),
   * VisionEngine will internally coerce it to remain strictly increasing.
   *
   * @returns Tracking result. `hand` and/or `pose` will be `undefined` if the respective model was not enabled.
   * @throws If called after {@link destroy} or after the worker failed. The instance must not be reused.
   */
  getFrameResult = (video: HTMLVideoElement, startTimeMs: number): FrameResult => {
    this.assertUsable("getFrameResult");
    const videoTime = video.currentTime;
    if (videoTime !== this._seenVideoTime) {
      // The video moved on before the previous frame could be submitted.
      if (this._seenVideoTime !== this._lastVideoTime) this._monitor?.recordSkippedFrame();
      this._seenVideoTime = videoTime;
    }
    if (videoTime !== this._lastVideoTime && this._runner.submit(video, startTimeMs)) {
      this._lastVideoTime = videoTime;
    }
    return this._latestResult ?? this._emptyResult;
  };

  /**
   * Process the video's current frame and resolve with its result, or with the cached result if
   * this frame was already processed this way. In worker mode it first waits for the frame the
   * worker is busy with.
   *
   * Call it from a render loop such as `requestAnimationFrame`. A cached result resolves without
   * yielding to the browser, so a tight `while` loop would block the page. Await each call before
   * making the next. A second call made while one is waiting rejects.
   *
   * @param video See {@link getFrameResult}.
   * @param startTimeMs See {@link getFrameResult}.
   * @throws If the engine is destroyed or the worker fails.
   */
  getFrameResultAsync = async (
    video: HTMLVideoElement,
    startTimeMs: number,
  ): Promise<FrameResult> => {
    this.assertUsable("getFrameResultAsync");
    const videoTime = video.currentTime;
    if (videoTime === this._latestVideoTime && this._latestResult) {
      return this._latestResult;
    }
    const result = this.processCoreResult(await this._runner.submitAndWait(video, startTimeMs));
    this._latestVideoTime = this._lastVideoTime = this._seenVideoTime = videoTime;
    return result;
  };

  /**
   * Release all engine-owned resources, terminating the worker if there is one.
   * Pending {@link getFrameResultAsync} calls reject. Safe to call multiple times.
   */
  destroy = (): void => {
    if (this._isDestroyed) {
      return;
    }
    this._isDestroyed = true;
    this._runner.destroy();
  };

  private processCoreResult = (raw: CoreResult): FrameResult => {
    this._latestVideoTime = null;
    const { startTimeMs, imageWidth, imageHeight } = raw;
    const frameInfo: FrameInfo = { startTimeMs, imageWidth, imageHeight };
    this._latestResult = {
      hand: raw.hand && this._hand.process(raw.hand, frameInfo, this._monitor),
      pose: raw.pose && this._pose.process(raw.pose, frameInfo, this._monitor),
    };
    return this._latestResult;
  };

  private assertUsable(method: string): void {
    if (this._isDestroyed) {
      throw new Error(
        `VisionEngine: ${method} called after destroy(). Create a new VisionEngine instance.`,
      );
    }
    if (this._runner.error) {
      throw this._runner.error;
    }
  }
}

/** Per-frame information shared by every task's result. */
type FrameInfo = Pick<TrackerResult, "startTimeMs" | "imageWidth" | "imageHeight">;

/** Smoothing and gesture detection for one task. */
class ResultPipeline<Raw extends { landmarks: NormalizedLandmark[][] }> {
  private readonly _task: TaskName;
  private readonly _smoother: LandmarkSmoother;
  private readonly _gestures: GestureProcessor<Raw & TrackerResult> | null;

  constructor(task: TaskName, alpha: number, detectors?: GestureDetector<Raw & TrackerResult>[]) {
    this._task = task;
    this._smoother = new LandmarkSmoother(alpha);
    this._gestures = detectors ? new GestureProcessor(detectors) : null;
  }

  process(
    taskResult: Raw,
    frameInfo: FrameInfo,
    monitor: PerformanceMonitor | null,
  ): Raw & TrackerResult {
    const landmarks = measure(monitor, `${this._task}.filter`, () =>
      this._smoother.apply(taskResult.landmarks),
    );
    const { startTimeMs, imageWidth, imageHeight } = frameInfo;
    const result: Raw & TrackerResult = {
      ...taskResult,
      landmarks,
      startTimeMs,
      imageWidth,
      imageHeight,
    };
    measure(monitor, `${this._task}.postProcessing`, () => {
      if (this._gestures) {
        result.gestures = this._gestures.process(result);
      }
    });
    return result;
  }
}

function resolveCoreOptions(options: VisionEngineOptions): InferenceCoreOptions {
  const D = VisionEngineDefaults;
  return {
    visionTaskFilesetPath: absoluteUrl(options.visionTaskFilesetPath ?? D.visionTaskFilesetPath),
    delegate: options.delegate ?? D.delegate,
    hand: options.handLandmarkerEnabled
      ? {
          modelPath: absoluteUrl(options.handLandmarkerModelPath ?? D.handLandmarkerModelPath),
          numHands: options.numHands ?? D.numHands,
        }
      : null,
    pose: options.poseLandmarkerEnabled
      ? { modelPath: absoluteUrl(options.poseLandmarkerModelPath ?? D.poseLandmarkerModelPath) }
      : null,
  };
}

/** Resolve against the page, since relative URLs in a worker resolve against the worker script. */
function absoluteUrl(url: string | URL): string {
  return new URL(url, document.baseURI).href;
}

function resolveWorkerUrl(workerUrl: string | URL | undefined): string {
  if (workerUrl !== undefined) {
    return absoluteUrl(workerUrl);
  }
  // `import.meta.url` is empty in the CommonJS build.
  if (!import.meta.url) {
    throw new Error(
      'VisionEngine: inferenceThread "worker" needs the `workerUrl` option in the CommonJS build.',
    );
  }
  return new URL("./worker.js", import.meta.url).href;
}
