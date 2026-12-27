import { describe, it, expect } from "vitest";
import {
  isWithinNewBadgeWindow,
  resolveStudyBadge,
  STUDY_CONFIGS,
} from "./study-configs";

describe("new study badge resolution", () => {
  describe("isWithinNewBadgeWindow", () => {
    it("returns true on the exact day a study is added", () => {
      const now = new Date("2026-12-26T16:00:00Z");
      expect(isWithinNewBadgeWindow("2026-12-26", now)).toBe(true);
    });

    it("returns true just before 30 days have elapsed", () => {
      const now = new Date("2027-01-24T23:59:59Z");
      expect(isWithinNewBadgeWindow("2026-12-26", now)).toBe(true);
    });

    it("returns false once 30 days have elapsed", () => {
      const now = new Date("2027-01-25T00:00:00Z");
      expect(isWithinNewBadgeWindow("2026-12-26", now)).toBe(false);
    });

    it("returns false for future dates", () => {
      const now = new Date("2026-12-25T23:59:59Z");
      expect(isWithinNewBadgeWindow("2026-12-26", now)).toBe(false);
    });

    it("returns false when addedAt is missing or invalid", () => {
      const now = new Date("2026-12-26T16:00:00Z");
      expect(isWithinNewBadgeWindow(undefined, now)).toBe(false);
      expect(isWithinNewBadgeWindow("not-a-date", now)).toBe(false);
    });
  });

  describe("resolveStudyBadge", () => {
    it("returns explicit badge when configured", () => {
      const now = new Date("2026-12-26T16:00:00Z");
      expect(
        resolveStudyBadge({ badge: "preview", addedAt: "2026-12-26" }, now),
      ).toBe("preview");
    });

    it("returns 'new' for studies added within the last 30 days", () => {
      const now = new Date("2026-12-26T16:00:00Z");
      expect(resolveStudyBadge({ addedAt: "2026-12-26" }, now)).toBe("new");
    });

    it("returns undefined for studies older than 30 days", () => {
      const now = new Date("2026-12-26T16:00:00Z");
      expect(resolveStudyBadge({ addedAt: "2026-04-30" }, now)).toBeUndefined();
    });

    it("only badges inquiry as 'new' on 2026-12-26", () => {
      const now = new Date("2026-12-26T16:00:00Z");
      const badgedKeys = STUDY_CONFIGS.filter(
        (config) => resolveStudyBadge(config, now) !== undefined,
      ).map((config) => ({
        key: config.key,
        badge: resolveStudyBadge(config, now),
      }));

      expect(badgedKeys).toEqual([{ key: "inquiry", badge: "new" }]);
    });

    it("removes the 'new' badge from inquiry after 30 days", () => {
      const now = new Date("2027-01-25T00:00:00Z");
      const inquiry = STUDY_CONFIGS.find((c) => c.key === "inquiry")!;
      expect(resolveStudyBadge(inquiry, now)).toBeUndefined();
    });
  });
});
