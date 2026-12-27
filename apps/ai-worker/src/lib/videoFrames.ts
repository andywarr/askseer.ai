/**
 * Video Keyframe Extraction Utility
 *
 * Uses ffmpeg-static to extract timestamped JPEG keyframes from uploaded
 * Contextual Inquiry session videos via scene-change detection combined with
 * a periodic fallback interval, capped to keep vision token usage predictable.
 */

import { randomUUID } from "crypto";
import { execFile } from "child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";
import ffmpegPathDefault from "ffmpeg-static";

import { logger } from "@/apps/shared/logger.ts";
import { uploadBufferToS3 } from "./s3Client.ts";

const execFileAsync = promisify(execFile);

let ffmpegPath: string | null = null;
try {
  ffmpegPath = (ffmpegPathDefault as unknown as string) || null;
} catch {
  ffmpegPath = null;
}

// ============================================================================
// Types
// ============================================================================

export interface ExtractedKeyframe {
  timestampSeconds: number;
  timestampLabel: string;
  buffer: Buffer;
}

export interface KeyframeExtractionOptions {
  /** Maximum number of keyframes to return per video (default: 24). */
  maxFrames?: number;
  /** Scene-change detection threshold between 0 and 1 (default: 0.25). */
  sceneThreshold?: number;
  /** Max output width in pixels (default: 1024). */
  maxWidth?: number;
  /** Optional known duration in seconds (if omitted, probed via ffmpeg). */
  durationSeconds?: number;
}

// ============================================================================
// Pure Helpers (exported for unit testing)
// ============================================================================

/**
 * Format seconds into HH:MM:SS timestamp label.
 */
export function formatFrameTimestamp(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * Parse a timestamp string like "00:04:12", "4:12", or "125" into seconds.
 */
export function parseTimestampToSeconds(
  timestamp: string | null | undefined,
): number | null {
  if (!timestamp) return null;
  const cleaned = timestamp.replace(/^\[|\]$/g, "").trim();
  if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    return Math.floor(Number(cleaned));
  }
  const parts = cleaned.split(":").map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n))) return null;
  if (parts.length === 3) {
    return Math.floor(parts[0] * 3600 + parts[1] * 60 + parts[2]);
  }
  if (parts.length === 2) {
    return Math.floor(parts[0] * 60 + parts[1]);
  }
  return null;
}

/**
 * Compute an adaptive periodic fallback interval (in seconds) based on video duration.
 * Scales smoothly with `targetFrames` so longer videos still capture ~30s resolution when
 * requesting 48 frames, while keeping short clips dense (min 10s) and very long videos bounded (max 60s).
 */
export function computePeriodicInterval(
  durationSeconds?: number | null,
  targetFrames = 16,
): number {
  if (!durationSeconds || durationSeconds <= 0) {
    return 30;
  }
  const ideal = Math.floor(durationSeconds / Math.max(4, targetFrames));
  const minInterval = targetFrames >= 32 ? 10 : 15;
  return Math.max(minInterval, Math.min(60, ideal));
}

/**
 * Parse video duration in seconds from ffmpeg stderr output ("Duration: HH:MM:SS.xx").
 */
