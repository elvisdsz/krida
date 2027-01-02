# Changelog

## 0.5.0 - 2027-01-02

1€ filter landmark smoothing.

### Breaking

- Landmarks are smoothed with a 1€ filter by default, set with the new `smoothing` option, which replaces `smoothingAlpha`. `smoothing: { minCutoff: 2.6, beta: 0 }` is close to the old default at 30 fps.
- `EMAFilter` is removed. A `OneEuroFilter` with `beta: 0` smooths the same way, but by time instead of by frame.
- `LandmarkFilter.filter()` takes a second argument: the `FrameInfo` of the frame the landmarks come from.

### Added

- `smoothing` on `VisionEngineOptions`: 1€ options, a `LandmarkFilter` factory or `false`, for both tasks or per task as `{ hand, pose }`. Defaults are in `VisionEngineDefaults.smoothing`.
- `OneEuroFilter`, with `OneEuroFilterOptions` and `OneEuroFilterDefaults`. It can also smooth `worldLandmarks`, with `coordinates: "world"`.
- `SmoothingConfig` and `FrameInfo` type exports.

### Fixed

- An invalid smoothing config now makes `VisionEngine.create()` reject before loading any model, instead of throwing at the first detection.

## 0.4.0 - 2026-12-26

Time-based gesture waits and a more reliable `PinchDetector`.

### Breaking

- `GestureOptions.holdFrames` is removed. Use `activateAfterMs`: `holdFrames: 2` at 30 fps is about `activateAfterMs: 30`.
- Custom detectors pass their defaults to the `GestureDetector` constructor as a `GestureDefaults`, where the waits are optional (default `0`), in place of `Required<Omit<GestureOptions, "name">>`.
- `GestureDetector` throws a `RangeError` if `activateAt` or `deactivateAt` is outside 0 to 1, or if a wait is negative or not finite.

### Added

- `activateAfterMs` and `deactivateAfterMs` on `GestureOptions`: how long confidence must stay past its threshold before the gesture activates or deactivates, in milliseconds of frame time. `deactivateAfterMs` also bridges brief tracking dropouts.
- `GestureDefaults` type export.
- `imageWidth` and `imageHeight` on `TrackerResult`: the size in pixels of the frame the landmarks come from.

### Changed

- While a gesture is active, `position` keeps the last position on frames where none is detected.

### Fixed

- `PinchDetector` is more reliable and no longer depends on distance from the camera. Custom `activateAt`/`deactivateAt` values for it may need retuning.

## 0.3.2 - 2026-12-14

Hotfix for worker inference mode on iOS.

### Fixed

- Worker mode failed to start in iOS browsers other than Safari. MediaPipe's `OffscreenCanvas` check misreads their user agents and falls back to `document.createElement`, which doesn't exist in a worker. The worker now passes each landmarker its own `OffscreenCanvas`.
- In worker mode on iOS, landmarks were stretched. WebKit reports camera frames at the sensor's sideways size with no rotation, so MediaPipe scaled landmarks by the wrong size. Frames whose size doesn't match the video are now redrawn at the video's size before they are sent to the worker.

## 0.3.1 - 2026-12-12

Hotfix for worker inference mode failing to start under the Vite dev server.

### Fixed

- Worker mode failed to start under the Vite dev server with `Cannot use import statement outside a module`. `worker.js` was a classic script, and Vite adds `import` statements to the scripts it serves. It is now built and started as a module worker.
- In worker mode, a landmarker that failed to initialize with an error whose `cause` can't be cloned left `VisionEngine.create()` waiting forever. Such an error is now sent without its `cause`.

### Changed

- Worker mode loads MediaPipe's ES module WASM loader, `vision_wasm_module_internal.js` and `vision_wasm_module_internal.wasm`, from `visionTaskFilesetPath`. Both ship in the `wasm/` folder of `@mediapipe/tasks-vision`, so serving the whole folder or a CDN path needs no change. If you copied only the `vision_wasm_internal.*` files, add these two. Main-thread mode is unchanged.
- A landmarker that fails to initialize now reports its WASM loader and model paths in the error, with the original error as its `cause`.
- `npm run build` now fails if `dist/worker.js` contains static imports or exports.

## 0.3.0 - 2026-12-04

Worker-thread inference, exact-frame async APIs, and API renames. Breaking for anyone on 0.2.0.

### Breaking

