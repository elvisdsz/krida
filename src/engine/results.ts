import type { HandLandmarkerResult, PoseLandmarkerResult } from "@mediapipe/tasks-vision";
import type { GestureMap } from "../gestures/GestureMap";

export interface TrackerResult {
  startTimeMs: number;
  gestures?: GestureMap;
}

export interface HandTrackerResult extends HandLandmarkerResult, TrackerResult {}
export interface PoseTrackerResult extends PoseLandmarkerResult, TrackerResult {}

/** Result from processing a single video frame. */
export interface FrameResult {
  hand?: HandTrackerResult;
  pose?: PoseTrackerResult;
}
