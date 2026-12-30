import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import type { LandmarkFilter } from "./LandmarkFilter";
import { EMAFilter } from "./EMAFilter";

/**
 * Smoothing for one task, with one {@link EMAFilter} per subject index. Filters for indices no
 * longer present are reset.
 */
export class LandmarkSmoother {
  private readonly _alpha: number;
  private readonly _filters: LandmarkFilter[] = [];

  /**
   * @param alpha EMA smoothing factor in (0, 1]. `1` disables smoothing.
   * @throws RangeError If `alpha` is invalid. See {@link EMAFilter}.
   */
  constructor(alpha: number) {
    this._alpha = alpha;
    // Fail fast on an invalid alpha.
    this._filters.push(new EMAFilter(alpha));
  }

  apply(rawLandmarks: NormalizedLandmark[][]): NormalizedLandmark[][] {
    if (this._alpha === 1) {
      return rawLandmarks;
    }

    const count = rawLandmarks.length;
    while (this._filters.length < count) {
      this._filters.push(new EMAFilter(this._alpha));
    }
    for (let i = count; i < this._filters.length; i++) {
      this._filters[i].reset();
    }

    return rawLandmarks.map((landmarks, i) => this._filters[i].filter(landmarks));
  }
}
