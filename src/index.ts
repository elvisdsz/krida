export { VisionEngine, VisionEngineDefaults } from "./engine/VisionEngine";
export type { VisionEngineOptions, SmoothingConfig } from "./engine/VisionEngine";
export type {
  TrackerResult,
  HandTrackerResult,
  PoseTrackerResult,
  FrameResult,
  FrameInfo,
} from "./engine/results";

export { FrameProcessor } from "./frame/FrameProcessor";
export type { FrameProcessorOptions } from "./frame/FrameProcessor";

export { Session } from "./runtime/Session";
export type { SessionOptions, SessionFrameMode, SessionStartOptions } from "./runtime/Session";

export type { Scene } from "./scene/Scene";

export { OneEuroFilter, OneEuroFilterDefaults } from "./filters/OneEuroFilter";
export type { OneEuroFilterOptions } from "./filters/OneEuroFilter";
export type { LandmarkFilter } from "./filters/LandmarkFilter";

export { PerformanceMonitor } from "./perf/PerformanceMonitor";
export type { MetricName, MetricsRecorder } from "./perf/metrics";
export type { TaskName } from "./engine/InferenceCore";
export type {
  PerformanceMonitorOptions,
  PerformanceSnapshot,
  MetricStats,
  CameraAcquireMetric,
  ModelInitMetric,
} from "./perf/PerformanceMonitor";

export { GestureDetector } from "./gestures/GestureDetector";
export type {
  GestureState,
  GestureOptions,
  GestureDefaults,
  GestureReading,
} from "./gestures/GestureDetector";
export { GestureMap } from "./gestures/GestureMap";
export { PinchDetector } from "./gestures/PinchDetector";

export { fitCanvasToVideo } from "./dom/canvas";
