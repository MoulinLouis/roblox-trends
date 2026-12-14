import { describe, expect, it } from "vitest";
import { staleClassificationHours } from "./classification-health";

const config = { classificationStaleHours: 6 };
const now = new Date("2026-12-14T12:00:00Z");

describe("staleClassificationHours", () => {
  it("is null while the last success is less than the threshold old", () => {
    expect(staleClassificationHours(now, new Date("2026-12-14T06:00:01Z"), config)).toBeNull();
  });

  it("counts the whole hours once the last success is as old as the threshold", () => {
    expect(staleClassificationHours(now, new Date("2026-12-14T06:00:00Z"), config)).toBe(6);
    // The outage of 2026-11-27: 16 days and 14 hours before this noon.
    expect(staleClassificationHours(now, new Date("2026-11-27T21:46:32Z"), config)).toBe(398);
  });

  it("is null when the job never succeeded: a radar that never classified has nothing to warn about", () => {
    expect(staleClassificationHours(now, null, config)).toBeNull();
  });
});
