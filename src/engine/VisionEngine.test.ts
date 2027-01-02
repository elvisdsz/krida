import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LandmarkFilter } from "../filters/LandmarkFilter";
import { OneEuroFilter, type OneEuroFilterOptions } from "../filters/OneEuroFilter";
import { PinchDetector } from "../gestures/PinchDetector";
import type { CoreResult } from "./InferenceCore";
import { MainThreadRunner } from "./MainThreadRunner";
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

describe("mirror", () => {
  const point = (x: number) => ({ x, y: 0.3, z: 0.1, visibility: 1 });
  const handedness = [[{ score: 1, index: 0, categoryName: "Left", displayName: "Left" }]];
  // All points coincide, apart from the ones the pinch position is the center of.
  const handLandmarks = Array.from({ length: 21 }, (_, i) =>
    point(i === 4 ? 0.1 : i === 8 ? 0.3 : 0.25),
  );
  const rawResult = (): CoreResult => ({
    startTimeMs: 1,
    imageWidth: 640,
    imageHeight: 480,
    hand: {
      landmarks: [handLandmarks],
      worldLandmarks: [[point(0.05), point(-0.02)]],
      handedness,
      handednesses: handedness,
    },
    pose: {
      landmarks: [[point(0.25)]],
      worldLandmarks: [[point(0.4)]],
      close() {},
    },
  });

  beforeEach(() => {
    vi.stubGlobal("document", { baseURI: "http://localhost/" });
    // Skip model loading and return a fixed inference result.
    vi.spyOn(MainThreadRunner, "create").mockImplementation(
      async (_options, _monitor, onSubmitResult) =>
        ({
          runner: {
            error: null,
            submit() {
              onSubmitResult(rawResult());
              return true;
            },
            destroy() {},
          },
          initMetrics: {},
        }) as never,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function process(options: VisionEngineOptions) {
    const engine = await VisionEngine.create({
      handLandmarkerEnabled: true,
      poseLandmarkerEnabled: true,
      smoothing: false,
      ...options,
    });
    const { hand, pose } = engine.getFrameResult({ currentTime: 1 } as HTMLVideoElement, 1);
    return { hand: hand!, pose: pose! };
  }

  it("leaves coordinates unchanged by default", async () => {
    const { hand, pose } = await process({});
    const raw = rawResult();

    expect(hand.landmarks).toEqual(raw.hand!.landmarks);
    expect(hand.worldLandmarks).toEqual(raw.hand!.worldLandmarks);
    expect(pose.landmarks).toEqual(raw.pose!.landmarks);
    expect(pose.worldLandmarks).toEqual(raw.pose!.worldLandmarks);
  });

  it("mirrors only x, in landmarks and world landmarks of both tasks", async () => {
    const { hand, pose } = await process({ mirror: true });

    expect(hand.landmarks).toEqual([handLandmarks.map((p) => ({ ...p, x: 1 - p.x }))]);
    expect(hand.worldLandmarks).toEqual([[point(-0.05), point(0.02)]]);
    expect(pose.landmarks).toEqual([[point(0.75)]]);
    expect(pose.worldLandmarks).toEqual([[point(-0.4)]]);
  });

  it("keeps handedness labels", async () => {
    const { hand } = await process({ mirror: true });

    expect(hand.handedness).toEqual(handedness);
  });

  it("gives smoothing filters mirrored landmarks", async () => {
    const filter = vi.fn((landmarks: NormalizedLandmark[]) => landmarks);
    await process({ mirror: true, smoothing: { pose: () => ({ filter, reset() {} }) } });

    expect(filter.mock.calls[0][0]).toEqual([point(0.75)]);
  });

  it("mirrors gesture positions", async () => {
    const position = async (mirror: boolean) => {
      const { hand } = await process({ mirror, handGestureDetectors: [new PinchDetector()] });
      return hand.gestures!.get("pinch")!.position!;
    };

    expect((await position(false)).x).toBeCloseTo(0.2);
    expect((await position(true)).x).toBeCloseTo(0.8);
  });
});