export function parseDurationFromFfmpegStderr(stderr: string): number | null {
  const match = stderr.match(/Duration:\s*(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const fraction = match[4] ? Number(`0.${match[4]}`) : 0;
  return hours * 3600 + minutes * 60 + seconds + fraction;
}

/**
 * Build the ffmpeg `-vf` filter graph combining scene-change detection,
 * periodic fallback, bounded downscaling, and `showinfo` timestamp logging.
 */
export function buildKeyframeFilter(options: {
  sceneThreshold: number;
  periodicIntervalSec: number;
  maxWidth: number;
}): string {
  const { sceneThreshold, periodicIntervalSec, maxWidth } = options;
  return `select='isnan(prev_selected_t)+gt(scene,${sceneThreshold})+gte(t-prev_selected_t,${periodicIntervalSec})',scale='min(${maxWidth},iw)':-2,showinfo`;
}

/**
 * Build the full ffmpeg argument list for keyframe extraction.
 */
export function buildFfmpegKeyframeArgs(params: {
  inputPath: string;
  outputPattern: string;
  sceneThreshold?: number;
  periodicIntervalSec?: number;
  maxWidth?: number;
}): string[] {
  const {
    inputPath,
    outputPattern,
    sceneThreshold = 0.25,
    periodicIntervalSec = 30,
    maxWidth = 1024,
  } = params;

  const filter = buildKeyframeFilter({
    sceneThreshold,
    periodicIntervalSec,
    maxWidth,
  });

  return [
    "-hide_banner",
    "-i",
    inputPath,
    "-vf",
    filter,
    "-vsync",
    "vfr",
    "-q:v",
    "4",
    "-y",
    outputPattern,
  ];
}

/**
 * Parse `pts_time:<seconds>` timestamps emitted by ffmpeg's `showinfo` filter.
 */
export function parseShowinfoTimestamps(stderr: string): number[] {
  const timestamps: number[] = [];
  const regex = /pts_time:([0-9]+(?:\.[0-9]+)?)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(stderr)) !== null) {
    const val = Number(match[1]);
    if (!Number.isNaN(val)) {
      timestamps.push(Math.max(0, Math.round(val)));
    }
  }
  return timestamps;
}

/**
 * Evenly downsample an array of frames so it never exceeds `maxFrames`,
 * always preserving the first and last frames when downsampling.
 */
export function selectEvenlyCappedFrames<T>(frames: T[], maxFrames: number): T[] {
  if (maxFrames <= 0) return [];
  if (frames.length <= maxFrames) return frames;
  if (maxFrames === 1) return [frames[0]];

  const result: T[] = [];
  const step = (frames.length - 1) / (maxFrames - 1);
  for (let i = 0; i < maxFrames; i++) {
    const idx = Math.min(frames.length - 1, Math.round(i * step));
    result.push(frames[idx]);
  }
  return result;
}

// ============================================================================
// Extraction & Upload
// ============================================================================

/**
 * Probe video duration in seconds by invoking ffmpeg -i on a local file path.
 */
async function probeDurationSeconds(inputPath: string): Promise<number | null> {
  if (!ffmpegPath) return null;
  try {
    await execFileAsync(ffmpegPath, ["-hide_banner", "-i", inputPath], {
      timeout: 30_000,
    });
    return null;
  } catch (err: unknown) {
    // ffmpeg exits with code 1 when no output file is given, printing stream info to stderr
    const stderr =
      err && typeof err === "object" && "stderr" in err
        ? String((err as { stderr?: unknown }).stderr || "")
        : "";
    return parseDurationFromFfmpegStderr(stderr);
  }
}

/**
 * Extract timestamped JPEG keyframes from a local video file path using ffmpeg-static.
 * Streaming from disk avoids buffering multi-GB video files in Node.js memory.
 */
