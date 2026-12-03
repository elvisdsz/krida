# Krida Sandbox

A minimal hand-tracking sandbox for manual testing.

It runs the hand landmarker on GPU by default, with a `PinchDetector` attached, and draws a
single dot at the midpoint between the thumb and index fingertip - green while
the pinch is inactive and orange once it activates. Pose tracking is disabled.

`debugView` is on, so the library also injects its own overlay canvas showing the
hand skeleton and numbered landmark indices.

A HUD in the bottom-left refreshes once a second with the measured FPS and mean
hand/pose inference times. **Copy Snapshot** puts the full `PerformanceMonitor`
snapshot on the clipboard as JSON.

## How to run

From the **project root**:

```sh
npm run build
npx serve .
```

Then open [http://localhost:3000/sandbox/](http://localhost:3000/sandbox/) in the browser.

Append `?run=<label>` to tag a run — the label appears in the HUD and in the
exported snapshot, which is handy when comparing several runs.

Append `?inferenceThread=worker` to load the models and run inference in a web worker
(`dist/worker.js`) instead of on the main thread. The HUD shows which mode is active, and in
worker mode also shows skipped frames and mean latency, since FPS reads about the same in both modes.

Append `?delegate=CPU` to run inference on the CPU instead of the GPU. The HUD shows the active
delegate next to the mode.

Combine the parameters to compare runs, e.g. `?run=worker-cpu&inferenceThread=worker&delegate=CPU`.

> The sandbox loads the MediaPipe WASM runtime and hand-landmarker model from CDN
> on first load, so an internet connection is required.
