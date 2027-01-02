# Krida

[![CI](https://img.shields.io/github/actions/workflow/status/elvisdsz/krida/ci.yml?branch=main&label=CI)](https://github.com/elvisdsz/krida/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/krida.svg)](https://www.npmjs.com/package/krida)
[![license](https://img.shields.io/npm/l/krida.svg)](LICENSE)

An engine for building interactive experiences with real-time camera-based tracking.

> **Status:** Pre-1.0. The API may change between releases.

## Overview

Implement `Scene`, pass a `<video>` element to `Session`, and receive per-frame tracking data in your `onFrame()` callback. Session manages webcam setup, model loading, and cleanup. Tracking currently runs on MediaPipe models; additional backend support is planned.

## Installation

```sh
npm install krida
```

npm and pnpm install Krida's peer dependencies automatically. With Yarn, also add the peer dependencies it warns about.

> **Note:** MediaPipe model files and WASM bundle must be served, with the WASM bundle matching the installed MediaPipe version. See [`sandbox/`](sandbox/) for a CDN-based example.

## Quick Start

```ts
import { Session, fitCanvasToVideo, type Scene, type FrameResult } from "krida";

// Get references to the HTML elements.
const video = document.querySelector("video") as HTMLVideoElement;
const canvas = document.querySelector("canvas") as HTMLCanvasElement;
const ctx = canvas.getContext("2d")!;

// Keep the canvas drawing resolution matched to the camera's intrinsic size.
fitCanvasToVideo(canvas, video);

// Define a scene.
const pointerScene: Scene = {
  onFrame(result: FrameResult) {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const hand of result.hand?.landmarks ?? []) {
      const tip = hand[8]; // index finger tip
      ctx.fillRect(tip.x * canvas.width, tip.y * canvas.height, 4, 4);
    }
  },
};

// Create and start a Krida session with the scene.
const session = new Session();
await session.start({
  video,
  scenes: [pointerScene],
  visionEngineOptions: {
    handLandmarkerEnabled: true,
    visionTaskFilesetPath: "/models/tasks-vision-wasm",
    handLandmarkerModelPath: "/models/hand_landmarker.task",
  },
});
```

Minimal HTML:

<!-- prettier-ignore -->
```html
<video autoplay playsinline muted></video>
<canvas></canvas>
```

> **Note:** Landmark coordinates are normalized to `[0, 1]`, so multiply by your canvas dimensions when drawing.

Krida runs in the browser and uses `getUserMedia()`, so camera access requires a secure context such as `https://` or `http://localhost`.

## Core Concepts

**`Scene`** — the interface you implement. Provide an `onFrame(frameResult)` method called once per processed frame, and optional `onStart` / `onStop` lifecycle hooks. A session can run several scenes at once.

**`Session`** — top-level orchestrator. Acquires the webcam, initializes `VisionEngine` and `FrameProcessor`, forwards each frame's results to every managed scene, and cleans up when the user leaves the page.

**`VisionEngine`** — runs tracking inference each frame, on the main thread or in a web worker, caches the latest result, smooths landmark output via built-in filtering, and applies any configured gesture detectors.

**`FrameProcessor`** — passes video frames to the engine and hands each `FrameResult` to its callback, in a loop or on demand via `update()`. Supports an FPS cap for the loop and an optional debug overlay canvas.

## API Reference

### Scene Interface

```ts
interface Scene {
  onFrame(result: FrameResult): void;
  onStart?(): void;
  onStop?(): void;
}
```

`FrameResult.hand` contains per-hand `landmarks` arrays (normalized `{x, y, z}` points). `FrameResult.pose` contains pose landmark data. Both may be `undefined` if the respective tracker is disabled.

`onFrame()` fires once per new result, at most once per camera frame. With `inferenceThread: "worker"`, results are usually one frame behind (see [Worker inference](#worker-inference)).

---

### Session

```ts
new Session(options?: SessionOptions)
session.start(options: SessionStartOptions): Promise<void>
session.destroy(): void
session.addScene(...scenes: Scene[]): void
session.removeScene(scene: Scene): boolean
session.update(timestampMs?: number): FrameResult | null
session.updateAsync(timestampMs?: number): Promise<FrameResult | null>
session.isActive: boolean
```

`SessionOptions.autoCleanupOnPageLifecycle` (default: `true`) automatically calls `destroy()` when the user leaves the page (on `pagehide` or `beforeunload`).

`SessionStartOptions`:

- `video` — the `<video>` element that receives webcam frames (required)
- `scenes` — array of `Scene` instances to drive (can be omitted, e.g. to use the result returned by `session.update()` instead, or to add scenes later via `addScene()`)
- `visionEngineOptions` — engine initialization options (required)
- `frameMode` — `"looped"` (default) lets the session schedule updates with `requestAnimationFrame`; `"manual"` lets the host schedule updates by calling `session.update()`
- `frameProcessorOptions` — options forwarded to the internal `FrameProcessor`
- `debugView` — `true` to overlay landmark connections and labels (default: `false`)
- `mediaStreamConstraints` — constraints for `getUserMedia` (default: `{ video: true }`)
- `performanceMonitor` — a `PerformanceMonitor` to receive session and per-frame metrics

Use `frameMode: "manual"` when another render loop owns scheduling. Call `session.update(timestampMs)` from that loop; it submits at most one new video frame and returns the new result, or `null` if the session is not active or there is no new result. `session.updateAsync(timestampMs)` instead resolves with the result for exactly the current video frame; await each call before making the next. Both throw if the session is active but `frameMode` is not `"manual"`. `timestampMs` must be in milliseconds and monotonic. `performance.now()` and a `requestAnimationFrame` callback's timestamp work. A seconds-based elapsed-time value, such as three.js's `Clock.getElapsedTime()`, does not.

`addScene()` throws if the session is not active; pass scenes via `start()` instead of adding them beforehand. `destroy()` is safe to call multiple times and calls `onStop()` on every active scene.

With `debugView: true`, Krida creates its own absolutely-positioned overlay canvas and appends it to the video's parent element, so give that parent `position: relative`.

---

### VisionEngine

Created internally by `Session`, or directly via `VisionEngine.create(options)`.

Key options:

- `handLandmarkerEnabled` / `poseLandmarkerEnabled` — at least one must be `true`
- `visionTaskFilesetPath` — path to the MediaPipe WASM bundle, the `wasm/` folder of `@mediapipe/tasks-vision` (default: `"/models/tasks-vision-wasm"`)
- `handLandmarkerModelPath` / `poseLandmarkerModelPath` — `.task` model file paths (defaults: `"/models/hand_landmarker.task"`, `"/models/pose_landmarker.task"`)
- `delegate` — inference backend: `"CPU"` or `"GPU"` (default: `"CPU"`; GPU requires WebGL2)
- `inferenceThread` — where models load and inference runs: `"main"` or `"worker"` (default: `"main"`). See [Worker inference](#worker-inference)
- `workerUrl` — URL of Krida's `worker.js`, for `inferenceThread: "worker"` (default: `worker.js` next to the Krida module)
- `smoothing` — landmark smoothing, for both tasks or per task (default: a 1€ filter tuned for each task). See [Smoothing](#smoothing)
- `numHands` — max hands to detect, `1` or `2` (default: `2`); only used by hand landmarker
- `handGestureDetectors` / `poseGestureDetectors` — gesture detectors to run on each frame's results

Defaults are exported as `VisionEngineDefaults`.

```ts
VisionEngine.create(options, performanceMonitor?, signal?): Promise<VisionEngine>
engine.getFrameResult(video, timestampMs): FrameResult
engine.getFrameResultAsync(video, timestampMs): Promise<FrameResult>
engine.latestResult: FrameResult | null
engine.destroy(): void
```

`getFrameResult()` submits the video's current frame and returns the latest completed result. `getFrameResultAsync()` resolves with the result for exactly that frame. `create()` rejects if a model or the worker fails to load, or if `signal` aborts.

#### Worker inference

With `inferenceThread: "worker"`, the tracking models load in a web worker and inference runs there, so neither blocks the main thread or your render loop. Smoothing and gesture detectors still run on the main thread, so custom `GestureDetector`s work in both modes.

- **Staleness:** `getFrameResult()`, `update()` and scenes get the latest finished result, usually one frame behind; compare its `startTimeMs` to see which frame it came from. New frames are skipped while the worker is busy. Before the first result, `getFrameResult()` returns an empty result with `startTimeMs: -1`.
- **Exact results:** `getFrameResultAsync()`, `FrameProcessor.updateAsync()` and `Session.updateAsync()` wait for the worker if it's busy, and return the cached result if the current frame was already processed this way. Call them from your render loop (e.g. `requestAnimationFrame`), not a tight `while` loop, and await each call before making the next; a second call made while one is already waiting rejects.
- **Finding `worker.js`:** by default Krida loads `worker.js` from next to its own module, using `new URL("./worker.js", import.meta.url)`. Vite and webpack 5 recognize this pattern and copy the file into your build. Set `workerUrl` when that doesn't work:
  - Krida loaded from a CDN: browsers only start workers from the page's own origin, so serve `worker.js` yourself.
  - Vite dev server before Vite 8: dependency pre-bundling leaves `worker.js` behind. Set `workerUrl` or add `krida` to `optimizeDeps.exclude`.
  - The CommonJS build: `workerUrl` is required.
  - Bundlers that don't handle the pattern: copy `node_modules/krida/dist/worker.js` (also exported as `krida/worker.js`) to your public assets.
- **WASM files:** `worker.js` runs as a module worker, so it loads MediaPipe's ES module WASM loader, `vision_wasm_module_internal.js` and `vision_wasm_module_internal.wasm`, from `visionTaskFilesetPath`. The main thread loads the classic `vision_wasm_internal.*` files instead, or `vision_wasm_nosimd_internal.*` on browsers without WebAssembly SIMD. Serve the whole `wasm/` folder of `@mediapipe/tasks-vision` so both modes work.
- **Paths:** relative `visionTaskFilesetPath` and model paths are resolved against the page before they are sent to the worker.
- **Errors:** if the worker or a model fails to load, `create()` rejects; there is no automatic fallback to the main thread. If the worker fails later, the engine becomes unusable, like after `destroy()`, and pending async calls reject.
- **Browser support:** worker mode requires module workers and `VideoFrame` support.

#### Smoothing

Landmarks are smoothed with a 1€ filter by default, which cuts jitter without adding much lag. Set `smoothing` for both tasks, or per task as `{ hand, pose }`:

```ts
smoothing: { minCutoff: 0.5, beta: 20 } // 1€ options; options left out use the task's default
smoothing: { hand: false } // raw hand landmarks; pose keeps its default
smoothing: () => new MyFilter() // any LandmarkFilter, one per tracked subject
```

- **1€ options:** `minCutoff` (lower = steadier at rest), `beta` (higher = less lag when moving) and `dCutoff` (rarely needs changing).
- **Custom filters** implement `LandmarkFilter`: `filter(raw, frame)` returns one subject's smoothed landmarks, given the `FrameInfo` they come from, and `reset()` clears its state.
- **`worldLandmarks`** aren't smoothed. To smooth them yourself, use a `new OneEuroFilter({ coordinates: "world" })` per subject, with its own tuning.

---

### FrameProcessor

```ts
new FrameProcessor(visionEngine, options?: FrameProcessorOptions, monitor?: PerformanceMonitor | null)
processor.bind(video: HTMLVideoElement, onResult?: (result: FrameResult) => void): void
processor.startLoop(): void
processor.update(timestampMs?: number): FrameResult | null
processor.updateAsync(timestampMs?: number): Promise<FrameResult | null>
processor.stopLoop(): void
processor.destroy(): void
processor.debugCanvas: HTMLCanvasElement | null   // setter only
processor.isLooping: boolean
```

`FrameProcessorOptions`:

- `targetFPS` — cap the frame processing rate for both `startLoop()` and `update()`. `null` for uncapped (default: `30`)
- `debugCanvas` — canvas to draw landmark connections, dots, and index labels onto (default: `null`, disabled)

Call `bind()` before `startLoop()`, or call `update()` to process frames from an external scheduler. `stopLoop()` keeps the binding, so `startLoop()` resumes the loop. `destroy()` stops the loop and releases the binding but leaves the `VisionEngine` intact, so a shared engine can outlive the processor.

`update()` returns `null` when there is no new result; a result that arrived since the last call is delivered even when `targetFPS` throttles the call. `updateAsync()` resolves with the result for exactly the current frame and ignores `targetFPS`. Both deliver results to the `onResult` callback and debug canvas.

Prefer `debugView: true` on `session.start()` unless you want to supply and position the overlay canvas yourself.

---

### Gestures

Attach detectors to the engine, then read their state off the tracker result:

```ts
import { PinchDetector } from "krida";

await session.start({
  video,
  scenes: [pointerScene],
  visionEngineOptions: {
    handLandmarkerEnabled: true,
    handGestureDetectors: [new PinchDetector()],
  },
});

// Inside pointerScene:
onFrame(result) {
  const pinch = result.hand?.gestures?.get("pinch");
  if (pinch?.justActivated) {
    console.log("pinched at", pinch.position);
  }
}
```

`result.hand.gestures` is a `GestureMap`: `get(name)`, `active()`, `justActivated()`, `justDeactivated()`, and iterable as `[name, state]` pairs.

Each `GestureState` carries `confidence`, `isActive`, `justActivated`, `justDeactivated`, `activeSince`, and `position`. Each time the gesture activates or deactivates, `justActivated` or `justDeactivated` is true on exactly one result. Frames the engine skips don't lose them, but code that reads results on its own schedule can miss or repeat one. Such code should compare `isActive` with its own previous value.

Every detector accepts `GestureOptions` to tune its activation state machine: `name`, `activateAt` and `deactivateAt` (confidence thresholds from 0 to 1; `deactivateAt` must not exceed `activateAt`), `activateAfterMs` (how long confidence must stay at or above `activateAt` before activating), and `deactivateAfterMs` (how long it must stay below `deactivateAt` before deactivating, which also bridges brief tracking dropouts). Both waits are in milliseconds of frame time, so they take about the same time at any frame rate, rounded up to the next frame. Subclass `GestureDetector` to add your own.

---

### PerformanceMonitor

```ts
new PerformanceMonitor(options?: PerformanceMonitorOptions)
monitor.snapshot(): PerformanceSnapshot
```

Pass a `PerformanceMonitor` instance to `session.start()`. Call `snapshot()` at any time to get metrics such as `actualFPS`, `frameTime`, `handInference`, `poseInference`, model init timings, and more. In worker mode, timings measured in the worker are passed back to the main-thread monitor, and the snapshot adds `capture` (time to capture a frame), `latency` (capture to result) and `skippedFrames` (frames skipped because the worker was busy). `actualFPS` and `frameTime` count frames accepted for processing, including ones the worker skipped, so in worker mode use `skippedFrames` and `latency.count` for frames actually processed.

---

### fitCanvasToVideo

```ts
fitCanvasToVideo(canvas: HTMLCanvasElement, video: HTMLVideoElement, signal?: AbortSignal): void
```

Sets the canvas drawing resolution (`canvas.width` / `canvas.height`) to the video's intrinsic dimensions and keeps them in sync on `resize`. Does not affect the canvas CSS layout size. Pass an `AbortSignal` to detach the listener.

## Examples

See [`sandbox/`](sandbox/) for a minimal working implementation with hand-tracking, pose-tracking, debug overlay, performance monitor, and CDN-hosted models.

## License

[MIT](LICENSE)
