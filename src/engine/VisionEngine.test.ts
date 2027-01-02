import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { describe, expect, it } from "vitest";
import type { LandmarkFilter } from "../filters/LandmarkFilter";
import { OneEuroFilter, type OneEuroFilterOptions } from "../filters/OneEuroFilter";
import {
  VisionEngine,
  VisionEngineDefaults,
  filterFactory,
  type VisionEngineOptions,
} from "./VisionEngine";

function create(smoothing: VisionEngineOptions["smoothing"]) {
  return VisionEngine.create({ handLandmarkerEnabled: true, smoothing });
}

describe("VisionEngine.create", () => {
  it.each([
    ["minCutoff 0", { minCutoff: 0 }],
    ["beta -1", { beta: -1 }],
    ["dCutoff NaN", { dCutoff: NaN }],
    ["per-task hand", { hand: { minCutoff: -1 } }],
    ["per-task pose", { pose: { beta: NaN } }],
    ["a factory", () => new OneEuroFilter({ minCutoff: 0 })],
  ] as const)("rejects invalid smoothing: %s", async (_, smoothing) => {
    await expect(create(smoothing)).rejects.toThrow(RangeError);
  });

  it("rejects smoothing that mixes per-task config with filter options", async () => {
    // @ts-expect-error The types reject it too.
    await expect(create({ hand: false, beta: 5 })).rejects.toThrow(TypeError);
  });

  it.each([
    ["null", null],
    ["{ hand: null }", { hand: null }],
    ["a number", 0.35],
    ["true", true],
  ])("rejects malformed smoothing: %s", async (_, smoothing) => {
    await expect(create(smoothing as never)).rejects.toThrow(TypeError);
  });
});

/** The last output of a filter after a fixed, wiggly movement, to compare filter settings. */
function run(filter: LandmarkFilter): NormalizedLandmark[] {
  let out: NormalizedLandmark[] = [];
  for (let i = 0; i < 60; i++) {
    const x = 0.5 + 0.2 * Math.sin(i / 5) + 0.01 * Math.sin(i * 7);
    const subject = [0, 0.1, 0.2].map((d) => ({ x: x + d, y: 0.5 + d, z: 0, visibility: 1 }));
    out = filter.filter(subject, { startTimeMs: i * 33, imageWidth: 640, imageHeight: 480 });
  }
  return out;
}

/** Whether the factory's filters behave like a OneEuroFilter with `options`. */
function expectFilter(factory: (() => LandmarkFilter) | null, options: OneEuroFilterOptions) {
  expect(factory).not.toBeNull();
  expect(run(factory!())).toEqual(run(new OneEuroFilter(options)));
}

describe("filterFactory", () => {
  const { hand, pose } = VisionEngineDefaults.smoothing;

  // Otherwise the tests below couldn't tell them apart.
  it("has hand and pose defaults that filter differently", () => {
    expect(run(new OneEuroFilter(hand))).not.toEqual(run(new OneEuroFilter(pose)));
  });

  it.each([
    ["undefined", undefined],
    ["{}", {}],
    ["{ hand: undefined }", { hand: undefined }],
  ])("uses each task's defaults for %s", (_, smoothing) => {
    expectFilter(filterFactory(smoothing, "hand"), hand);
    expectFilter(filterFactory(smoothing, "pose"), pose);
  });

  it("fills options left out with each task's own defaults", () => {
    const smoothing = { beta: 5 };

    expectFilter(filterFactory(smoothing, "hand"), { ...hand, beta: 5 });
    expectFilter(filterFactory(smoothing, "pose"), { ...pose, beta: 5 });
  });

  it("applies a per-task config to its task only", () => {
    const smoothing = { pose: { beta: 5 } };

    expectFilter(filterFactory(smoothing, "hand"), hand);
    expectFilter(filterFactory(smoothing, "pose"), { ...pose, beta: 5 });
  });

  it("turns smoothing off with false, for both tasks or one", () => {
    expect(filterFactory(false, "hand")).toBeNull();
    expect(filterFactory(false, "pose")).toBeNull();

    expect(filterFactory({ hand: false }, "hand")).toBeNull();
    expectFilter(filterFactory({ hand: false }, "pose"), pose);
  });

  it("uses a factory as is", () => {
    const factory = () => new OneEuroFilter();

    expect(filterFactory(factory, "hand")).toBe(factory);
    expect(filterFactory({ pose: factory }, "pose")).toBe(factory);
  });
});