- `FrameLoop` is renamed `FrameProcessor`, `FrameLoopOptions` to `FrameProcessorOptions`, and the `frameLoopOptions` option on `Session.start()` to `frameProcessorOptions`.
- `FrameLoop.start(video, callback)` is replaced by `FrameProcessor.bind(video, onResult?)` followed by `FrameProcessor.startLoop()`. `startLoop()` throws if the processor has not been bound.
- `FrameLoop.stop()` is now `FrameProcessor.stopLoop()`. It keeps the binding, so `startLoop()` resumes the loop, while `destroy()` releases it. Previously `stop()` cleared the callback, which then had to be passed again.
- `FrameLoop.isRunning` is now `FrameProcessor.isLooping`.
- `Session.isRunning` is replaced by `Session.isActive`.
- `Scene.updateTracker()` is renamed `Scene.onFrame()`.
- `TrackerResult`, the per-frame `{ hand?, pose? }` container passed to `Scene.onFrame()`, is renamed `FrameResult`. `TrackerResult` is now the base interface shared by `HandTrackerResult` and `PoseTrackerResult`.
- `VisionEngine.getTrackerResult()` is renamed `VisionEngine.getFrameResult()`.
- `VisionEngine.getFrameResult()` no longer takes a `performanceMonitor` argument. The engine records into the monitor passed to `VisionEngine.create()`.
- `PerformanceMonitor`'s per-frame methods (`recordFrameTime()`, `recordHandInference()`, `recordPoseFilter()` and the rest) are replaced by `record(name, ms)` with a `MetricName` such as `"hand.inference"`. The snapshot shape is unchanged apart from the new fields below.
- The `@mediapipe/tasks-vision` peer dependency is now exactly `0.10.35`, the version bundled into `worker.js`. Krida stays on 0.10.x because MediaPipe 1.0.0 to 1.2.3 send usage data to Google.

### Added

- `frameMode` option on `Session.start()`: `"looped"` (default) or `"manual"`, where the host schedules updates.
- `Session.update(timestampMs?)` and `FrameProcessor.update(timestampMs?)` submit at most one new video frame and return a new `FrameResult`, or `null` if there is no new result. `Session.update()` also returns `null` if the session is not active.
- `inferenceThread` option on `VisionEngineOptions`: `"main"` (default) or `"worker"`, which loads the models and runs inference in a web worker (`dist/worker.js`, also exported as `krida/worker.js`).
- `workerUrl` option on `VisionEngineOptions`, to point at `worker.js` when the default location doesn't work.
- `VisionEngine.getFrameResultAsync()`, `FrameProcessor.updateAsync()` and `Session.updateAsync()` resolve with the result for exactly the current video frame.
- `VisionEngine.latestResult`, the latest completed result.
- Optional `signal` argument on `VisionEngine.create()` to abort initialization. `Session` passes its own, so destroying a starting session also stops a worker that is still loading.
- `PerformanceSnapshot` fields for worker mode: `capture`, `latency` and `skippedFrames`.
- `MetricName`, `MetricsRecorder` and `TaskName` type exports.
- `scenes` is now optional on `Session.start()`.
- `SessionFrameMode` type export.

### Fixed

- `Session.destroy()` removes the debug overlay canvas it created, and `start()` no longer mutates the caller's `frameProcessorOptions`.
- Models load the same way whether or not a `PerformanceMonitor` is passed. Previously, monitoring switched model loading to a different path, so it measured something other than what runs in production.

## 0.2.0 - 2026-08-31

Substantial API rework. Breaking for anyone on 0.1.0.

### Breaking

- `App` is replaced by the `Scene` interface. Implement `updateTracker(result)` instead of `draw()`, plus optional `onStart` / `onStop` lifecycle hooks.
- `RenderLoop` is replaced by `FrameLoop`, which decouples tracking from drawing. `renderLoopOptions` is now `frameLoopOptions`.
- `Session.start()` takes `scenes: Scene[]` instead of a single `app`, and no longer takes a `canvas` — scenes own their own rendering.
- `EMAFilter` and `LandmarkFilter` are now named exports instead of default exports.
- `EMAFilter` requires an explicit `alpha`; the previous default was removed.

### Added

- `Scene` interface. A session can drive several scenes at once.
- Gesture detection: `GestureDetector`, `GestureMap`, `PinchDetector`, and the `GestureState`, `GestureOptions`, and `GestureReading` types.
- `fitCanvasToVideo` helper that keeps canvas drawing resolution matched to the video's intrinsic size.
- `debugView` option on `Session.start()`, which draws landmark connections and indices onto an injected overlay canvas.
- `performanceMonitor` option on `Session.start()`, receiving session-wide and per-frame metrics.

## 0.1.0 and earlier

Released before this changelog was kept.
