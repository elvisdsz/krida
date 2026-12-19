import type { HandTrackerResult } from "../engine/results";
import {
  GestureDetector,
  type GestureDefaults,
  type GestureOptions,
  type GestureReading,
} from "./GestureDetector";
import { centroid3D } from "../math/vector3D";
import { clamp } from "../math/utils";

/**
 * Detects a thumb–index pinch on the first detected hand. The pinch ratio is the tip-to-tip
 * distance divided by the palm size, so it doesn't depend on hand size or distance from the camera.
 */
export class PinchDetector extends GestureDetector<HandTrackerResult> {
  /** Pinch ratio at or below which confidence is 1. */
  private static readonly RATIO_CLOSED = 0.16;
  /** Pinch ratio at or above which confidence is 0. */
  private static readonly RATIO_OPEN = 0.62;

  // Activates below a pinch ratio of about 0.32 and releases above about 0.39. At 30 fps that's
  // on the 2nd pinched frame and the 3rd open frame.
  private static readonly DEFAULTS = {
    activateAt: 0.65,
    deactivateAt: 0.5,
    activateAfterMs: 30,
    deactivateAfterMs: 60,
  } as const satisfies GestureDefaults;

  constructor(options: GestureOptions = {}) {
    super("pinch", PinchDetector.DEFAULTS, options);
  }

  protected detect(trackerResult: HandTrackerResult): GestureReading {
    if (trackerResult.landmarks.length === 0) {
      return { confidence: 0, position: null };
    }

    const hand = trackerResult.landmarks[0]; // First detected hand
    // Scale to pixels: normalized x and y are fractions of different lengths.
    const sx = trackerResult.imageWidth || 1;
    const sy = trackerResult.imageHeight || 1;
    const dist = (a: number, b: number): number =>
      Math.hypot((hand[a].x - hand[b].x) * sx, (hand[a].y - hand[b].y) * sy);

    // Mean side of the palm triangle: wrist (0), index base (5), pinky base (17).
    const palmSize = (dist(0, 5) + dist(5, 17) + dist(0, 17)) / 3;
    const ratio = palmSize > 0 ? dist(4, 8) / palmSize : Infinity;

    const confidence = clamp(
      (PinchDetector.RATIO_OPEN - ratio) / (PinchDetector.RATIO_OPEN - PinchDetector.RATIO_CLOSED),
      0,
      1,
    );

    return {
      confidence,
      position: centroid3D([hand[4], hand[8]]),
    };
  }
}
