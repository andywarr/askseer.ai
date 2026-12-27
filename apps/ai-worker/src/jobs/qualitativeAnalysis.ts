/**
 * Qualitative Analysis Processing
 *
 * Processes interview data (audio, video, transcripts) to extract structured insights.
 * Audio and video files are first transcribed via OpenAI Whisper with segment-level
 * timestamps, producing text like "[00:12:34] I couldn't find the button..."
 * Uses a two-phase approach:
 * 1. Inference phase: Infer missing research context (goal, questions, guide)
 * 2. Analysis phase: Extract key insights with the three-pillar framework
 */

// OpenAI imports
import OpenAI, { toFile } from "openai";
import { zodTextFormat } from "openai/helpers/zod";

// Zod imports
import { z } from "zod";

// Node imports
import { randomUUID } from "crypto";
import { execFile } from "child_process";
import { writeFile, unlink, readFile, mkdtemp, readdir, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

// Import from shared modules
import { logger } from "@/apps/shared/logger.ts";
import type { JobEnvelopeV2_AN } from "@/apps/shared/jobSchema.ts";

// Import from local modules
import { config } from "../config.ts";
import { getPresignedUrl, uploadBufferToS3 } from "../lib/s3Client.ts";
import {
  getFiles,
  addQualitativeAnalysis,
  updateFileTranscript,
  updateFileIdentifier,
} from "../lib/dbWorkerClient.ts";
import { handleProcessingError } from "../lib/errorHandler.ts";
import { withRetry } from "../lib/withRetry.ts";
import { openAiBreaker } from "../lib/circuitBreaker.ts";
import { generatePersonaImage } from "./persona.ts";
import {
  buildInferencePrompt,
  buildAnalysisPrompt,
  buildCodebookPrompt,
  buildConsolidationPrompt,
} from "../prompts/index.ts";
import { PDFParse } from "pdf-parse";
import { parseDurationFromFfmpegStderr } from "../lib/videoFrames.ts";
import type { File } from "../types.ts";

// ============================================================================
// Schemas for OpenAI structured output
// ============================================================================

const InferenceResultSchema = z.object({
  inferredGoal: z.string().nullable(),
  inferredQuestions: z.array(z.string()).nullable(),
  inferredGuide: z.string().nullable(),
});

const AnalysisQuoteSchema = z.object({
  quote: z.string(),
  participant: z.string().nullable(),
  timestamp: z.string().nullable(),
});

const AnalysisInsightSchema = z.object({
  title: z.string(),
  observation: z.string(),
  motivation: z.string(),
  implication: z.string(),
  insightStatement: z.string(),
  theme: z.string().nullable(),
  severity: z.number().int().min(1).max(5).nullable(),
  participantCount: z.number().int().nullable(),
  quotes: z.array(AnalysisQuoteSchema),
  tags: z.array(z.string()),
});

const AnalysisResultSchema = z.object({
  summary: z.string(),
  insights: z.array(AnalysisInsightSchema),
});

const CodebookThemeSchema = z.object({
  name: z.string(),
  definition: z.string(),
  codes: z.array(z.string()),
});

const CodebookSchema = z.object({
  themes: z.array(CodebookThemeSchema),
});

const FileIdentifierSchema = z.object({
  identifiers: z.array(
    z.object({
      fileName: z.string(),
      identifier: z.string().nullable(),
    }),
  ),
});

// Initialize OpenAI
const openai = new OpenAI();

// ============================================================================
// Types
// ============================================================================

export interface QualitativeAnalysisResult {
  summary: string;
  inferredGoal?: string;
  inferredQuestions?: string[];
  inferredGuide?: string;
  studyName?: string;
  coverImageKey?: string;
  insights: Array<{
    title: string;
    observation: string;
    motivation: string;
    implication: string;
    insightStatement: string;
    theme?: string;
    severity?: number;
    participantCount?: number;
    quotes: Array<{
      quote: string;
      participant?: string;
      sourceFileId?: string;
      timestamp?: string;
    }>;
    tags: string[];
  }>;
}

// Schema for generating a short study name from research context
const StudyNameSchema = z
  .object({
    name: z.string().min(2).max(80),
  })
  .strict();

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Determine if a file is an interview file (audio/video/transcript)
 * vs a context file (research plan, discussion guide doc)
 */
function isInterviewFile(file: File): boolean {
  const fileType = (file.fileType || "").toUpperCase();
  const name = (file.originalName || "").toLowerCase();

  // Audio files (Prisma FileType enum)
  if (fileType === "AUDIO") return true;
  if (name.match(/\.(mp3|wav|m4a|aac|ogg|flac|wma)$/)) return true;

  // Video files (Prisma FileType enum)
  if (fileType === "VIDEO") return true;
  if (name.match(/\.(mp4|webm|mov|avi|mkv|m4v)$/)) return true;

  // Transcript files (text-based)
  if (name.match(/\.(txt|vtt|srt)$/)) return true;
  if (fileType === "DOCUMENT" && name.match(/\.(txt|vtt|srt)$/)) return true;

  return false;
}

// Whisper-supported file extensions for transcription
export const WHISPER_SUPPORTED_EXTENSIONS =
  /\.(mp3|mp4|mpeg|mpga|m4a|wav|webm|mov)$/i;
// Maximum file size for Whisper API (25 MB)
export const WHISPER_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Format seconds into a human-readable timestamp (HH:MM:SS)
 */
export function formatTimestamp(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/**
 * Video file extensions that require audio extraction via ffmpeg before Whisper.
 */
const VIDEO_EXTENSIONS = /\.(mov|mp4|avi|mkv|m4v|webm|mpeg)$/i;

/**
 * Check if a file needs audio extraction via ffmpeg before Whisper can process it.
 */
export function needsAudioExtraction(fileName: string): boolean {
  return VIDEO_EXTENSIONS.test(fileName);
}

import ffmpegPathDefault from "ffmpeg-static";
let ffmpegPath: string | null = null;
try {
  ffmpegPath = ffmpegPathDefault as unknown as string;
  if (!ffmpegPath) throw new Error("ffmpegPath is null");
  logger.info("ffmpeg-static loaded", { ffmpegPath });
} catch (e: any) {
  logger.error("Error loading ffmpeg-static", {
    error: String(e),
    stack: e?.stack,
  });
  logger.warn(
    "ffmpeg-static not available, video transcription will be limited",
  );
}

/**
 * Extract audio track from a local video file path using ffmpeg.
 * Converts to mp3 mono 16kHz (48kbps) directly from disk to avoid buffering
 * multi-GB video files in memory.
 */
export async function extractAudioFromVideoPath(
  inputPath: string,
  fileName: string,
): Promise<Buffer> {
  if (!ffmpegPath) {
    throw new Error("ffmpeg is not available for audio extraction");
  }

  const id = randomUUID();
  const outputPath = join(tmpdir(), `whisper-output-${id}.mp3`);

  try {
    await execFileAsync(
      ffmpegPath,
      [
        "-i",
        inputPath,
        "-vn", // no video
        "-ac",
        "1", // mono
        "-ar",
        "16000", // 16kHz sample rate
        "-b:a",
        "48k", // 48kbps bitrate (good enough for speech)
        "-f",
        "mp3", // output format
        "-y", // overwrite
        outputPath,
      ],
      { timeout: 300_000 }, // 5 minute timeout for large recordings
    );

    const audioBuffer = Buffer.from(await readFile(outputPath));

    logger.info("Audio extracted from video path", {
      fileName,
      audioBytes: audioBuffer.byteLength,
    });

    return audioBuffer;
  } finally {
    await unlink(outputPath).catch(() => {});
  }
}

/**
 * Extract audio track from a video file buffer using ffmpeg.
 * Converts to mp3 mono 16kHz (optimal for speech transcription) which dramatically reduces file size.
 * Returns the extracted audio as a Buffer.
 */
export async function extractAudioFromVideo(
  videoBuffer: Buffer,
  fileName: string,
): Promise<Buffer> {
  if (!ffmpegPath) {
    throw new Error("ffmpeg is not available for audio extraction");
  }

  const id = randomUUID();
  const ext = fileName.split(".").pop() || "mov";
  const inputPath = join(tmpdir(), `whisper-input-${id}.${ext}`);

  try {
    await writeFile(inputPath, videoBuffer);
    return await extractAudioFromVideoPath(inputPath, fileName);
  } finally {
    await unlink(inputPath).catch(() => {});
  }
}

/**
 * Parse a WebVTT timestamp ("HH:MM:SS.mmm" or "MM:SS.mmm") into seconds.
 */
function parseVttTime(raw: string): number {
  const cleaned = raw.trim().replace(",", ".");
  const parts = cleaned.split(":");
  if (parts.length === 3) {
    return (
      Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2])
    );
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  return Number(cleaned) || 0;
}

/**
 * Parse WebVTT text returned by `gpt-transcribe` (`response_format: "vtt"`)
 * into timestamped segments `{ start, end, text }[]`.
 */
export function parseVttSegments(
  vtt: string,
): Array<{ start: number; end: number; text: string }> {
  const segments: Array<{ start: number; end: number; text: string }> = [];
  const blocks = vtt.replace(/\r\n/g, "\n").split(/\n{2,}/);

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    const timingIdx = lines.findIndex((l) => l.includes("-->"));
    if (timingIdx === -1) continue;

    const timingMatch = lines[timingIdx].match(
      /^(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}(?::\d{2})?[.,]\d{1,3})/,
    );
    if (!timingMatch) continue;

    const text = lines
      .slice(timingIdx + 1)
      .join(" ")
      .replace(/<\/?[^>]+>/g, "")
      .trim();

    if (!text) continue;

    segments.push({
      start: parseVttTime(timingMatch[1]),
      end: parseVttTime(timingMatch[2]),
      text,
    });
  }

  return segments;
}

