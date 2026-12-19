import {
  FilesetResolver,
  HandLandmarker,
  PoseLandmarker,
  type HandLandmarkerResult,
  type PoseLandmarkerResult,
} from "@mediapipe/tasks-vision";
import { measure, type MetricsRecorder } from "../perf/metrics";
import type { ModelInitMetric } from "../perf/PerformanceMonitor";

/** A tracking task that produces landmarks. */
export type TaskName = "hand" | "pose";

/** Fully resolved, serializable options for {@link InferenceCore}. URLs must be absolute. */
export interface InferenceCoreOptions {
  visionTaskFilesetPath: string;
  delegate: "CPU" | "GPU";
  /** `null` disables the hand landmarker. */
  hand: { modelPath: string; numHands: number } | null;
  /** `null` disables the pose landmarker. */
  pose: { modelPath: string } | null;
}

export interface InitMetrics {
  wasmFilesetInitMs: number;
  hand: ModelInitMetric | null;
  pose: ModelInitMetric | null;
}

/**
 * How MediaPipe loads its WASM loader script. It must match the context {@link InferenceCore} runs in:
 * - `"script"`: a classic script (`vision_wasm_internal.js`), for the main thread.
 * - `"module"`: an ES module (`vision_wasm_module_internal.js`), for a module worker.
 */
export type WasmLoaderType = "script" | "module";

/** Raw landmarker output for one frame. A task's field is present only if that task is enabled. */
export interface CoreResult {
  /** Timestamp passed to the landmarkers, coerced to be strictly increasing. */
  startTimeMs: number;
  /** Width in pixels of the image the landmarkers ran on. */
  imageWidth: number;
  /** Height in pixels of the image the landmarkers ran on. */
  imageHeight: number;
  hand?: HandLandmarkerResult;
  pose?: PoseLandmarkerResult;
}

/**
 * Owns the MediaPipe landmarkers and runs inference on a frame.
 * Keep it free of DOM dependencies, since the same code runs on the main thread and in the worker.
 */
export class InferenceCore {
  private readonly _hand: HandLandmarker | null;
  private readonly _pose: PoseLandmarker | null;
  private _lastStartTimeMs: number = -1;

  private constructor(hand: HandLandmarker | null, pose: PoseLandmarker | null) {
    this._hand = hand;
    this._pose = pose;
  }

  /**
   * Load the WASM fileset and the enabled models.
   * @param wasmLoader See {@link WasmLoaderType}.
   * @throws If any of them fails to load. Models that did load are closed first.
   */
  static async create(
    options: InferenceCoreOptions,
    wasmLoader: WasmLoaderType,
  ): Promise<{ core: InferenceCore; initMetrics: InitMetrics }> {
    const { visionTaskFilesetPath, delegate, hand, pose } = options;
    const { value: fileset, ms: wasmFilesetInitMs } = await runTimed(() =>
      FilesetResolver.forVisionTasks(visionTaskFilesetPath, wasmLoader === "module"),
    );

    // MediaPipe's OffscreenCanvas check fails in iOS browsers other than Safari, and its fallback
    // needs `document`, which a worker doesn't have. Each landmarker needs its own canvas.
    const glCanvas = (): { canvas?: OffscreenCanvas } =>
      wasmLoader === "module" ? { canvas: new OffscreenCanvas(1, 1) } : {};

    const [handLoad, poseLoad] = await Promise.allSettled([
      hand &&
        loadTask("hand landmarker", hand.modelPath, fileset.wasmLoaderPath, (modelAssetBuffer) =>
          HandLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetBuffer, delegate },
            numHands: hand.numHands,
            runningMode: "VIDEO",
            ...glCanvas(),
          }),
        ),
      pose &&
        loadTask("pose landmarker", pose.modelPath, fileset.wasmLoaderPath, (modelAssetBuffer) =>
          PoseLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetBuffer, delegate },
            runningMode: "VIDEO",
            ...glCanvas(),
          }),
        ),
    ]);

    const handLoaded = fulfilledValue(handLoad);
    const poseLoaded = fulfilledValue(poseLoad);
    const core = new InferenceCore(handLoaded?.task ?? null, poseLoaded?.task ?? null);

    for (const load of [handLoad, poseLoad]) {
      if (load.status === "rejected") {
        core.close();
        throw load.reason;
      }
    }

    return {
      core,
      initMetrics: {
        wasmFilesetInitMs,
        hand: handLoaded?.metric ?? null,
        pose: poseLoaded?.metric ?? null,
      },
    };
  }

  /**
   * Run every enabled landmarker on `image`.
   *
   * @param startTimeMs Frame timestamp. Values that don't increase (e.g. media time after a seek)
   * are coerced to the previous value + 1, as MediaPipe requires strictly increasing timestamps.
   */
  detect(image: TexImageSource, startTimeMs: number, recorder: MetricsRecorder | null): CoreResult {
    const ts = startTimeMs > this._lastStartTimeMs ? startTimeMs : this._lastStartTimeMs + 1;
    this._lastStartTimeMs = ts;

    const hand = this._hand;
    const pose = this._pose;
    const { width: imageWidth, height: imageHeight } = imageSize(image);
    return {
      startTimeMs: ts,
      imageWidth,
      imageHeight,
      hand: hand
        ? measure(recorder, "hand.inference", () => hand.detectForVideo(image, ts))
        : undefined,
      pose: pose
        ? measure(recorder, "pose.inference", () => pose.detectForVideo(image, ts))
        : undefined,
    };
  }

  close(): void {
    closeTask("hand landmarker", this._hand);
    closeTask("pose landmarker", this._pose);
  }
}

/** Pixel size of an image source. Property checks, not `instanceof`: a worker has no DOM classes. */
function imageSize(image: TexImageSource): { width: number; height: number } {
  if ("displayWidth" in image) return { width: image.displayWidth, height: image.displayHeight }; // VideoFrame
  if ("videoWidth" in image) return { width: image.videoWidth, height: image.videoHeight }; // <video>
  if ("naturalWidth" in image) return { width: image.naturalWidth, height: image.naturalHeight }; // <img>
  return { width: image.width, height: image.height };
}

async function loadTask<T>(
  name: string,
  modelPath: string,
  wasmLoaderPath: string,
  create: (modelAssetBuffer: Uint8Array) => Promise<T>,
): Promise<{ task: T; metric: ModelInitMetric }> {
  const { value: buffer, ms: downloadMs } = await runTimed(() => fetchModelBuffer(modelPath));
  try {
    const { value: task, ms: loadMs } = await runTimed(() => create(buffer));
    return { task, metric: { downloadMs, loadMs } };
  } catch (error) {
    // MediaPipe loads the WASM loader here, so a missing WASM file surfaces as a bare browser error.
    throw new Error(
      `VisionEngine: failed to initialize the ${name} with the WASM loader ${wasmLoaderPath} and the model ${modelPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

function fulfilledValue<T>(result: PromiseSettledResult<T>): T | null {
  return result.status === "fulfilled" ? result.value : null;
}

function closeTask(name: string, task: { close(): void } | null): void {
  try {
    task?.close();
  } catch (error) {
    console.warn(`VisionEngine: failed to close ${name}.`, error);
  }
}

async function runTimed<T>(operation: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const start = performance.now();
  const value = await operation();
  return { value, ms: performance.now() - start };
}

async function fetchModelBuffer(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(
      `VisionEngine: failed to fetch model from ${res.url || url}: ${res.status} ${res.statusText}`,
    );
  }
  return new Uint8Array(await res.arrayBuffer());
}
