import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import type { FrameInfo } from "../engine/results";
import type { LandmarkFilter } from "./LandmarkFilter";

export interface OneEuroFilterOptions {
  /**
   * Cutoff frequency in Hz while a landmark is still. Lower = less jitter at rest, but more lag
   * when it starts moving. Must be positive. Default: {@link OneEuroFilterDefaults.minCutoff}
   */
  minCutoff?: number;
  /**
   * How much the cutoff rises with speed, in Hz for each subject size per second of speed.
   * Higher = less lag when moving, but more jitter. `0` gives a plain low-pass filter. Default:
   * {@link OneEuroFilterDefaults.beta}
   */
  beta?: number;
  /**
   * Cutoff frequency in Hz for the speed estimate. Rarely needs changing. Must be positive.
   * Default: {@link OneEuroFilterDefaults.dCutoff}
   */
  dCutoff?: number;
  /**
   * What the coordinates are:
   * - `"normalized"`: `landmarks`, as fractions of the frame's width and height. Uses the frame
   *   size.
   * - `"world"`: `worldLandmarks`, in metres. Ignores the frame size. Usually needs its own tuning.
   *
   * Default: {@link OneEuroFilterDefaults.coordinates}
   */
  coordinates?: "normalized" | "world";
}

/** Default values for {@link OneEuroFilterOptions}. Also the engine's hand defaults. */
export const OneEuroFilterDefaults = {
  minCutoff: 1,
  beta: 10,
  dCutoff: 1,
  coordinates: "normalized",
} as const satisfies Required<OneEuroFilterOptions>;

/**
 * Visibility is a confidence, not a position, so it gets a fixed cutoff. 2.5 Hz is a time constant
 * of about 64 ms, or two frames at 30 fps.
 */
const VISIBILITY_CUTOFF_HZ = 2.5;

/**
 * 1€ (One Euro) filter for landmarks: a low-pass filter whose cutoff rises with speed, so it
 * smooths heavily at rest and lightly during fast movement.
 *
 * Unlike the original, which filters each axis separately, each landmark's x and y speed together
 * set one cutoff for x, y and z. Speed is measured in subject sizes per second (the size of the
 * landmarks' bounding box), so smoothing is the same near and far from the camera.
 *
 * Tuning: set `beta` to `0` and lower `minCutoff` until jitter at rest is acceptable, then raise
 * `beta` until fast movements don't lag.
 */
export class OneEuroFilter implements LandmarkFilter {
  private readonly _minCutoff: number;
  private readonly _beta: number;
  private readonly _dCutoff: number;
  private readonly _normalized: boolean;
  private _previous: NormalizedLandmark[] | null = null;
  /** Filtered x and y velocity per landmark, in subject sizes per second. */
  private _velocityX = new Float64Array(0);
  private _velocityY = new Float64Array(0);
  private _lastTimeMs = 0;

  /** @throws RangeError If an option is out of range. */
  constructor(options: OneEuroFilterOptions = {}) {
    const D = OneEuroFilterDefaults;
    this._minCutoff = options.minCutoff ?? D.minCutoff;
    this._beta = options.beta ?? D.beta;
    this._dCutoff = options.dCutoff ?? D.dCutoff;
    const coordinates = options.coordinates ?? D.coordinates;

    // Negated range checks, so NaN is rejected too.
    if (!(this._minCutoff > 0 && this._minCutoff < Infinity)) {
      throw new RangeError(
        `OneEuroFilter minCutoff must be positive and finite. Received: ${this._minCutoff}`,
      );
    }
    if (!(this._beta >= 0 && this._beta < Infinity)) {
      throw new RangeError(
        `OneEuroFilter beta must be finite and 0 or more. Received: ${this._beta}`,
      );
    }
    if (!(this._dCutoff > 0 && this._dCutoff < Infinity)) {
      throw new RangeError(
        `OneEuroFilter dCutoff must be positive and finite. Received: ${this._dCutoff}`,
      );
    }
    if (coordinates !== "normalized" && coordinates !== "world") {
      throw new RangeError(
        `OneEuroFilter coordinates must be "normalized" or "world". Received: ${coordinates}`,
      );
    }
    this._normalized = coordinates === "normalized";
  }

  filter(raw: NormalizedLandmark[], frame: FrameInfo): NormalizedLandmark[] {
    const previous = this._previous;
    if (previous === null || previous.length !== raw.length) {
      // First frame, or the landmark count changed: seed with raw values.
      this._previous = raw.map((l) => ({ ...l }));
      this._velocityX = new Float64Array(raw.length);
      this._velocityY = new Float64Array(raw.length);
      this._lastTimeMs = frame.startTimeMs;
      return this._previous;
    }

    const dt = (frame.startTimeMs - this._lastTimeMs) / 1000;
    if (!(dt > 0)) {
      return previous;
    }
    this._lastTimeMs = frame.startTimeMs;

    // Normalized x is a fraction of the width and y of the height: scale x to height units.
    const { imageWidth, imageHeight } = frame;
    const xScale =
      this._normalized && imageWidth > 0 && imageHeight > 0 ? imageWidth / imageHeight : 1;
    const size = subjectSize(raw, xScale);
    const speedScale = size > 0 ? 1 / (size * dt) : 1 / dt;

    const aSpeed = smoothingFactor(this._dCutoff, dt);
    const aVisibility = smoothingFactor(VISIBILITY_CUTOFF_HZ, dt);
    const velocityX = this._velocityX;
    const velocityY = this._velocityY;

    this._previous = raw.map((r, i) => {
      const p = previous[i];
      velocityX[i] += aSpeed * ((r.x - p.x) * xScale * speedScale - velocityX[i]);
      velocityY[i] += aSpeed * ((r.y - p.y) * speedScale - velocityY[i]);
      const speed = Math.sqrt(velocityX[i] ** 2 + velocityY[i] ** 2);
      const a = smoothingFactor(this._minCutoff + this._beta * speed, dt);
      return {
        x: p.x + a * (r.x - p.x),
        y: p.y + a * (r.y - p.y),
        z: p.z + a * (r.z - p.z),
        visibility: p.visibility + aVisibility * (r.visibility - p.visibility),
      };
    });
    return this._previous;
  }

  reset(): void {
    this._previous = null;
  }
}

/** Weight of the new value in a low-pass filter with this cutoff, for a step of `dt` seconds. */
function smoothingFactor(cutoffHz: number, dt: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / dt);
}

/** Mean of the landmarks' bounding box width and height, with x scaled by `xScale`. */
function subjectSize(landmarks: NormalizedLandmark[], xScale: number): number {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const { x, y } of landmarks) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return ((maxX - minX) * xScale + (maxY - minY)) / 2;
}