export async function extractVideoKeyframesFromPath(
  inputPath: string,
  fileName: string,
  options: KeyframeExtractionOptions = {},
): Promise<ExtractedKeyframe[]> {
  if (!ffmpegPath) {
    logger.warn("ffmpeg-static unavailable; skipping keyframe extraction", {
      fileName,
    });
    return [];
  }

  const maxFrames = options.maxFrames ?? 24;
  const sceneThreshold = options.sceneThreshold ?? 0.25;
  const maxWidth = options.maxWidth ?? 1024;

  const workDir = await mkdtemp(join(tmpdir(), `ci-frames-${randomUUID()}-`));
  const outputPattern = join(workDir, "frame_%04d.jpg");

  try {
    const probedDuration =
      options.durationSeconds ?? (await probeDurationSeconds(inputPath));
    const periodicIntervalSec = computePeriodicInterval(
      probedDuration,
      Math.min(maxFrames, 40),
    );

    const args = buildFfmpegKeyframeArgs({
      inputPath,
      outputPattern,
      sceneThreshold,
      periodicIntervalSec,
      maxWidth,
    });

    const { stderr } = await execFileAsync(ffmpegPath, args, {
      timeout: 300_000, // 5 minute timeout for large (1-5 GB) recordings
      maxBuffer: 20 * 1024 * 1024,
    });

    const parsedTimestamps = parseShowinfoTimestamps(stderr || "");

    const files = (await readdir(workDir))
      .filter((f) => f.startsWith("frame_") && f.endsWith(".jpg"))
      .sort();

    if (files.length === 0) {
      logger.warn("No keyframes extracted from video", { fileName });
      return [];
    }

    const frameCandidates = files.map((file, i) => {
      const tsSeconds = parsedTimestamps[i] ?? i * periodicIntervalSec;
      return {
        file,
        timestampSeconds: tsSeconds,
        timestampLabel: formatFrameTimestamp(tsSeconds),
      };
    });

    // Cap frames before reading JPEGs into memory so long / high-motion videos stay bounded
    const selectedCandidates = selectEvenlyCappedFrames(
      frameCandidates,
      maxFrames,
    );

    const capped: ExtractedKeyframe[] = [];
    for (const candidate of selectedCandidates) {
      const buffer = Buffer.from(await readFile(join(workDir, candidate.file)));
      capped.push({
        timestampSeconds: candidate.timestampSeconds,
        timestampLabel: candidate.timestampLabel,
        buffer,
      });
    }

    logger.info("Extracted video keyframes", {
      fileName,
      probedDuration,
      periodicIntervalSec,
      rawFrameCount: frameCandidates.length,
      selectedFrameCount: capped.length,
    });

    return capped;
  } catch (error) {
    logger.warn("Video keyframe extraction failed", {
      fileName,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Extract timestamped JPEG keyframes from a video buffer using ffmpeg-static.
 */
export async function extractVideoKeyframes(
  videoBuffer: Buffer,
  fileName: string,
  options: KeyframeExtractionOptions = {},
): Promise<ExtractedKeyframe[]> {
  if (!ffmpegPath) {
    logger.warn("ffmpeg-static unavailable; skipping keyframe extraction", {
      fileName,
    });
    return [];
  }

  const workDir = await mkdtemp(join(tmpdir(), `ci-video-${randomUUID()}-`));
  const ext = fileName.split(".").pop()?.replace(/[^a-zA-Z0-9]/g, "") || "mp4";
  const inputPath = join(workDir, `input.${ext}`);

  try {
    await writeFile(inputPath, videoBuffer);
    return await extractVideoKeyframesFromPath(inputPath, fileName, options);
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Find the closest extracted keyframe to a target timestamp (in seconds),
 * within a tolerance window (default 45s).
 */
export function findClosestKeyframe(
  frames: ExtractedKeyframe[],
  targetSeconds: number,
  maxDeltaSeconds = 45,
): ExtractedKeyframe | null {
  if (frames.length === 0) return null;
  let best: ExtractedKeyframe | null = null;
  let bestDelta = Infinity;
  for (const frame of frames) {
    const delta = Math.abs(frame.timestampSeconds - targetSeconds);
    if (delta < bestDelta) {
      bestDelta = delta;
      best = frame;
    }
  }
  return best && bestDelta <= maxDeltaSeconds ? best : null;
}

/**
 * Upload selected keyframes to S3 under `studies/${teamId}/${studyId}/ci-frames/...`.
 * Returns a map of `timestampLabel` -> S3 object key.
 */
export async function uploadNotableKeyframes(params: {
  teamId: string;
  studyId: string;
  fileId: string;
  frames: ExtractedKeyframe[];
}): Promise<Map<string, string>> {
  const { teamId, studyId, fileId, frames } = params;
  const uploaded = new Map<string, string>();

  for (const frame of frames) {
    if (uploaded.has(frame.timestampLabel)) continue;
    try {
      const key = `studies/${teamId}/${studyId}/ci-frames/${fileId}-${frame.timestampSeconds}s-${randomUUID().slice(0, 8)}.jpg`;
      await uploadBufferToS3({
        buffer: frame.buffer,
        key,
        contentType: "image/jpeg",
      });
      uploaded.set(frame.timestampLabel, key);
    } catch (error) {
      logger.warn("Failed to upload notable keyframe to S3", {
        studyId,
        fileId,
        timestamp: frame.timestampLabel,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return uploaded;
}