/**
 * Extract segments + fallback plain text from either a WebVTT string
 * (`gpt-transcribe` with `response_format: "vtt"`) or a JSON transcription object.
 */
function extractTranscriptionSegments(transcription: unknown): {
  segments: Array<{ start: number; end: number; text: string }>;
  plainText: string;
} {
  if (typeof transcription === "string") {
    const segments = parseVttSegments(transcription);
    const plainText = transcription
      .replace(/^WEBVTT\b.*$/gm, "")
      .trim();
    return { segments, plainText };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const obj = transcription as any;
  if (Array.isArray(obj?.segments) && obj.segments.length > 0) {
    return {
      segments: obj.segments,
      plainText: obj.text || "",
    };
  }
  if (typeof obj?.text === "string") {
    const vttSegs = obj.text.includes("-->") ? parseVttSegments(obj.text) : [];
    return { segments: vttSegs, plainText: obj.text };
  }
  return { segments: [], plainText: "" };
}

/**
 * Whether the configured transcription model natively supports `response_format: "vtt"`.
 * Legacy `whisper-1` supports `vtt`; `gpt-transcribe` / `gpt-4o-transcribe*` return `json`/`text`.
 */
export function supportsNativeVtt(model: string): boolean {
  return /^whisper/i.test(model);
}

/**
 * Choose an ffmpeg audio segment duration (in seconds) so timed transcription with
 * `gpt-transcribe` yields accurate timestamps while keeping total API calls bounded.
 */
export function computeAudioSegmentSeconds(durationSeconds: number): number {
  if (durationSeconds <= 45) return Math.max(1, Math.ceil(durationSeconds));
  if (durationSeconds <= 900) return 30; // <= 15 min -> max 30 chunks
  if (durationSeconds <= 2700) return 45; // <= 45 min -> max 60 chunks
  return Math.min(180, Math.max(60, Math.ceil(durationSeconds / 60)));
}

/**
 * Split a chunk's transcribed text into timestamped utterance lines, interpolating
 * timestamps within `[chunkStartSeconds, chunkStartSeconds + effectiveSpan]` so
 * speaker diarization and video-frame alignment operate on turn-level lines.
 */
export function formatChunkUtterances(
  rawText: string,
  chunkStartSeconds: number,
  chunkDurationSeconds: number,
): string[] {
  const cleaned = rawText.replace(/\s+/g, " ").trim();
  // Skip empty or punctuation-only responses
  if (!cleaned || !/[\p{L}\p{N}]/u.test(cleaned)) {
    return [];
  }

  const rawSentences = cleaned
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Merge tiny non-question fragments with the prior utterance while keeping questions/answers distinct
  const utterances: string[] = [];
  for (const sentence of rawSentences) {
    const prev = utterances[utterances.length - 1];
    if (
      prev &&
      sentence.length < 18 &&
      !prev.endsWith("?") &&
      !sentence.endsWith("?") &&
      prev.length + sentence.length + 1 <= 140
    ) {
      utterances[utterances.length - 1] = `${prev} ${sentence}`;
    } else {
      utterances.push(sentence);
    }
  }

  if (utterances.length === 0) return [];

  const wordCount = cleaned.split(/\s+/).filter(Boolean).length;
  // Cap interpolation span to estimated speech duration (~2.5 words/sec) so sparse speech
  // inside a 45s window isn't artificially stretched across the entire window.
  const estimatedSpeechSpan = Math.min(
    Math.max(1, chunkDurationSeconds - 1),
    Math.max(1, wordCount / 2.5),
  );

  const totalChars = Math.max(1, cleaned.length);
  let cursor = 0;

  return utterances.map((utterance) => {
    const ratio = Math.min(1, cursor / totalChars);
    const offsetSec = Math.floor(ratio * estimatedSpeechSpan);
    cursor += utterance.length + 1;
    return `[${formatTimestamp(chunkStartSeconds + offsetSec)}] ${utterance}`;
  });
}

/**
 * Probe audio duration in seconds via `ffmpeg -i` stderr.
 */
async function probeAudioDuration(inputPath: string): Promise<number | null> {
  if (!ffmpegPath) return null;
  try {
    await execFileAsync(ffmpegPath, ["-i", inputPath], { timeout: 15_000 });
    return null;
  } catch (err: unknown) {
    const stderr =
      typeof err === "object" && err !== null && "stderr" in err
        ? String((err as { stderr?: unknown }).stderr || "")
        : "";
    return parseDurationFromFfmpegStderr(stderr);
  }
}

/**
 * Call OpenAI Audio Transcriptions API using `config.models.transcription`.
 * Uses `vtt` only for models that natively support it (e.g. `whisper-1`), and `json`
 * directly for `gpt-transcribe` to avoid wasted format-rejection retries.
 */
async function callTranscriptionApi(
  file: Awaited<ReturnType<typeof toFile>>,
  operationName: string,
  options?: { preferJsonOnly?: boolean },
): Promise<unknown> {
  const tryVtt =
    !options?.preferJsonOnly && supportsNativeVtt(config.models.transcription);

  return withRetry(
    async () => {
      if (!tryVtt) {
        return await openai.audio.transcriptions.create({
          file,
          model: config.models.transcription,
          response_format: "json",
        });
      }

      try {
        return await openai.audio.transcriptions.create({
          file,
          model: config.models.transcription,
          response_format: "vtt",
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isFormatUnsupported =
          /response_format|vtt|unsupported|invalid/i.test(msg);
        if (!isFormatUnsupported) {
          throw err;
        }
        logger.warn(
          "Transcription model rejected VTT format; falling back to JSON",
          {
            model: config.models.transcription,
            operationName,
            error: msg,
          },
        );
        return await openai.audio.transcriptions.create({
          file,
          model: config.models.transcription,
          response_format: "json",
        });
      }
    },
    {
      maxAttempts: 2,
      operationName,
    },
  );
}

/**
 * Split an audio buffer into time-aligned MP3 chunks via ffmpeg and transcribe each
 * chunk with `gpt-transcribe` (`response_format: "json"`), reconstructing an accurate
 * `[HH:MM:SS]` timestamped transcript.
 *
 * Returns `null` when ffmpeg is unavailable, the file is too short to split (<= 45s),
 * or ffmpeg cannot parse the buffer (so callers can fall back to a single-shot call).
 */
async function transcribeAudioWithTimedChunks(
  audioBuffer: Buffer,
  fileName: string,
): Promise<string | null> {
  if (!ffmpegPath || audioBuffer.byteLength < 1024) {
    return null;
  }

  const tempDir = await mkdtemp(join(tmpdir(), `transcribe-seg-${randomUUID()}-`));
  const ext =
    fileName.split(".").pop()?.replace(/[^a-zA-Z0-9]/g, "").toLowerCase() ||
    "mp3";
  const inputPath = join(tempDir, `input.${ext}`);

  try {
    await writeFile(inputPath, audioBuffer);
    const duration = await probeAudioDuration(inputPath);
    if (!duration || duration <= 45) {
      return null;
    }

    const segmentSec = computeAudioSegmentSeconds(duration);
    const outputPattern = join(tempDir, "chunk_%04d.mp3");
    const canStreamCopy = ext === "mp3";

    const ffmpegArgs = canStreamCopy
      ? [
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          inputPath,
          "-f",
          "segment",
          "-segment_time",
          String(segmentSec),
          "-reset_timestamps",
          "1",
          "-c",
          "copy",
          outputPattern,
        ]
      : [
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          inputPath,
          "-vn",
          "-ac",
          "1",
          "-ar",
          "16000",
          "-b:a",
          "48k",
          "-f",
          "segment",
          "-segment_time",
          String(segmentSec),
          "-reset_timestamps",
          "1",
          outputPattern,
        ];

    await execFileAsync(ffmpegPath, ffmpegArgs, { timeout: 180_000 });

    const chunkFiles = (await readdir(tempDir))
      .filter((f) => /^chunk_\d+\.mp3$/.test(f))
      .sort();

    if (chunkFiles.length === 0) {
      return null;
    }

    logger.info("Transcribing audio in timed segments", {
      fileName,
      model: config.models.transcription,
      durationSeconds: Math.round(duration),
      segmentSeconds: segmentSec,
      chunkCount: chunkFiles.length,
    });

    const CONCURRENCY = 6;
    const chunkLines: string[][] = new Array(chunkFiles.length).fill([]);

    for (let i = 0; i < chunkFiles.length; i += CONCURRENCY) {
      const batch = chunkFiles.slice(i, i + CONCURRENCY);
      await Promise.all(
        batch.map(async (chunkName, offset) => {
          const chunkIdx = i + offset;
          const chunkStart = chunkIdx * segmentSec;
          const chunkDur = Math.max(
            1,
            Math.min(segmentSec, duration - chunkStart),
          );
          try {
            const chunkBuf = await readFile(join(tempDir, chunkName));
            if (chunkBuf.byteLength < 256) return;
            const file = await toFile(chunkBuf, chunkName);
            const transcription = await callTranscriptionApi(
              file,
              `transcribe-seg-${fileName}-${chunkIdx}`,
              { preferJsonOnly: true },
            );
            const { segments, plainText } =
              extractTranscriptionSegments(transcription);
            if (segments.length > 0) {
              chunkLines[chunkIdx] = segments
                .filter((s) => s.text.trim().length > 0)
                .map(
                  (s) =>
                    `[${formatTimestamp(chunkStart + s.start)}] ${s.text.trim()}`,
                );
            } else if (plainText.trim()) {
              chunkLines[chunkIdx] = formatChunkUtterances(
                plainText,
                chunkStart,
                chunkDur,
              );
            }
          } catch (err) {
            logger.warn("Failed to transcribe timed audio segment", {
              fileName,
              chunkIdx,
              chunkStart,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }),
      );
    }

    return chunkLines.flat().join("\n");
  } catch (err) {
    logger.warn(
      "Timed audio segmentation failed; falling back to single-pass transcription",
      {
        fileName,
        error: err instanceof Error ? err.message : String(err),
      },
    );
    return null;
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Transcribe an audio or video file using the configured transcription model.
 * For models without native VTT timestamps (such as `gpt-transcribe`), splits audio
 * into time-aligned chunks via ffmpeg so every utterance gets an accurate `[HH:MM:SS]` marker.
 * Returns a timestamped transcript string, e.g.:
 *   [00:00:00] Hello, welcome to our interview.
 *   [00:05:42] So tell me about your experience with...
 */
export async function transcribeFile(
  fileBuffer: Buffer,
  fileName: string,
): Promise<string> {
  if (!supportsNativeVtt(config.models.transcription)) {
    const segmented = await transcribeAudioWithTimedChunks(
      fileBuffer,
      fileName,
    );
    if (segmented !== null) {
      return segmented;
    }
  }

  const file = await toFile(fileBuffer, fileName);
  const transcription = await callTranscriptionApi(
    file,
    `transcribe-${fileName}`,
  );

  const { segments, plainText } = extractTranscriptionSegments(transcription);

  if (segments.length > 0) {
    return segments
      .map((seg) => `[${formatTimestamp(seg.start)}] ${seg.text.trim()}`)
      .join("\n");
  }

  const utterances = formatChunkUtterances(plainText, 0, 45);
  return utterances.length > 0 ? utterances.join("\n") : plainText;
}

/**
 * Target chunk size for splitting large files (20 MB, under the 25 MB Audio API limit)
 */
const CHUNK_TARGET_BYTES = 20 * 1024 * 1024;

/**
 * Transcribe a large audio/video file (>25 MB).
 * Prefers ffmpeg time-aligned segmentation (producing small MP3 chunks with accurate
 * timestamps), falling back to byte-sized chunks if ffmpeg segmentation is unavailable.
 */
export async function transcribeLargeFile(
  buffer: Buffer,
  fileName: string,
): Promise<string> {
  if (!supportsNativeVtt(config.models.transcription)) {
    const segmented = await transcribeAudioWithTimedChunks(buffer, fileName);
    if (segmented !== null) {
      return segmented;
    }
  }

  const totalBytes = buffer.byteLength;
  const chunkCount = Math.ceil(totalBytes / CHUNK_TARGET_BYTES);

  logger.info("Splitting large file for chunked transcription", {
    fileName,
    totalBytes,
    chunkCount,
  });

  const allSegments: Array<{ timestamp: string; text: string }> = [];
  let cumulativeDurationSec = 0;

  for (let i = 0; i < chunkCount; i++) {
    const start = i * CHUNK_TARGET_BYTES;
    const end = Math.min(start + CHUNK_TARGET_BYTES, totalBytes);
    const chunk = buffer.subarray(start, end);

    logger.info(`Transcribing chunk ${i + 1}/${chunkCount}`, {
      fileName,
      chunkBytes: chunk.byteLength,
    });

    try {
      const ext = fileName.split(".").pop() || "mp3";
      const chunkFileName = `chunk_${i}.${ext}`;
      const file = await toFile(chunk, chunkFileName);

      const transcription = await callTranscriptionApi(
        file,
        `transcribe-chunk-${fileName}-${i}`,
      );

      const { segments, plainText } =
        extractTranscriptionSegments(transcription);

      if (segments.length > 0) {
        // Offset timestamps by the cumulative duration of prior chunks
        for (const seg of segments) {
          allSegments.push({
            timestamp: formatTimestamp(seg.start + cumulativeDurationSec),
            text: seg.text.trim(),
          });
        }
        // Use the last segment's end time to estimate this chunk's duration
        cumulativeDurationSec += segments[segments.length - 1].end;
      } else if (plainText) {
        // No segments — add as a single block with cumulative offset
        allSegments.push({
          timestamp: formatTimestamp(cumulativeDurationSec),
          text: plainText.trim(),
        });
        // Estimate ~2.5 words per second for duration offset
        const wordCount = plainText.split(/\s+/).length;
        cumulativeDurationSec += Math.max(wordCount / 2.5, 10);
      }
    } catch (error) {
      logger.warn(`Failed to transcribe chunk ${i + 1}/${chunkCount}`, {
        fileName,
        error: (error as Error).message,
      });
      // Continue with remaining chunks
    }
  }

  if (allSegments.length === 0) {
    return "";
  }

  return allSegments.map((s) => `[${s.timestamp}] ${s.text}`).join("\n");
}

/**
 * Check if a file is an audio/video file that should be transcribed
 */
export function isMediaFile(file: File): boolean {
  const fileType = (file.fileType || "").toUpperCase();
  const name = (file.originalName || "").toLowerCase();
  return (
    fileType === "AUDIO" ||
    fileType === "VIDEO" ||
    !!name.match(
      /\.(mp3|mp4|mpeg|mpga|m4a|wav|webm|mov|avi|mkv|m4v|aac|ogg|flac|wma)$/,
    )
  );
}

function formatFileBlock(
  label: string,
  file: File,
  body: string,
): string {
  const participantSuffix = file.identifier
    ? ` (Participant: ${file.identifier})`
    : "";
  return `--- ${label}: ${file.originalName}${participantSuffix} ---\n${body}\n--- End of ${file.originalName} ---`;
}

/**
 * Download a file from S3, parse its contents according to type.
 * Audio and video files are transcribed via Whisper to produce timestamped
 * dialog. PDFs, Word docs, and text files are parsed to raw text.
 * All content is returned as text strings ready for the analysis LLM.
 */
export async function buildFileContent(files: File[]): Promise<string[]> {
  const content: string[] = [];
  const CONCURRENCY_LIMIT = 3;

  for (let i = 0; i < files.length; i += CONCURRENCY_LIMIT) {
    const chunk = files.slice(i, i + CONCURRENCY_LIMIT);
    const chunkResults = await Promise.all(
      chunk.map(async (file) => {
        // Use cached transcript if available
        if (file.transcript) {
          logger.info("Using cached transcript", {
            fileName: file.originalName,
            transcriptLength: file.transcript.length,
          });
          const label = isMediaFile(file)
            ? "Transcription"
            : "Transcript/Document";
          return formatFileBlock(label, file, file.transcript);
        }

        const presignedUrl = await getPresignedUrl(file.key || "");
        const name = (file.originalName || "").toLowerCase();

        if (isMediaFile(file)) {
          // Transcribe audio/video via Whisper
          const canWhisper = WHISPER_SUPPORTED_EXTENSIONS.test(name);

          if (!canWhisper) {
            logger.warn(
              "Unsupported format for Whisper transcription, skipping",
              {
                fileName: file.originalName,
              },
            );
            return `[Media file: ${file.originalName} — format not supported for automatic transcription. Supported formats: mp3, mp4, mpeg, mpga, m4a, wav, webm]`;
          }

          try {
            // Fetch the file from S3
            const response = await fetch(presignedUrl);
            let buffer = Buffer.from(await response.arrayBuffer());
            let whisperFileName = file.originalName || "audio.mp3";

            // Extract audio from video files using ffmpeg
            if (needsAudioExtraction(name)) {
              try {
                logger.info("Extracting audio from video file", {
                  fileName: file.originalName,
                  videoBytes: buffer.byteLength,
                });
                buffer = Buffer.from(
                  await extractAudioFromVideo(
                    buffer,
                    file.originalName || "video.mov",
                  ),
                );
                whisperFileName = whisperFileName.replace(/\.[^.]+$/, ".mp3");
              } catch (extractError) {
                logger.error("Failed to extract audio from video", {
                  fileName: file.originalName,
                  error: (extractError as Error).message,
                });
                return `[Media file: ${file.originalName} — could not extract audio: ${(extractError as Error).message}. Please provide a pre-made transcript or convert to mp3.]`;
              }
            }

            if (buffer.byteLength > WHISPER_MAX_BYTES) {
              logger.info(
                "File exceeds Whisper 25 MB limit, using chunked transcription",
                {
                  fileName: file.originalName,
                  sizeBytes: buffer.byteLength,
                },
              );

              const transcript = await transcribeLargeFile(
                buffer,
                whisperFileName,
              );

              if (transcript) {
                content.push(
                  `--- Transcription: ${file.originalName} ---\n${transcript}\n--- End of ${file.originalName} ---`,
                );

                logger.info("Chunked transcription complete", {
                  fileName: file.originalName,
                  transcriptLength: transcript.length,
                });

                // Cache the transcript for future runs
                updateFileTranscript(file.id, transcript).catch((err) =>
                  logger.warn("Failed to cache transcript", {
                    fileId: file.id,
                    error: (err as Error).message,
                  }),
                );

                return formatFileBlock("Transcription", file, transcript);
              } else {
                return `[Media file: ${file.originalName} — chunked transcription produced no output. Please provide a pre-made transcript for best results.]`;
              }
            }

            logger.info("Transcribing media file via Whisper", {
              fileName: file.originalName,
              sizeBytes: buffer.byteLength,
            });

            const transcript = await transcribeFile(buffer, whisperFileName);

            content.push(formatFileBlock("Transcription", file, transcript));

            logger.info("Whisper transcription complete", {
              fileName: file.originalName,
              transcriptLength: transcript.length,
            });

            // Cache the transcript for future runs
            updateFileTranscript(file.id, transcript).catch((err) =>
              logger.warn("Failed to cache transcript", {
                fileId: file.id,
                error: (err as Error).message,
              }),
            );

            return formatFileBlock("Transcription", file, transcript);
          } catch (error) {
            logger.error("Failed to transcribe media file", {
              fileName: file.originalName,
              error: (error as Error).message,
            });
            return `[Media file: ${file.originalName} — transcription failed: ${(error as Error).message}]`;
          }
        } else {
          // For text/transcript/document files, fetch and include as text
          try {
            const response = await fetch(presignedUrl);
            const isPdf =
              name.endsWith(".pdf") ||
              ((file.fileType || "").toUpperCase() === "DOCUMENT" &&
                name.endsWith(".pdf"));

            let text: string;
            if (isPdf) {
              // Parse PDF to extract readable text using pdf-parse v2 class API
              const buffer = Buffer.from(await response.arrayBuffer());
              const pdf = new PDFParse({ data: new Uint8Array(buffer) });
              const pdfData = await pdf.getText();
              text = pdfData.text;
              logger.info("PDF text extracted", {
                fileName: file.originalName,
                pages: pdfData.total,
                textLength: text.length,
              });
              await pdf.destroy();
            } else {
              text = await response.text();
            }

            if (!text || text.trim().length === 0) {
              logger.warn("File produced no readable text", {
                fileName: file.originalName,
              });
              return `[Document: ${file.originalName} — no readable text could be extracted]`;
            }

            // Cache extracted text for future runs (PDFs and other documents)
            updateFileTranscript(file.id, text).catch((err) =>
              logger.warn("Failed to cache extracted text", {
                fileId: file.id,
                error: (err as Error).message,
              }),
            );
            return formatFileBlock("Transcript/Document", file, text);
          } catch (error) {
            logger.warn("Failed to fetch/parse file", {
              fileName: file.originalName,
              error: (error as Error).message,
            });
            return `[Document: ${file.originalName} — could not be loaded: ${(error as Error).message}]`;
          }
        }
      }),
    );

    content.push(...chunkResults);
  }

  return content.filter(Boolean) as string[];
}

// ============================================================================
// Main Processing Function
// ============================================================================

/**
 * Process a qualitative analysis job
 */
export async function processQualitativeAnalysis(
  jobData: JobEnvelopeV2_AN,
): Promise<void> {
  const { studyId, payload } = jobData;
  const startTime = Date.now();

  logger.info("Starting qualitative analysis processing", {
    studyId,
    hasGoal: !!payload.goal,
    hasQuestions: !!(
      payload.researchQuestions && payload.researchQuestions.length > 0
    ),
    hasGuide: !!payload.discussionGuide,
    hasContext: !!payload.context,
  });

  try {
    // Get files from the database
    const dbFiles = await getFiles(studyId);
    if (!dbFiles || dbFiles.length === 0) {
      throw new Error("No files found for analysis");
    }

    // Use the payload's file/contextFile keys to partition DB records correctly.
    // The form tracks interview vs context files separately, so we trust that.
    const interviewKeys = new Set(
      (payload.files || []).map((f: { key: string }) => f.key),
    );
    const contextKeys = new Set(
      (payload.contextFiles || []).map((f: { key: string }) => f.key),
    );

    let interviewFiles: File[];
    let contextFiles: File[];

    if (interviewKeys.size > 0 || contextKeys.size > 0) {
      // Payload has file keys — use them to partition
      interviewFiles = dbFiles.filter((f) => f.key && interviewKeys.has(f.key));
      contextFiles = dbFiles.filter((f) => f.key && contextKeys.has(f.key));
    } else {
      // Fallback for older jobs without payload file keys: guess by file type
      interviewFiles = dbFiles.filter(isInterviewFile);
      contextFiles = dbFiles.filter((f) => !isInterviewFile(f));
    }

    logger.info("Files categorized for analysis", {
      studyId,
      totalFiles: dbFiles.length,
      interviewFiles: interviewFiles.length,
      contextFiles: contextFiles.length,
    });

    if (interviewFiles.length === 0) {
      throw new Error(
        "No interview files (audio, video, or transcripts) found. " +
          "Please upload at least one interview recording or transcript.",
      );
    }

    // Build file content for OpenAI (audio/video files are transcribed via Whisper)
    const interviewContent = await buildFileContent(interviewFiles);
    const contextContent = await buildFileContent(contextFiles);

    // Verify that at least some real content was extracted (not just error placeholders)
    const hasRealContent = interviewContent.some((c) => c.startsWith("---"));
    if (!hasRealContent) {
      throw new Error(
        "Could not extract any usable transcript from the uploaded files. " +
          "Please upload files in a supported format (mp3, mp4, m4a, wav, webm, mov) " +
          "or provide pre-made transcripts (.txt, .vtt, .srt, .pdf, .doc).",
      );
    }

    // ========================================
    // Extract participant identifiers per file
    // ========================================
    // Only extract for files that don't already have an identifier
    const filesNeedingIdentifier = interviewFiles.filter((f) => !f.identifier);
    if (filesNeedingIdentifier.length > 0 && interviewContent.length > 0) {
      logger.info("Extracting participant identifiers from transcripts", {
        studyId,
        fileCount: filesNeedingIdentifier.length,
      });

      try {
        const fileNames = filesNeedingIdentifier.map(
          (f) => f.originalName || "unknown",
        );
        const identifierPrompt = `You are a research assistant. For each interview transcript below, extract the participant identifier — how the interviewee is referred to in the transcript (e.g., "P1", "Participant 3", "Sarah", "User A", "Interviewee 1").

Look for:
- How the interviewer addresses the participant
- Any self-identification by the participant
- Labels or codes used in the transcript headers

If the transcript contains no clear participant identifier, use the file name to create a short label (e.g., "Interview 1" for "interview_1.mp3").

Return one identifier per file. Keep identifiers short and consistent.

Files to identify: ${fileNames.join(", ")}`;

        const identifierResponse = await openAiBreaker.execute(() =>
          withRetry(
            async () => {
              const response = await openai.responses.create({
                model: config.models.qualitativeAnalysis,
                reasoning: {
                  effort: config.qualitativeAnalysis.reasoningEffort,
                },
                stream: false,
                input: [
                  { role: "system", content: identifierPrompt },
                  { role: "user", content: interviewContent.join("\n\n") },
                ],
                text: {
                  format: zodTextFormat(FileIdentifierSchema, "identifiers"),
                },
              });
              return response;
            },
            {
              maxAttempts: 2,
              operationName: `identifier-extraction-${studyId}`,
            },
          ),
        );

        const identText = identifierResponse.output_text?.trim();
        if (identText) {
          try {
            const identParsed = JSON.parse(identText) as z.infer<
              typeof FileIdentifierSchema
            >;

            // Save identifiers to the database
            for (const item of identParsed.identifiers) {
              const matchingFile = filesNeedingIdentifier.find(
                (f) =>
                  (f.originalName || "").toLowerCase() ===
                  item.fileName.toLowerCase(),
              );
              if (matchingFile && item.identifier) {
                updateFileIdentifier(matchingFile.id, item.identifier).catch(
                  (err) =>
                    logger.warn("Failed to save file identifier", {
                      fileId: matchingFile.id,
                      error: (err as Error).message,
                    }),
                );
                // Also update the local file object for downstream use
                matchingFile.identifier = item.identifier;
              }
            }

            logger.info("Participant identifiers extracted", {
              studyId,
              identifiers: identParsed.identifiers.map((i) => ({
                fileName: i.fileName,
                identifier: i.identifier,
              })),
            });
          } catch (parseErr) {
            logger.warn("Failed to parse identifier extraction response", {
              studyId,
              error: (parseErr as Error).message,
            });
          }
        }
      } catch (error) {
        logger.warn("Identifier extraction failed, continuing without", {
          studyId,
          error: (error as Error).message,
        });
      }
    }

    // ========================================
    // Phase 1: Inference (if needed)
    // ========================================
    let inferredGoal: string | undefined;
    let inferredQuestions: string[] | undefined;
    let inferredGuide: string | undefined;

    const needsInference =
      !payload.goal ||
      !payload.researchQuestions ||
      payload.researchQuestions.length === 0 ||
      !payload.discussionGuide;

    if (needsInference) {
      logger.info("Running inference phase", { studyId });

      const inferencePrompt = buildInferencePrompt({
        goal: payload.goal,
        researchQuestions: payload.researchQuestions,
        hypotheses: payload.hypotheses,
        discussionGuide: payload.discussionGuide,
        context: payload.context ?? undefined,
        locale: jobData.locale,
      });

      // Build user content from transcribed interview text
      const inferenceUserContent = interviewContent.join("\n\n");

      const contextText = contextContent.join("\n\n");

      const fullInferenceInput = contextText
        ? `${inferenceUserContent}\n\n--- Additional Context Documents ---\n${contextText}`
        : inferenceUserContent;

      const inferenceResponse = await openAiBreaker.execute(() =>
        withRetry(
          async () => {
            const response = await openai.responses.create({
              model: config.models.qualitativeAnalysis,
              reasoning: { effort: config.qualitativeAnalysis.reasoningEffort },
              stream: false,
              input: [
                { role: "system", content: inferencePrompt },
                { role: "user", content: fullInferenceInput },
              ],
              text: {
                format: zodTextFormat(InferenceResultSchema, "inference"),
              },
            });
            return response;
          },
          {
            maxAttempts: 3,
            operationName: `inference-${studyId}`,
          },
        ),
      );

      const inferenceText = inferenceResponse.output_text?.trim();
      if (inferenceText) {
        try {
          const parsed = JSON.parse(inferenceText) as z.infer<
            typeof InferenceResultSchema
          >;
          inferredGoal = parsed.inferredGoal ?? undefined;
          inferredQuestions = parsed.inferredQuestions ?? undefined;
          inferredGuide = parsed.inferredGuide ?? undefined;

          logger.info("Inference phase completed", {
            studyId,
            hasInferredGoal: !!inferredGoal,
            inferredQuestionCount: inferredQuestions?.length || 0,
            hasInferredGuide: !!inferredGuide,
          });
        } catch (parseError) {
          logger.warn("Failed to parse inference response", {
            studyId,
            error: (parseError as Error).message,
          });
        }
      }
    }

    // ========================================
    // Generate study name (if not provided)
    // ========================================
    let generatedStudyName: string | undefined;
    const providedName = payload.name?.trim();

    if (!providedName) {
      const effectiveGoal = payload.goal || inferredGoal;
      if (effectiveGoal) {
        try {
          logger.info("Generating study name from research goal", { studyId });
          const nameCompletion = await openAiBreaker.execute(() =>
            openai.responses.create({
              model: config.models.persona,
              input: [
                {
                  role: "system" as const,
                  content:
                    "You create concise, descriptive study names for UX research. Return only JSON matching the schema. The name should be short (2-6 words), descriptive, and capture the essence of the research goal. Do not use generic names like 'User Study' or 'Research Project'.",
                },
                {
                  role: "user" as const,
                  content: `Research goal: ${effectiveGoal}`,
                },
              ],
              text: {
                format: zodTextFormat(StudyNameSchema, "study_name"),
              },
              stream: false,
            }),
          );

          const nameContent = nameCompletion.output_text?.trim();
          if (nameContent) {
            const nameParsed = StudyNameSchema.parse(JSON.parse(nameContent));
            generatedStudyName = nameParsed.name;
            logger.info("Generated study name", {
              studyId,
              generatedStudyName,
            });
          }
        } catch (e) {
          logger.warn("Failed to generate study name, continuing without", {
            studyId,
            error: (e as Error).message,
          });
        }
      }
    }

    // ========================================
    // Phase 0: Codebook Generation
    // ========================================
    logger.info("Running codebook generation phase", { studyId });

    const codebookPrompt = buildCodebookPrompt({
      goal: payload.goal,
      researchQuestions: payload.researchQuestions,
      context: payload.context ?? undefined,
      inferredGoal,
      inferredQuestions,
      locale: jobData.locale,
    });

    const codebookUserContent = interviewContent.join("\n\n");
    const codebookContextText = contextContent.join("\n\n");
    const fullCodebookInput = codebookContextText
      ? `${codebookUserContent}\n\n--- Additional Context Documents ---\n${codebookContextText}`
      : codebookUserContent;

    let codebook: z.infer<typeof CodebookSchema> | undefined;

    try {
      const codebookResponse = await openAiBreaker.execute(() =>
        withRetry(
          async () => {
            const response = await openai.responses.create({
              model: config.models.qualitativeAnalysis,
              reasoning: { effort: config.qualitativeAnalysis.reasoningEffort },
              stream: false,
              input: [
                { role: "system", content: codebookPrompt },
                { role: "user", content: fullCodebookInput },
              ],
              text: {
                format: zodTextFormat(CodebookSchema, "codebook"),
              },
            });
            return response;
          },
          {
            maxAttempts: 3,
            operationName: `codebook-${studyId}`,
          },
        ),
      );

      const codebookText = codebookResponse.output_text?.trim();
      if (codebookText) {
        try {
          codebook = JSON.parse(codebookText) as z.infer<typeof CodebookSchema>;
          logger.info("Codebook generated", {
            studyId,
            themeCount: codebook.themes.length,
            themes: codebook.themes.map((t) => t.name),
          });
        } catch (parseError) {
          logger.warn("Failed to parse codebook response, proceeding without", {
            studyId,
            error: (parseError as Error).message,
          });
        }
      }
    } catch (error) {
      logger.warn("Codebook generation failed, proceeding without", {
        studyId,
        error: (error as Error).message,
      });
    }

    // ========================================
    // Phase 2: Main Analysis (Ensemble)
    // ========================================
    const ensembleRuns = config.qualitativeAnalysis.ensembleRuns;
    logger.info("Running analysis phase", { studyId, ensembleRuns });

    const analysisPrompt = buildAnalysisPrompt({
      goal: payload.goal,
      researchQuestions: payload.researchQuestions,
      hypotheses: payload.hypotheses,
      discussionGuide: payload.discussionGuide,
      context: payload.context ?? undefined,
      inferredGoal,
      inferredQuestions,
      inferredGuide,
      participantCount: interviewFiles.length,
      codebook: codebook?.themes,
      locale: jobData.locale,
    });

    // Build user content from transcribed interview text
    const analysisUserContent = interviewContent.join("\n\n");

    const analysisContextText = contextContent.join("\n\n");

    const fullAnalysisInput = analysisContextText
      ? `${analysisUserContent}\n\n--- Additional Context Documents ---\n${analysisContextText}`
      : analysisUserContent;

    // Run N analysis calls in parallel for ensemble
    const analysisPromises = Array.from({ length: ensembleRuns }, (_, i) =>
      openAiBreaker.execute(() =>
        withRetry(
          async () => {
            const response = await openai.responses.create({
              model: config.models.qualitativeAnalysis,
              reasoning: { effort: config.qualitativeAnalysis.reasoningEffort },
              stream: false,
              input: [
                { role: "system", content: analysisPrompt },
                { role: "user", content: fullAnalysisInput },
              ],
              text: {
                format: zodTextFormat(AnalysisResultSchema, "analysis"),
              },
            });
            return response;
          },
          {
            maxAttempts: 3,
            operationName: `analysis-${studyId}-run-${i}`,
          },
        ),
      ),
    );

    const ensembleResponses = await Promise.all(analysisPromises);

    // Parse all ensemble responses
    const ensembleResults: z.infer<typeof AnalysisResultSchema>[] = [];
    for (let i = 0; i < ensembleResponses.length; i++) {
      const text = ensembleResponses[i].output_text?.trim();
      if (!text) {
        logger.warn(`Empty response from analysis run ${i}`, { studyId });
        continue;
      }
      try {
        ensembleResults.push(
          JSON.parse(text) as z.infer<typeof AnalysisResultSchema>,
        );
      } catch (parseError) {
        logger.warn(`Failed to parse analysis run ${i}`, {
          studyId,
          error: (parseError as Error).message,
        });
      }
    }

    if (ensembleResults.length === 0) {
      throw new Error(
        "All analysis runs returned empty or unparseable results",
      );
    }

    logger.info("Ensemble analysis runs completed", {
      studyId,
      totalRuns: ensembleRuns,
      successfulRuns: ensembleResults.length,
      insightCounts: ensembleResults.map((r) => r.insights.length),
    });

    // Consolidation: if multiple runs, merge by consensus
    let parsed: z.infer<typeof AnalysisResultSchema>;

    if (ensembleResults.length === 1) {
      // Single run (or all others failed) — use directly
      parsed = ensembleResults[0];
    } else {
      // Consolidate N runs into a single result
      logger.info("Running consolidation phase", {
        studyId,
        runCount: ensembleResults.length,
        consensusThreshold: config.qualitativeAnalysis.consensusThreshold,
      });

      const consolidationPrompt = buildConsolidationPrompt(
        ensembleResults.length,
        config.qualitativeAnalysis.consensusThreshold,
        jobData.locale,
      );

      // Build user content: all ensemble results as numbered runs
      const consolidationInput = ensembleResults
        .map(
          (r, i) =>
            `--- Analysis Run ${i + 1} ---\n${JSON.stringify(r, null, 2)}\n--- End of Run ${i + 1} ---`,
        )
        .join("\n\n");

      const consolidationResponse = await openAiBreaker.execute(() =>
        withRetry(
          async () => {
            const response = await openai.responses.create({
              model: config.models.qualitativeAnalysis,
              reasoning: { effort: config.qualitativeAnalysis.reasoningEffort },
              stream: false,
              input: [
                { role: "system", content: consolidationPrompt },
                { role: "user", content: consolidationInput },
              ],
              text: {
                format: zodTextFormat(AnalysisResultSchema, "analysis"),
              },
            });
            return response;
          },
          {
            maxAttempts: 3,
            operationName: `consolidation-${studyId}`,
          },
        ),
      );

      const consolidationText = consolidationResponse.output_text?.trim();
      if (!consolidationText) {
        // Fallback: use the first run's result
        logger.warn("Consolidation returned empty, falling back to first run", {
          studyId,
        });
        parsed = ensembleResults[0];
      } else {
        try {
          parsed = JSON.parse(consolidationText) as z.infer<
            typeof AnalysisResultSchema
          >;
          logger.info("Consolidation completed", {
            studyId,
            inputInsightCounts: ensembleResults.map((r) => r.insights.length),
            outputInsightCount: parsed.insights.length,
          });
        } catch (parseError) {
          logger.warn(
            "Failed to parse consolidation, falling back to first run",
            {
              studyId,
              error: (parseError as Error).message,
            },
          );
          parsed = ensembleResults[0];
        }
      }
    }

    // Build file ID lookup for tracing quotes to source files
    const fileIdByName: Record<string, string> = {};
    const fileIdByIdentifier: Record<string, string> = {};
    for (const f of interviewFiles) {
      fileIdByName[(f.originalName || "").toLowerCase()] = f.id;
      if (f.identifier) {
        fileIdByIdentifier[f.identifier.toLowerCase()] = f.id;
      }
    }

    /**
     * Try to match a quote's participant string to a source file ID.
     * Checks both file names and extracted identifiers.
     */
    function resolveSourceFileId(
      participant: string | null | undefined,
    ): string | undefined {
      if (!participant) return undefined;
      const lower = participant.toLowerCase();

      // Exact match on identifier
      if (fileIdByIdentifier[lower]) return fileIdByIdentifier[lower];

      // Partial match on identifier
      const identMatch = Object.entries(fileIdByIdentifier).find(
        ([ident]) => ident.includes(lower) || lower.includes(ident),
      );
      if (identMatch) return identMatch[1];

      // Partial match on file name
      const nameMatch = Object.entries(fileIdByName).find(([name]) =>
        name.includes(lower),
      );
      if (nameMatch) return nameMatch[1];

      return undefined;
    }

    // Map results to the format expected by the database
    const result: QualitativeAnalysisResult = {
      summary: parsed.summary,
      inferredGoal,
      inferredQuestions,
      inferredGuide,
      studyName: generatedStudyName,
      insights: parsed.insights.map((insight) => ({
        title: insight.title,
        observation: insight.observation,
        motivation: insight.motivation,
        implication: insight.implication,
        insightStatement: insight.insightStatement,
        theme: insight.theme ?? undefined,
        severity: insight.severity ?? undefined,
        participantCount: insight.participantCount ?? undefined,
        quotes: insight.quotes.map((q) => ({
          quote: q.quote.replace(/^["“”']+|["“”']+$/g, "").trim(),
          participant: q.participant ?? undefined,
          timestamp: q.timestamp ?? undefined,
          sourceFileId: resolveSourceFileId(q.participant),
        })),
        tags: insight.tags.map((t) =>
          t.replace(/^(?:category|type|tag|label):\s*/i, "").trim(),
        ),
      })),
    };

    // ========================================
    // Generate cover image
    // ========================================
    try {
      const themes = parsed.insights
        .map((i) => i.theme)
        .filter(Boolean)
        .slice(0, 5);
      const effectiveGoal = payload.goal || inferredGoal || "";
      const coverPromptParts = [
        "Abstract, modern cover image for a qualitative research study. Clean, minimalist, professional.",
        effectiveGoal ? `Research theme: ${effectiveGoal}` : undefined,
        themes.length > 0 ? `Key topics: ${themes.join(", ")}` : undefined,
        result.studyName ? `Study title hint: ${result.studyName}` : undefined,
        "no text, no people, 16:9 composition, soft lighting, high resolution, muted colors, editorial style",
      ];
      const coverPrompt = coverPromptParts.filter(Boolean).join(". ");

      logger.info("Generating cover image for analysis", { studyId });
      const { buffer, contentType } = await generatePersonaImage(
        coverPrompt,
        "1024x1024",
      );
      const teamId = jobData.teamId || jobData.userId;
      const key = `studies/${teamId}/${studyId}/analysis/cover-${randomUUID()}.png`;
      const s3Key = await uploadBufferToS3({ buffer, key, contentType });
      result.coverImageKey = s3Key;
      logger.info("Cover image generated and uploaded", {
        studyId,
        key: s3Key,
      });
    } catch (e) {
      logger.warn("Failed to generate cover image, continuing without", {
        studyId,
        error: (e as Error).message,
      });
    }

    const processingDuration = Date.now() - startTime;

    logger.info("Analysis completed successfully", {
      studyId,
      insightCount: result.insights.length,
      totalQuotes: result.insights.reduce((sum, i) => sum + i.quotes.length, 0),
      processingDuration,
    });

    // Save results to database
    await addQualitativeAnalysis(jobData, result);
  } catch (error) {
    await handleProcessingError(jobData, error, "qualitative_analysis");
    throw error;
  }
}
