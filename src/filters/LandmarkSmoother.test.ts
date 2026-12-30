import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { describe, expect, it } from "vitest";
import { LandmarkSmoother } from "./LandmarkSmoother";

function subject(x: number): NormalizedLandmark[] {
  return [{ x, y: x, z: x, visibility: 1 }];
}

describe("LandmarkSmoother", () => {
  it.each([0, -1, 1.5, NaN])("rejects alpha %s on construction", (alpha) => {
    expect(() => new LandmarkSmoother(alpha)).toThrow(RangeError);
  });

  it.each([0.5, 1])("accepts alpha %s on construction", (alpha) => {
    expect(() => new LandmarkSmoother(alpha)).not.toThrow();
  });

  it("returns the input unchanged when alpha is 1", () => {
    const smoother = new LandmarkSmoother(1);
    const raw = [subject(0.5)];

    expect(smoother.apply(raw)).toBe(raw);
  });

  it("returns an empty list when there are no subjects", () => {
    expect(new LandmarkSmoother(0.5).apply([])).toEqual([]);
  });

  it("smooths each subject with its own filter", () => {
    const smoother = new LandmarkSmoother(0.5);
    smoother.apply([subject(0), subject(1)]);

    const [a, b] = smoother.apply([subject(1), subject(1)]);

    expect(a[0].x).toBeCloseTo(0.5);
    expect(b[0].x).toBeCloseTo(1);
  });

  it("resets the filter of a subject that disappears", () => {
    const smoother = new LandmarkSmoother(0.5);
    smoother.apply([subject(0), subject(0)]);
    smoother.apply([subject(0)]);

    const [, second] = smoother.apply([subject(1), subject(1)]);

    expect(second[0].x).toBe(1);
  });

  it("keeps the filter of a subject that stays", () => {
    const smoother = new LandmarkSmoother(0.5);
    smoother.apply([subject(0), subject(0)]);
    smoother.apply([subject(0)]);

    const [first] = smoother.apply([subject(1), subject(1)]);

    expect(first[0].x).toBeCloseTo(0.5);
  });
});
