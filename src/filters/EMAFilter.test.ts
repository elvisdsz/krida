import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { describe, expect, it } from "vitest";
import { EMAFilter } from "./EMAFilter";

function lm(x: number, y: number, z: number, visibility = 1): NormalizedLandmark {
  return { x, y, z, visibility };
}

describe("EMAFilter", () => {
  describe("constructor", () => {
    it.each([0, -0.5, 1.01, 2, NaN, Infinity, -Infinity])("rejects alpha %s", (alpha) => {
      expect(() => new EMAFilter(alpha)).toThrow(RangeError);
    });

    it("rejects a missing alpha", () => {
      expect(() => new EMAFilter(undefined as unknown as number)).toThrow(RangeError);
    });

    it.each([0.01, 0.35, 1])("accepts alpha %s", (alpha) => {
      expect(() => new EMAFilter(alpha)).not.toThrow();
    });
  });

  it("returns a copy of the first frame", () => {
    const filter = new EMAFilter(0.5);
    const raw = [lm(0.1, 0.2, 0.3), lm(0.4, 0.5, 0.6)];

    const out = filter.filter(raw);

    expect(out).toEqual(raw);
    expect(out).not.toBe(raw);
    expect(out[0]).not.toBe(raw[0]);
  });

  it("blends each component as alpha * raw + (1 - alpha) * previous", () => {
    const filter = new EMAFilter(0.25);
    filter.filter([lm(0, 0, 0, 0)]);

    const [out] = filter.filter([lm(1, 2, -4, 1)]);

    expect(out.x).toBeCloseTo(0.25);
    expect(out.y).toBeCloseTo(0.5);
    expect(out.z).toBeCloseTo(-1);
    expect(out.visibility).toBeCloseTo(0.25);
  });

  it("filters each landmark independently", () => {
    const filter = new EMAFilter(0.5);
    filter.filter([lm(0, 0, 0), lm(1, 1, 1)]);

    const out = filter.filter([lm(1, 1, 1), lm(1, 1, 1)]);

    expect(out[0].x).toBeCloseTo(0.5);
    expect(out[1].x).toBeCloseTo(1);
  });

  it("passes frames through unchanged when alpha is 1", () => {
    const filter = new EMAFilter(1);
    filter.filter([lm(0, 0, 0)]);

    const raw = [lm(0.7, 0.8, 0.9)];
    expect(filter.filter(raw)).toEqual(raw);
  });

  it("converges to a constant input", () => {
    const filter = new EMAFilter(0.35);
    filter.filter([lm(0, 0, 0)]);

    let out: NormalizedLandmark[] = [];
    for (let i = 0; i < 100; i++) {
      out = filter.filter([lm(0.6, 0.4, -0.2)]);
    }

    expect(out[0].x).toBeCloseTo(0.6, 6);
    expect(out[0].y).toBeCloseTo(0.4, 6);
    expect(out[0].z).toBeCloseTo(-0.2, 6);
  });

  it("does not modify the input", () => {
    const filter = new EMAFilter(0.5);
    filter.filter([lm(0, 0, 0)]);

    const raw = [lm(1, 1, 1)];
    filter.filter(raw);

    expect(raw).toEqual([lm(1, 1, 1)]);
  });

  it("reseeds when the landmark count changes", () => {
    const filter = new EMAFilter(0.5);
    filter.filter([lm(0, 0, 0)]);

    const raw = [lm(1, 1, 1), lm(2, 2, 2)];
    expect(filter.filter(raw)).toEqual(raw);
  });

  it("reseeds after reset()", () => {
    const filter = new EMAFilter(0.5);
    filter.filter([lm(0, 0, 0)]);
    filter.reset();

    const raw = [lm(1, 1, 1)];
    expect(filter.filter(raw)).toEqual(raw);
  });
});
