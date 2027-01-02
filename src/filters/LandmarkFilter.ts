import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import type { FrameInfo, TrackerResult } from "../engine/results";

/**
 * Interface for landmark filters.
 *
 * A LandmarkFilter is a stateful object that processes one subject's landmarks per frame. Each
 * call to {@link filter} blends the incoming raw landmarks with internal state and returns the
 * filtered result.
 *
 * Use one instance **per tracked subject**. The caller manages the filters and resets them when a
 * subject disappears.
 */
export interface LandmarkFilter {
  /**
   * Process one frame of raw landmarks and return the filtered output.
   * The returned array must have the same length as `raw`.
   *
   * @param frame The frame the landmarks come from. A {@link TrackerResult} can be passed as is.
   */
  filter(raw: NormalizedLandmark[], frame: FrameInfo): NormalizedLandmark[];

  /** Reset internal state (e.g. when the tracked subject disappears). */
  reset(): void;
}
