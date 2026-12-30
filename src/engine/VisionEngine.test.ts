import { describe, expect, it } from "vitest";
import { VisionEngine } from "./VisionEngine";

describe("VisionEngine.create", () => {
  it.each([0, 1.5, NaN])("rejects smoothingAlpha %s", async (smoothingAlpha) => {
    await expect(
      VisionEngine.create({ handLandmarkerEnabled: true, smoothingAlpha }),
    ).rejects.toThrow(RangeError);
  });
});
