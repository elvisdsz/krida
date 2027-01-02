import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import type { FrameInfo } from "../engine/results";
import type { LandmarkFilter } from "./LandmarkFilter";

/**
 * Smoothing for one task, with one {@link LandmarkFilter} per subject index. Filters for indices
 * no longer present are reset.
 */
export class LandmarkSmoother {
  private readonly _createFilter: (() => LandmarkFilter) | null;
  private readonly _filters: LandmarkFilter[] = [];

  /**
   * @param createFilter Creates the filter for one subject, or `null` for no smoothing.
   * @throws Whatever `createFilter` throws.
   */
  constructor(createFilter: (() => LandmarkFilter) | null) {
    this._createFilter = createFilter;
    if (createFilter) {
      // Fail fast on an invalid filter config.
      this._filters.push(createFilter());
    }
  }

  apply(rawLandmarks: NormalizedLandmark[][], frame: FrameInfo): NormalizedLandmark[][] {
    const createFilter = this._createFilter;
    if (createFilter === null) {
      return rawLandmarks;
    }

    const count = rawLandmarks.length;
    while (this._filters.length < count) {
      this._filters.push(createFilter());
    }
    for (let i = count; i < this._filters.length; i++) {
      this._filters[i].reset();
    }

    return rawLandmarks.map((landmarks, i) => this._filters[i].filter(landmarks, frame));
  }
}
