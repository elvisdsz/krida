import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { describe, expect, it } from "vitest";
import { VisionEngineDefaults } from "../engine/VisionEngine";
import type { FrameInfo } from "../engine/results";
import { OneEuroFilter, OneEuroFilterDefaults, type OneEuroFilterOptions } from "./OneEuroFilter";

function frame(startTimeMs: number, imageWidth = 480, imageHeight = 480): FrameInfo {
  return { startTimeMs, imageWidth, imageHeight };
}

/** A square subject: its centre (landmark 0) and four corners. */
function subject(cx: number, cy: number, size = 0.2, visibility = 1): NormalizedLandmark[] {
  const h = size / 2;
  return [
    [cx, cy],
    [cx - h, cy - h],
    [cx + h, cy - h],
    [cx - h, cy + h],
    [cx + h, cy + h],
  ].map(([x, y]) => ({ x, y, z: 0, visibility }));
}

/** Deterministic pseudo-random numbers in [-1, 1). */
function noise(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 31 - 1;
  };
}

function std(values: number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length);
}

/** Moves the subject right at `speed` per second for `seconds`, and returns the centre's lag. */
function lagAfterMove(
  options: OneEuroFilterOptions,
  { speed = 0.4, size = 0.2, fps = 30, seconds = 1, scale = 1 } = {},
): number {
  const filter = new OneEuroFilter(options);
  let out: NormalizedLandmark[] = [];
  let x = 0;
  for (let i = 0; i <= fps * seconds; i++) {
    x = (0.1 + (speed * i) / fps) * scale;
    out = filter.filter(subject(x, 0.5 * scale, size * scale), frame((i * 1000) / fps));
  }
  return x - out[0].x;
}

