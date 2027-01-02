import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { describe, expect, it } from "vitest";
import type { FrameInfo } from "../engine/results";
import type { LandmarkFilter } from "./LandmarkFilter";
import { LandmarkSmoother } from "./LandmarkSmoother";
import { OneEuroFilter } from "./OneEuroFilter";

const frame: FrameInfo = { startTimeMs: 0, imageWidth: 640, imageHeight: 480 };

function subject(x: number): NormalizedLandmark[] {
  return [{ x, y: x, z: x, visibility: 1 }];
}

/** Moves halfway from its previous output to each new frame, so its state is easy to see. */
class HalfwayFilter implements LandmarkFilter {
  private _previous: NormalizedLandmark[] | null = null;

  filter(raw: NormalizedLandmark[]): NormalizedLandmark[] {
    const previous = this._previous ?? raw;
    this._previous = raw.map((l, i) => ({ ...l, x: (l.x + previous[i].x) / 2 }));
    return this._previous;
  }

  reset(): void {
    this._previous = null;
  }
}

const halfway = () => new HalfwayFilter();

describe("LandmarkSmoother", () => {
  it("creates a filter on construction, so an invalid config throws there", () => {
    expect(() => new LandmarkSmoother(() => new OneEuroFilter({ minCutoff: 0 }))).toThrow(
      RangeError,
    );
  });

  it("returns the input unchanged without a filter factory", () => {
    const smoother = new LandmarkSmoother(null);
    const raw = [subject(0.5)];

    expect(smoother.apply(raw, frame)).toBe(raw);
  });

  it("returns an empty list when there are no subjects", () => {
    expect(new LandmarkSmoother(halfway).apply([], frame)).toEqual([]);
  });

  it("passes the frame to each filter", () => {
    const frames: FrameInfo[] = [];
    const smoother = new LandmarkSmoother(() => ({
      filter: (raw, f) => (frames.push(f), raw),
      reset: () => {},
    }));

    smoother.apply([subject(0), subject(1)], frame);

    expect(frames).toEqual([frame, frame]);
  });

  it("smooths each subject with its own filter", () => {
    const smoother = new LandmarkSmoother(halfway);
    smoother.apply([subject(0), subject(1)], frame);

    const [a, b] = smoother.apply([subject(1), subject(1)], frame);

    expect(a[0].x).toBeCloseTo(0.5);
    expect(b[0].x).toBeCloseTo(1);
  });

  it("resets the filter of a subject that disappears", () => {
    const smoother = new LandmarkSmoother(halfway);
    smoother.apply([subject(0), subject(0)], frame);
    smoother.apply([subject(0)], frame);

    const [, second] = smoother.apply([subject(1), subject(1)], frame);

    expect(second[0].x).toBe(1);
  });

  it("keeps the filter of a subject that stays", () => {
    const smoother = new LandmarkSmoother(halfway);
    smoother.apply([subject(0), subject(0)], frame);
    smoother.apply([subject(0)], frame);

    const [first] = smoother.apply([subject(1), subject(1)], frame);

    expect(first[0].x).toBeCloseTo(0.5);
  });
});
