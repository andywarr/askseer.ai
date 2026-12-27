import { describe, it, expect, vi } from "vitest";

vi.mock("@/apps/shared/logger.ts", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("./s3Client.ts", () => ({
  uploadBufferToS3: vi.fn().mockResolvedValue("studies/t1/s1/ci-frames/f1.jpg"),
}));

import {
  formatFrameTimestamp,
  parseTimestampToSeconds,
  computePeriodicInterval,
  parseDurationFromFfmpegStderr,
  buildKeyframeFilter,
  buildFfmpegKeyframeArgs,
  parseShowinfoTimestamps,
  selectEvenlyCappedFrames,
  findClosestKeyframe,
  type ExtractedKeyframe,
} from "./videoFrames.ts";

describe("videoFrames helpers", () => {
  it("formats seconds into HH:MM:SS timestamps", () => {
    expect(formatFrameTimestamp(0)).toBe("00:00:00");
    expect(formatFrameTimestamp(65)).toBe("00:01:05");
    expect(formatFrameTimestamp(3661)).toBe("01:01:01");
    expect(formatFrameTimestamp(-5)).toBe("00:00:00");
  });

  it("parses HH:MM:SS, MM:SS, bracketed, and numeric timestamps", () => {
    expect(parseTimestampToSeconds("00:02:15")).toBe(135);
    expect(parseTimestampToSeconds("[04:12]")).toBe(252);
    expect(parseTimestampToSeconds("125")).toBe(125);
    expect(parseTimestampToSeconds(null)).toBeNull();
    expect(parseTimestampToSeconds("not-a-time")).toBeNull();
  });

  it("computes adaptive periodic fallback intervals within [15, 60] seconds", () => {
    expect(computePeriodicInterval(null)).toBe(30);
    expect(computePeriodicInterval(120, 16)).toBe(15); // clamped at min 15
    expect(computePeriodicInterval(640, 16)).toBe(40);
    expect(computePeriodicInterval(3600, 16)).toBe(60); // clamped at max 60
  });

  it("parses ffmpeg Duration line from stderr", () => {
    const stderr =
      "Input #0, mov,mp4,m4a: \n  Duration: 00:12:34.50, start: 0.000000, bitrate: 1200 kb/s";
    expect(parseDurationFromFfmpegStderr(stderr)).toBeCloseTo(754.5, 1);
    expect(parseDurationFromFfmpegStderr("no duration here")).toBeNull();
  });

  it("builds scene-change + periodic fallback ffmpeg filter and CLI args", () => {
    const filter = buildKeyframeFilter({
      sceneThreshold: 0.25,
      periodicIntervalSec: 30,
      maxWidth: 1024,
    });
    expect(filter).toContain("gt(scene,0.25)");
    expect(filter).toContain("gte(t-prev_selected_t,30)");
    expect(filter).toContain("scale='min(1024,iw)':-2");
    expect(filter).toContain("showinfo");

    const args = buildFfmpegKeyframeArgs({
      inputPath: "/tmp/in.mp4",
      outputPattern: "/tmp/frame_%04d.jpg",
    });
    expect(args).toContain("-i");
    expect(args).toContain("/tmp/in.mp4");
    expect(args).toContain("-vsync");
    expect(args).toContain("vfr");
    expect(args[args.length - 1]).toBe("/tmp/frame_%04d.jpg");
  });

  it("parses pts_time values from ffmpeg showinfo logs", () => {
    const stderr = [
      "[Parsed_showinfo_2 @ 0x1] n:   0 pts:  12000 pts_time:0.500",
      "[Parsed_showinfo_2 @ 0x1] n:   1 pts: 450000 pts_time:31.25",
      "[Parsed_showinfo_2 @ 0x1] n:   2 pts: 900000 pts_time:62.80",
    ].join("\n");
    expect(parseShowinfoTimestamps(stderr)).toEqual([1, 31, 63]);
  });

  it("evenly downsamples frames while preserving first and last", () => {
    const items = Array.from({ length: 50 }, (_, i) => i);
    const selected = selectEvenlyCappedFrames(items, 10);
    expect(selected).toHaveLength(10);
    expect(selected[0]).toBe(0);
    expect(selected[selected.length - 1]).toBe(49);

    expect(selectEvenlyCappedFrames([1, 2, 3], 10)).toEqual([1, 2, 3]);
    expect(selectEvenlyCappedFrames([], 10)).toEqual([]);
  });

  it("finds closest keyframe within tolerance window", () => {
    const frames: ExtractedKeyframe[] = [
      { timestampSeconds: 10, timestampLabel: "00:00:10", buffer: Buffer.from("a") },
      { timestampSeconds: 45, timestampLabel: "00:00:45", buffer: Buffer.from("b") },
      { timestampSeconds: 120, timestampLabel: "00:02:00", buffer: Buffer.from("c") },
    ];
    expect(findClosestKeyframe(frames, 42, 10)?.timestampLabel).toBe("00:00:45");
    expect(findClosestKeyframe(frames, 200, 30)).toBeNull();
  });
});
