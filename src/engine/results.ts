import type { HandLandmarkerResult, PoseLandmarkerResult } from "@mediapipe/tasks-vision";
import type { LandmarkFilter } from "../filters/LandmarkFilter";
import type { GestureMap } from "../gestures/GestureMap";

export interface TrackerResult {
  /** Frame time in milliseconds, as passed to the engine, made strictly increasing. */
  startTimeMs: number;
  /** Frame width in pixels. Landmark x is a fraction of it. `0` before the first result. */
  imageWidth: number;
  /** Frame height in pixels. Landmark y is a fraction of it. `0` before the first result. */
  imageHeight: number;
  gestures?: GestureMap;
}

/** Per-frame information shared by every task's result, and passed to each {@link LandmarkFilter}. */
export type FrameInfo = Pick<TrackerResult, "startTimeMs" | "imageWidth" | "imageHeight">;

export interface HandTrackerResult extends HandLandmarkerResult, TrackerResult {}
export interface PoseTrackerResult extends PoseLandmarkerResult, TrackerResult {}

/** Result from processing a single video frame. */
export interface FrameResult {
  hand?: HandTrackerResult;
  pose?: PoseTrackerResult;
}