describe("OneEuroFilter", () => {
  describe("constructor", () => {
    it("works without options", () => {
      expect(() => new OneEuroFilter()).not.toThrow();
    });

    it.each([
      { minCutoff: 0 },
      { minCutoff: -1 },
      { minCutoff: NaN },
      { minCutoff: Infinity },
      { beta: -0.1 },
      { beta: NaN },
      { beta: Infinity },
      { dCutoff: 0 },
      { dCutoff: NaN },
      { coordinates: "pixels" as never },
    ])("rejects %o", (options) => {
      expect(() => new OneEuroFilter(options)).toThrow(RangeError);
    });

    it("accepts beta 0", () => {
      expect(() => new OneEuroFilter({ beta: 0 })).not.toThrow();
    });
  });

  it("has the same defaults as the engine's hand smoothing", () => {
    const { coordinates, ...filter } = OneEuroFilterDefaults;

    expect(filter).toEqual(VisionEngineDefaults.smoothing.hand);
  });

  it("returns a copy of the first frame", () => {
    const raw = subject(0.5, 0.5);
    const out = new OneEuroFilter().filter(raw, frame(0));

    expect(out).toEqual(raw);
    expect(out).not.toBe(raw);
  });

  it("does not modify the input", () => {
    const filter = new OneEuroFilter();
    filter.filter(subject(0.2, 0.2), frame(0));

    const raw = subject(0.6, 0.6);
    filter.filter(raw, frame(33));

    expect(raw).toEqual(subject(0.6, 0.6));
  });

  it("keeps a still subject still", () => {
    const filter = new OneEuroFilter();
    let out: NormalizedLandmark[] = [];
    for (let i = 0; i < 30; i++) out = filter.filter(subject(0.5, 0.5), frame(i * 33));

    expect(out).toEqual(subject(0.5, 0.5));
  });

  it.each([
    ["the same time", 100],
    ["an earlier time", 50],
  ])("returns the previous output for %s", (_, time) => {
    const filter = new OneEuroFilter();
    filter.filter(subject(0.2, 0.2), frame(0));
    const previous = filter.filter(subject(0.4, 0.4), frame(100));

    expect(filter.filter(subject(0.9, 0.9), frame(time))).toBe(previous);
  });

  it("cuts jitter at rest", () => {
    const random = noise(1);
    const filter = new OneEuroFilter();
    const raw: number[] = [];
    const out: number[] = [];
    for (let i = 0; i < 300; i++) {
      const x = 0.5 + 0.003 * random();
      raw.push(x);
      out.push(filter.filter(subject(x, 0.5), frame(i * 33))[0].x);
    }

    // A 1 Hz low-pass filter at 30 fps leaves about 31% of white noise; speed adds a little.
    expect(std(out.slice(30))).toBeLessThan(std(raw.slice(30)) * 0.5);
  });

  it("lags much less than a plain low-pass filter when moving fast", () => {
    const adaptive = lagAfterMove({});
    const plain = lagAfterMove({ beta: 0 });

    expect(adaptive).toBeGreaterThan(0);
    expect(adaptive).toBeLessThan(plain * 0.2);
  });

  it("behaves about the same at 30 and 60 fps", () => {
    const at30 = lagAfterMove({}, { fps: 30 });
    const at60 = lagAfterMove({}, { fps: 60 });

    expect(Math.abs(at60 - at30)).toBeLessThan(at30 * 0.15);
  });

  it("smooths a subject the same at any size (distance from the camera)", () => {
    const near = lagAfterMove({}, { scale: 2 });
    const far = lagAfterMove({}, { scale: 1 });

    expect(near).toBeCloseTo(far * 2, 10);
  });

  it("measures speed the same horizontally and vertically on a wide frame", () => {
    const [w, h] = [1280, 720];
    /** Lag in pixels after moving a subject, square in pixels, at 300 px/s along (dx, dy). */
    const lagPx = (dx: number, dy: number) => {
      const filter = new OneEuroFilter();
      let raw: NormalizedLandmark[] = [];
      let out: NormalizedLandmark[] = [];
      for (let i = 0; i <= 30; i++) {
        raw = subject(640 + dx * 10 * i, 360 + dy * 10 * i, 144).map((l) => ({
          ...l,
          x: l.x / w,
          y: l.y / h,
        }));
        out = filter.filter(raw, frame(i * 33, w, h));
      }
      return Math.hypot((raw[0].x - out[0].x) * w, (raw[0].y - out[0].y) * h);
    };

    expect(lagPx(1, 0)).toBeGreaterThan(0);
    expect(lagPx(1, 0)).toBeCloseTo(lagPx(0, 1), 6);
  });

  it("ignores the frame size for world coordinates", () => {
    const run = (imageWidth: number, imageHeight: number) => {
      const filter = new OneEuroFilter({ coordinates: "world" });
      let out: NormalizedLandmark[] = [];
      for (let i = 0; i <= 30; i++) {
        out = filter.filter(subject(0.01 * i, 0, 0.1), frame(i * 33, imageWidth, imageHeight));
      }
      return out;
    };

    expect(run(1280, 720)).toEqual(run(480, 480));
  });

  it("handles a frame size of 0 (before the first result)", () => {
    const filter = new OneEuroFilter();
    filter.filter(subject(0.2, 0.2), frame(0, 0, 0));
    const [out] = filter.filter(subject(0.4, 0.4), frame(33, 0, 0));

    expect(Number.isFinite(out.x)).toBe(true);
  });

  it("jumps to the new position after a long gap", () => {
    const filter = new OneEuroFilter();
    filter.filter(subject(0.2, 0.5), frame(0));
    const [out] = filter.filter(subject(0.8, 0.5), frame(10_000));

    expect(out.x).toBeGreaterThan(0.79);
  });

  it("smooths visibility", () => {
    const filter = new OneEuroFilter();
    filter.filter(subject(0.5, 0.5, 0.2, 0), frame(0));
    const [out] = filter.filter(subject(0.5, 0.5, 0.2, 1), frame(33));

    expect(out.visibility).toBeGreaterThan(0);
    expect(out.visibility).toBeLessThan(1);
  });

  it.each([
    ["after reset()", (f: OneEuroFilter) => f.reset(), subject(0.8, 0.8)],
    ["when the landmark count changes", () => {}, subject(0.8, 0.8).slice(0, 3)],
  ])("reseeds %s", (_, act, raw) => {
    const filter = new OneEuroFilter();
    filter.filter(subject(0.2, 0.2), frame(0));
    act(filter);

    expect(filter.filter(raw, frame(33))).toEqual(raw);
  });
});
