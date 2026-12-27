/**
 * Contextual Inquiry Processing
 *
 * Multimodal pipeline for Contextual Inquiry session video recordings:
 * 1. Partition video recordings vs optional context files.
 * 2. Per-video processing (bounded concurrency):
 *    - Extract audio (ffmpeg) -> transcribe (Whisper) -> diarize (Interviewer/Participant) -> cache transcript.
 *    - Resolve/extract participant identifier.
 *    - Extract timestamped JPEG keyframes (scene change + periodic fallback).
 *    - Run multimodal session interpretation pass (vision model over transcript + keyframes).
 *    - Upload notable keyframes to S3 for artifact/environment evidence.
 * 3. Cross-video consolidation pass (reasoning model):
 *    - Synthesize all session logs (+ context files) into Executive Summary,
 *      Affinity Diagram, and all 5 Contextual Design Work Models
 *      (Sequence, Flow, Artifact, Cultural, Physical/Environment).
 *    - Resolve sourceFileId & uploaded keyframeKey links on every evidence reference.
 * 4. Generate concise study name (if blank) and cover image, then persist via db-worker.
 */

import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";
import { randomUUID } from "crypto";
import { createWriteStream } from "fs";
import { mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import type { ReadableStream as WebReadableStream } from "stream/web";

import { logger } from "@/apps/shared/logger.ts";
import type { JobEnvelopeV2_CI } from "@/apps/shared/jobSchema.ts";
import {
  ContextualInquiryResultSchema,
  type ContextualInquiryResult,
  type EvidenceRef,
  type SessionInterpretationLog,
} from "@/apps/shared/contextualInquirySchema.ts";

import { config } from "../config.ts";
import { getPresignedUrl, uploadBufferToS3 } from "../lib/s3Client.ts";
import {
  getFiles,
  addContextualInquiry,
  updateFileTranscript,
  updateFileIdentifier,
} from "../lib/dbWorkerClient.ts";
import { handleProcessingError } from "../lib/errorHandler.ts";
import { withRetry } from "../lib/withRetry.ts";
import { openAiBreaker } from "../lib/circuitBreaker.ts";
import { generateStudyName } from "../lib/inference.ts";
import { diarizeTranscript } from "../lib/diarization.ts";
import {
  extractVideoKeyframesFromPath,
  findClosestKeyframe,
  formatFrameTimestamp,
  parseTimestampToSeconds,
  uploadNotableKeyframes,
  type ExtractedKeyframe,
} from "../lib/videoFrames.ts";
import {
  buildFileContent,
  extractAudioFromVideoPath,
  needsAudioExtraction,
  transcribeFile,
  transcribeLargeFile,
  WHISPER_MAX_BYTES,
  WHISPER_SUPPORTED_EXTENSIONS,
} from "./qualitativeAnalysis.ts";
import { generatePersonaImage } from "./persona.ts";
import {
  buildSessionInterpretationPrompt,
  buildContextualConsolidationPrompt,
} from "../prompts/index.ts";
import type { File } from "../types.ts";

const openai = new OpenAI();

// ============================================================================
// OpenAI Structured Output Schemas (all properties required; nullable for optional)
// ============================================================================

const SessionNoteOaiSchema = z.object({
  timestamp: z.string(),
  speaker: z.string().nullable(),
  spokenSummary: z.string().nullable(),
  visualObservation: z.string(),
  category: z.enum([
    "observation",
    "breakdown",
    "workaround",
    "artifact",
    "cultural",
    "environment",
    "intent",
  ]),
  isNotableFrame: z.boolean(),
});

const SessionInterpretationResponseSchema = z.object({
  participantIdentifier: z.string().nullable(),
  environmentType: z.enum(["physical", "digital", "hybrid"]),
  sessionSummary: z.string(),
  notes: z.array(SessionNoteOaiSchema),
  sequenceObservations: z.array(z.string()),
  flowObservations: z.array(z.string()),
  artifactObservations: z.array(z.string()),
  culturalObservations: z.array(z.string()),
  environmentObservations: z.array(z.string()),
});

type SessionInterpretationResponse = z.infer<
  typeof SessionInterpretationResponseSchema
>;

const EvidenceRefOaiSchema = z.object({
  participant: z.string().nullable(),
  timestamp: z.string().nullable(),
  quote: z.string().nullable(),
});

const ConsolidationResponseSchema = z.object({
  summary: z.string(),
  inferredGoal: z.string().nullable(),
  inferredGuide: z.string().nullable(),
  affinityDiagram: z.object({
    themes: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        description: z.string().nullable(),
        groups: z.array(
          z.object({
            id: z.string(),
            title: z.string(),
            notes: z.array(
              z.object({
                id: z.string(),
                observation: z.string(),
                category: z
                  .enum([
                    "observation",
                    "breakdown",
                    "workaround",
                    "need",
                    "behavior",
                    "quote",
                  ])
                  .nullable(),
                evidence: z.array(EvidenceRefOaiSchema),
              }),
            ),
          }),
        ),
      }),
    ),
  }),
  sequenceModel: z.object({
    sequences: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        trigger: z.string(),
        intent: z.string(),
        steps: z.array(
          z.object({
            id: z.string(),
            action: z.string(),
            intent: z.string(),
            isWorkaround: z.boolean(),
            breakdowns: z.array(z.string()),
            evidence: z.array(EvidenceRefOaiSchema),
          }),
        ),
      }),
    ),
  }),
  flowModel: z.object({
    primaryActor: z.string(),
    actors: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        role: z.string(),
        type: z.enum(["person", "system", "tool"]),
      }),
    ),
    flows: z.array(
      z.object({
        id: z.string(),
        fromId: z.string(),
        toId: z.string(),
        label: z.string(),
        artifact: z.string().nullable(),
        hasBreakdown: z.boolean(),
        breakdownReason: z.string().nullable(),
        evidence: z.array(EvidenceRefOaiSchema),
      }),
    ),
    breakdowns: z.array(z.string()),
  }),
  artifactModel: z.object({
    artifacts: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        artifactType: z.enum(["digital", "physical"]),
        purpose: z.string(),
        structure: z.string(),
        howUsed: z.string(),
        breakdowns: z.array(z.string()),
        workarounds: z.array(z.string()),
        keyframeTimestamp: z.string().nullable(),
        keyframeParticipant: z.string().nullable(),
        evidence: z.array(EvidenceRefOaiSchema),
      }),
    ),
  }),
  culturalModel: z.object({
    coreRole: z.string(),
    influencers: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        category: z.enum(["policy", "organization", "peer", "customer", "norm"]),
        influence: z.string(),
        isConstraint: z.boolean(),
        hasBreakdown: z.boolean(),
        breakdownReason: z.string().nullable(),
        evidence: z.array(EvidenceRefOaiSchema),
      }),
    ),
    pressures: z.array(z.string()),
    norms: z.array(z.string()),
  }),
  physicalModel: z.object({
    environmentType: z.enum(["physical", "digital", "hybrid"]),
    summary: z.string(),
    zones: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        tools: z.array(z.string()),
        activities: z.array(z.string()),
        constraints: z.array(z.string()),
      }),
    ),
    movementPaths: z.array(
      z.object({
        id: z.string(),
        fromZoneId: z.string(),
        toZoneId: z.string(),
        label: z.string(),
        hasBreakdown: z.boolean(),
        breakdownReason: z.string().nullable(),
      }),
    ),
    interruptions: z.array(z.string()),
    evidence: z.array(EvidenceRefOaiSchema),
    insufficientEvidenceNote: z.string().nullable(),
  }),
});

type ConsolidationResponse = z.infer<typeof ConsolidationResponseSchema>;

// ============================================================================
// Helpers
// ============================================================================

const SENTINEL_PLACEHOLDER_PATTERN =
  /^(?:\.?dummy|null|undefined|none|n\/?a|tbd|unknown|not applicable|[-–—]+)$/i;

const SPOKEN_DISCLAIMER_PATTERN =
  /^(?:no spoken (?:audio|transcript|dialogue)|dialogue cannot be reliably aligned|cannot be reliably aligned|audio not aligned|transcript not available|no dialogue)/i;

/**
 * Normalize optional string fields emitted by structured-output models,
 * converting sentinel placeholders (e.g. `".dummy"`, `"null"`, `"N/A"`) to `null`.
 */
export function sanitizeNullableString(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/^["“”']+|["“”']+$/g, "").trim();
  if (!trimmed) return null;
  if (SENTINEL_PLACEHOLDER_PATTERN.test(trimmed)) return null;
  return trimmed;
}

/**
 * Normalize `spokenSummary` from Stage 1 vision notes, additionally stripping
 * repetitive alignment disclaimers so silent frames stay cleanly `null`.
 */
export function sanitizeSpokenSummary(
  value: string | null | undefined,
): string | null {
  const cleaned = sanitizeNullableString(value);
  if (!cleaned) return null;
  if (SPOKEN_DISCLAIMER_PATTERN.test(cleaned)) return null;
  return cleaned;
}

function isVideoFile(file: File): boolean {
  const fileType = (file.fileType || "").toUpperCase();
  const name = (file.originalName || "").toLowerCase();
  if (fileType === "VIDEO") return true;
  return /\.(mp4|mov|webm|mkv|m4v|avi|mpeg)$/.test(name);
}

function isImageContextFile(file: File): boolean {
  const fileType = (file.fileType || "").toUpperCase();
  const name = (file.originalName || "").toLowerCase();
  if (fileType === "IMAGE") return true;
  return /\.(png|jpe?g|webp|gif)$/.test(name);
}

function inferImageMimeType(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  return "image/jpeg";
}

/**
 * Analyze uploaded supporting context/artifact images (e.g., workspace photos,
 * whiteboards, paper forms, screenshots) with the vision model so they inform
 * Stage 2 Contextual Inquiry consolidation alongside text context documents.
 */
async function describeContextImages(
  imageFiles: File[],
  studyId: string,
): Promise<string[]> {
  const MAX_CONTEXT_IMAGES = 8;
  const targets = imageFiles.filter((f) => Boolean(f.key)).slice(0, MAX_CONTEXT_IMAGES);
  if (targets.length === 0) return [];

  const userContent: Array<
    | { type: "input_text"; text: string }
    | { type: "input_image"; image_url: string; detail: "low" | "auto" }
  > = [
    {
      type: "input_text",
      text: "Inspect each supporting context/artifact image uploaded for this Contextual Inquiry study. For each image, provide a concise, strictly grounded summary covering: visible tools/artifacts, layout/structure, legible text/labels/sticky notes, and any visible workarounds or constraints. Do not invent details that are not visible.",
    },
  ];

  const loadedNames: string[] = [];
  for (const file of targets) {
    const fileName = file.originalName || file.id;
    try {
      const presignedUrl = await getPresignedUrl(file.key || "");
      const res = await fetch(presignedUrl);
      if (!res.ok) {
        logger.warn("Failed to download context image from S3", {
          studyId,
          fileId: file.id,
          status: res.status,
        });
        continue;
      }
      const contentType =
        res.headers?.get?.("content-type")?.split(";")[0]?.trim() ||
        inferImageMimeType(fileName);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength === 0) continue;

      loadedNames.push(fileName);
      userContent.push({
        type: "input_text",
        text: `Supporting Context Image (${fileName}):`,
      });
      userContent.push({
        type: "input_image",
        image_url: `data:${contentType};base64,${buf.toString("base64")}`,
        detail: targets.length <= 4 ? "auto" : "low",
      });
    } catch (err) {
      logger.warn("Skipping unreadable context image", {
        studyId,
        fileId: file.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (loadedNames.length === 0) return [];

  try {
    const response = await openAiBreaker.execute(() =>
      withRetry(
        async () =>
          openai.responses.create({
            model: config.models.contextualInquiryVision,
            stream: false,
            input: [
              {
                role: "system",
                content:
                  "You are an expert Contextual Design researcher summarizing supporting artifact and workspace photos. Stay strictly grounded in what is visibly present in each image.",
              },
              { role: "user", content: userContent },
            ],
          }),
        {
          maxAttempts: 2,
          operationName: `ci-context-images-${studyId}`,
          context: { studyId, imageCount: loadedNames.length },
        },
      ),
    );

    const summaryText = response.output_text?.trim();
    if (!summaryText) return [];

    return [
      `--- Supporting Context Images (${loadedNames.join(", ")}) ---\n${summaryText}\n--- End of Supporting Context Images ---`,
    ];
  } catch (err) {
    logger.warn("Failed to analyze supporting context images, continuing without them", {
      studyId,
      imageCount: loadedNames.length,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

interface ProcessedSession {
  file: File;
  participant: string;
  transcript: string;
  interpretation: SessionInterpretationResponse;
  uploadedFrames: Array<{
    timestampSeconds: number;
    timestampLabel: string;
    key: string;
  }>;
  log: SessionInterpretationLog;
}

/**
 * Download a video from S3 directly to a local temp file via streaming
 * so multi-GB recordings do not consume Node.js heap memory.
 */
async function downloadVideoToFile(
  url: string,
  destPath: string,
  fileName: string,
): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Failed to fetch video "${fileName}" from S3 (${response.status})`,
    );
  }
  if (response.body) {
    const nodeStream = Readable.fromWeb(
      response.body as unknown as WebReadableStream,
    );
    await pipeline(nodeStream, createWriteStream(destPath));
  } else {
    const buffer = Buffer.from(await response.arrayBuffer());
    await writeFile(destPath, buffer);
  }
}

/**
 * Transcribe and diarize a local video file if not already cached in `file.transcript`.
 */
async function ensureDiarizedTranscript(
  file: File,
  videoPath: string,
): Promise<string> {
  if (file.transcript && file.transcript.trim().length > 0) {
    logger.info("Using cached transcript for contextual inquiry video", {
      fileId: file.id,
      fileName: file.originalName,
    });
    return file.transcript;
  }

  const fileName = file.originalName || "session.mp4";
  const lowerName = fileName.toLowerCase();

  let audioBuffer: Buffer;
  let whisperName = fileName;

  if (needsAudioExtraction(lowerName)) {
    audioBuffer = await extractAudioFromVideoPath(videoPath, fileName);
    whisperName = fileName.replace(/\.[^.]+$/, ".mp3");
  } else if (!WHISPER_SUPPORTED_EXTENSIONS.test(lowerName)) {
    logger.warn("Video format not directly supported by transcription API", {
      fileName,
    });
    return "";
  } else {
    audioBuffer = Buffer.from(await readFile(videoPath));
  }

  const rawTranscript =
    audioBuffer.byteLength > WHISPER_MAX_BYTES
      ? await transcribeLargeFile(audioBuffer, whisperName)
      : await transcribeFile(audioBuffer, whisperName);

  if (!rawTranscript.trim()) {
    return "";
  }

  let finalTranscript = rawTranscript;
  try {
    finalTranscript = await diarizeTranscript(rawTranscript);
  } catch (err) {
    logger.warn("Diarization failed, keeping raw timestamped transcript", {
      fileId: file.id,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // Cache diarized transcript on the File record (best-effort)
  updateFileTranscript(file.id, finalTranscript).catch((err) =>
    logger.warn("Failed to cache contextual inquiry transcript", {
      fileId: file.id,
      error: err instanceof Error ? err.message : String(err),
    }),
  );

  return finalTranscript;
}

/**
 * Process a single Contextual Inquiry video recording end-to-end:
 * stream download to disk -> transcribe+diarize -> extract keyframes -> multimodal interpretation -> upload notable frames.
 */
async function processSingleSessionVideo(params: {
  file: File;
  index: number;
  explicitLabel?: string;
  jobData: JobEnvelopeV2_CI;
}): Promise<ProcessedSession> {
  const { file, index, explicitLabel, jobData } = params;
  const { studyId, payload, locale } = jobData;
  const teamId = jobData.teamId || jobData.userId;
  const fileName = file.originalName || `session_${index + 1}.mp4`;
  const initialParticipant =
    explicitLabel?.trim() ||
    file.identifier?.trim() ||
    `P${index + 1}`;

  logger.info("Processing contextual inquiry session video", {
    studyId,
    fileId: file.id,
    fileName,
    participant: initialParticipant,
  });

  // 1. Stream video once from S3 to a local temp file (supports multi-GB videos)
  const presignedUrl = await getPresignedUrl(file.key || "");
  const tempDir = await mkdtemp(join(tmpdir(), `ci-session-${randomUUID()}-`));
  const ext = fileName.split(".").pop()?.replace(/[^a-zA-Z0-9]/g, "") || "mp4";
  const videoPath = join(tempDir, `video.${ext}`);

  let transcript = "";
  let keyframes: ExtractedKeyframe[] = [];
  try {
    await downloadVideoToFile(presignedUrl, videoPath, fileName);

    // 2. Transcribe + diarize audio AND extract keyframes in parallel directly from disk
    // Up to 48 keyframes per video (~25-30s cadence on 20-25 min recordings), processed in batches of 24
    [transcript, keyframes] = await Promise.all([
      ensureDiarizedTranscript(file, videoPath).catch((err) => {
        logger.warn("Audio transcription failed for video, continuing with visuals", {
          studyId,
          fileId: file.id,
          error: err instanceof Error ? err.message : String(err),
        });
        return "";
      }),
      extractVideoKeyframesFromPath(videoPath, fileName, { maxFrames: 48 }),
    ]);
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }

  if (!transcript.trim() && keyframes.length === 0) {
    throw new Error(
      `Could not extract audio transcript or video frames from "${fileName}".`,
    );
  }

  // 3. Build multimodal vision pass (batched in chronological chunks of up to 24 frames for long videos)
  const VISION_BATCH_SIZE = 24;
  const frameBatches: ExtractedKeyframe[][] =
    keyframes.length === 0
      ? [[]]
      : Array.from(
          { length: Math.ceil(keyframes.length / VISION_BATCH_SIZE) },
          (_, bIdx) =>
            keyframes.slice(
              bIdx * VISION_BATCH_SIZE,
              (bIdx + 1) * VISION_BATCH_SIZE,
            ),
        );

  const sliceTranscriptForRange = (
    fullTranscript: string,
    startSec: number,
    endSec: number,
  ): string => {
    if (!fullTranscript.trim()) return "";
    if (frameBatches.length === 1) return fullTranscript;
    const lines = fullTranscript.split("\n").filter(Boolean);
    const matching = lines.filter((line) => {
      const m = line.match(/^\[(\d+(?::\d+)+)\]/);
      if (!m) return true;
      const sec = parseTimestampToSeconds(m[1]);
      if (sec === null) return true;
      return sec >= Math.max(0, startSec - 15) && sec <= endSec + 30;
    });
    return matching.length > 0 ? matching.join("\n") : fullTranscript;
  };

  const batchInterpretations: SessionInterpretationResponse[] = [];
  for (let bIdx = 0; bIdx < frameBatches.length; bIdx++) {
    const batchFrames = frameBatches[bIdx];
    const startSec = batchFrames[0]?.timestampSeconds ?? 0;
    const endSec =
      batchFrames[batchFrames.length - 1]?.timestampSeconds ?? Infinity;
    const batchTranscript = sliceTranscriptForRange(
      transcript,
      startSec,
      endSec,
    );

    const systemPrompt = buildSessionInterpretationPrompt({
      goal: payload.goal,
      user: payload.user,
      context: payload.context,
      focusGuide: payload.focusGuide,
      personas: payload.personas,
      locale,
      participantLabel: initialParticipant,
      fileName:
        frameBatches.length > 1
          ? `${fileName} (part ${bIdx + 1}/${frameBatches.length})`
          : fileName,
      frameCount: batchFrames.length,
    });

    const userContent: Array<
      | { type: "input_text"; text: string }
      | { type: "input_image"; image_url: string; detail: "low" | "auto" }
    > = [];

    userContent.push({
      type: "input_text",
      text: batchTranscript.trim()
        ? `--- Diarized Transcript (${fileName}, Participant: ${initialParticipant}) ---\n${batchTranscript}\n--- End of Transcript ---`
        : `[No spoken audio transcript was detected in ${fileName}. Analyze the visual sequence from the video keyframes below. Set spokenSummary to null on every note.]`,
    });

    const frameDetail: "low" | "auto" = batchFrames.length <= 16 ? "auto" : "low";
    for (const frame of batchFrames) {
      userContent.push({
        type: "input_text",
        text: `Video keyframe at [${frame.timestampLabel}] (${frame.timestampSeconds}s):`,
      });
      userContent.push({
        type: "input_image",
        image_url: `data:image/jpeg;base64,${frame.buffer.toString("base64")}`,
        detail: frameDetail,
      });
    }

    const visionResponse = await openAiBreaker.execute(() =>
      withRetry(
        async () => {
          return openai.responses.create({
            model: config.models.contextualInquiryVision,
            stream: false,
            input: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userContent },
            ],
            text: {
              format: zodTextFormat(
                SessionInterpretationResponseSchema,
                "session_interpretation",
              ),
            },
          });
        },
        {
          maxAttempts: 3,
          operationName: `ci-session-interpretation-${file.id}-b${bIdx + 1}`,
          context: { studyId, fileId: file.id, batch: bIdx + 1 },
        },
      ),
    );

    const rawText = visionResponse.output_text?.trim();
    if (!rawText) {
      throw new Error(
        `Vision interpretation returned empty output for "${fileName}" (batch ${bIdx + 1})`,
      );
    }

    const parsedJson = JSON.parse(rawText);
    batchInterpretations.push(
      SessionInterpretationResponseSchema.parse(
        parsedJson?.session_interpretation ?? parsedJson,
      ),
    );
  }

  // Merge batched vision interpretations chronologically
  const envTypes = new Set(batchInterpretations.map((b) => b.environmentType));
  const mergedEnvType: "physical" | "digital" | "hybrid" =
    envTypes.has("hybrid") || (envTypes.has("physical") && envTypes.has("digital"))
      ? "hybrid"
      : envTypes.has("physical")
        ? "physical"
        : "digital";

  const interpretation: SessionInterpretationResponse = {
    participantIdentifier:
      batchInterpretations
        .map((b) => sanitizeNullableString(b.participantIdentifier))
        .find((id): id is string => id !== null) ?? null,
    environmentType: mergedEnvType,
    sessionSummary: batchInterpretations
      .map((b) => b.sessionSummary.trim())
      .filter(Boolean)
      .join(" "),
    notes: batchInterpretations.flatMap((b) =>
      b.notes.map((n) => ({
        ...n,
        speaker: sanitizeNullableString(n.speaker),
        spokenSummary: sanitizeSpokenSummary(n.spokenSummary),
      })),
    ),
    sequenceObservations: batchInterpretations.flatMap(
      (b) => b.sequenceObservations,
    ),
    flowObservations: batchInterpretations.flatMap((b) => b.flowObservations),
    artifactObservations: batchInterpretations.flatMap(
      (b) => b.artifactObservations,
    ),
    culturalObservations: batchInterpretations.flatMap(
      (b) => b.culturalObservations,
    ),
    environmentObservations: batchInterpretations.flatMap(
      (b) => b.environmentObservations,
    ),
  };

  // 4. Resolve participant identifier and persist if missing
  const resolvedParticipant =
    explicitLabel?.trim() ||
    file.identifier?.trim() ||
    interpretation.participantIdentifier?.trim() ||
    `P${index + 1}`;

  if (!file.identifier && resolvedParticipant) {
    file.identifier = resolvedParticipant;
    updateFileIdentifier(file.id, resolvedParticipant).catch((err) =>
      logger.warn("Failed to persist participant identifier", {
        fileId: file.id,
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }

  // 5. Select notable keyframes (up to 8) and upload to S3
  const notableFrames: ExtractedKeyframe[] = [];
  const seenLabels = new Set<string>();

  for (const note of interpretation.notes) {
    if (!note.isNotableFrame && note.category !== "artifact") continue;
    const sec = parseTimestampToSeconds(note.timestamp);
    if (sec === null) continue;
    const closest = findClosestKeyframe(keyframes, sec, 45);
    if (closest && !seenLabels.has(closest.timestampLabel)) {
      seenLabels.add(closest.timestampLabel);
      notableFrames.push(closest);
    }
    if (notableFrames.length >= 8) break;
  }

  // If no notes flagged a notable frame, pick up to 3 evenly spaced keyframes so artifacts/report still have visual context
  if (notableFrames.length === 0 && keyframes.length > 0) {
    const fallbackIndices =
      keyframes.length <= 3
        ? keyframes.map((_, idx) => idx)
        : [0, Math.floor(keyframes.length / 2), keyframes.length - 1];
    for (const idx of fallbackIndices) {
      const f = keyframes[idx];
      if (f && !seenLabels.has(f.timestampLabel)) {
        seenLabels.add(f.timestampLabel);
        notableFrames.push(f);
      }
    }
  }

  const uploadedKeyMap = await uploadNotableKeyframes({
    teamId,
    studyId,
    fileId: file.id,
    frames: notableFrames,
  });

  const uploadedFrames = notableFrames
    .map((frame) => {
      const key = uploadedKeyMap.get(frame.timestampLabel);
      return key
        ? {
            timestampSeconds: frame.timestampSeconds,
            timestampLabel: frame.timestampLabel,
            key,
          }
        : null;
    })
    .filter((f): f is NonNullable<typeof f> => f !== null);

  const findUploadedKeyForTimestamp = (ts: string): string | null => {
    const sec = parseTimestampToSeconds(ts);
    if (sec === null || uploadedFrames.length === 0) return null;
    let best: (typeof uploadedFrames)[number] | null = null;
    let bestDelta = Infinity;
    for (const uf of uploadedFrames) {
      const delta = Math.abs(uf.timestampSeconds - sec);
      if (delta < bestDelta) {
        bestDelta = delta;
        best = uf;
      }
    }
    return best && bestDelta <= 30 ? best.key : null;
  };

  const log: SessionInterpretationLog = {
    fileId: file.id,
    fileName,
    participant: resolvedParticipant,
    environmentType: interpretation.environmentType,
    notes: interpretation.notes.map((n) => {
      const sec = parseTimestampToSeconds(n.timestamp);
      return {
        timestamp: sec !== null ? formatFrameTimestamp(sec) : n.timestamp,
        timestampSeconds: sec,
        speaker: n.speaker,
        spokenSummary: n.spokenSummary,
        visualObservation: n.visualObservation,
        category: n.category,
        keyframeKey: findUploadedKeyForTimestamp(n.timestamp),
      };
    }),
  };

  logger.info("Completed session interpretation", {
    studyId,
    fileId: file.id,
    participant: resolvedParticipant,
    environmentType: interpretation.environmentType,
    noteCount: log.notes.length,
    uploadedKeyframeCount: uploadedFrames.length,
  });

  return {
    file,
    participant: resolvedParticipant,
    transcript,
    interpretation,
    uploadedFrames,
    log,
  };
}

// ============================================================================
// Main Job Handler
// ============================================================================

export async function processContextualInquiry(
  jobData: JobEnvelopeV2_CI,
): Promise<void> {
  const { studyId, payload, locale } = jobData;
  const startTime = Date.now();

  logger.info("Starting contextual inquiry processing", {
    studyId,
    hasGoal: !!payload.goal,
    hasUser: !!payload.user,
    hasFocusGuide: !!payload.focusGuide,
    hasContext: !!payload.context,
    personaCount: payload.personas?.length || 0,
  });

  try {
    // 1. Fetch files from DB and partition video vs context files
    const dbFiles = await getFiles(studyId);
    if (!dbFiles || dbFiles.length === 0) {
      throw new Error("No files found for contextual inquiry study");
    }

    const videoKeys = new Set((payload.files || []).map((f) => f.key));
    const contextKeys = new Set((payload.contextFiles || []).map((f) => f.key));
    const labelByKey = new Map<string, string>();
    for (const f of payload.files || []) {
      if (f.participantLabel?.trim()) {
        labelByKey.set(f.key, f.participantLabel.trim());
      }
    }

    let videoFiles: File[];
    let contextFiles: File[];

    if (videoKeys.size > 0 || contextKeys.size > 0) {
      videoFiles = dbFiles.filter((f) => f.key && videoKeys.has(f.key));
      contextFiles = dbFiles.filter((f) => f.key && contextKeys.has(f.key));
    } else {
      videoFiles = dbFiles.filter(isVideoFile);
      contextFiles = dbFiles.filter((f) => !isVideoFile(f));
    }

    if (videoFiles.length === 0) {
      throw new Error(
        "No video recordings found. Please upload at least one contextual inquiry video recording.",
      );
    }

    logger.info("Partitioned contextual inquiry files", {
      studyId,
      videoCount: videoFiles.length,
      contextFileCount: contextFiles.length,
    });

    // 2. Parse optional context files (documents into text + supporting images via vision)
    const imageContextFiles = contextFiles.filter(isImageContextFile);
    const nonImageContextFiles = contextFiles.filter(
      (f) => !isImageContextFile(f),
    );
    const [docContextBlocks, imageContextBlocks] = await Promise.all([
      nonImageContextFiles.length > 0
        ? buildFileContent(nonImageContextFiles)
        : Promise.resolve([]),
      imageContextFiles.length > 0
        ? describeContextImages(imageContextFiles, studyId)
        : Promise.resolve([]),
    ]);
    const contextTextBlocks = [...docContextBlocks, ...imageContextBlocks];

    // 3. Process each video recording with bounded concurrency (2 at a time)
    const processedSessions: ProcessedSession[] = [];
    const VIDEO_CONCURRENCY = 2;
    for (let i = 0; i < videoFiles.length; i += VIDEO_CONCURRENCY) {
      const batch = videoFiles.slice(i, i + VIDEO_CONCURRENCY);
      const batchResults = await Promise.all(
        batch.map((file, offset) =>
          processSingleSessionVideo({
            file,
            index: i + offset,
            explicitLabel: file.key ? labelByKey.get(file.key) : undefined,
            jobData,
          }),
        ),
      );
      processedSessions.push(...batchResults);
    }

    // 4. Cross-video consolidation pass (reasoning model)
    const consolidationSystemPrompt = buildContextualConsolidationPrompt({
      goal: payload.goal,
      user: payload.user,
      context: payload.context,
      focusGuide: payload.focusGuide,
      personas: payload.personas,
      locale,
      sessionCount: processedSessions.length,
      needsGoalInference: !payload.goal?.trim(),
      needsGuideInference: !payload.focusGuide?.trim(),
    });

    const MAX_TRANSCRIPT_CHARS_PER_SESSION = 24_000;

    const sessionPayloadBlocks = processedSessions.map((session, idx) => {
      const uploadedTs = session.uploadedFrames
        .map((uf) => uf.timestampLabel)
        .join(", ");
      const notesText = session.log.notes
        .map(
          (n) =>
            `[${n.timestamp}] (${n.category}${n.speaker ? `, ${n.speaker}` : ""}) Visual: ${n.visualObservation}${n.spokenSummary ? ` | Spoken: ${n.spokenSummary}` : ""}`,
        )
        .join("\n");

      const rawTranscript = session.transcript.trim();
      const transcriptBlock = rawTranscript
        ? rawTranscript.length > MAX_TRANSCRIPT_CHARS_PER_SESSION
          ? `${rawTranscript.slice(0, MAX_TRANSCRIPT_CHARS_PER_SESSION)}\n[... transcript truncated for length ...]`
          : rawTranscript
        : "";

      return [
        `=== Session ${idx + 1}: ${session.file.originalName} (Participant: ${session.participant}) ===`,
        `Observed Environment Type: ${session.interpretation.environmentType}`,
        uploadedTs ? `Available Keyframe Timestamps: ${uploadedTs}` : "",
        `Session Summary: ${session.interpretation.sessionSummary}`,
        ``,
        transcriptBlock
          ? `Verbatim Diarized Transcript (cite exact quotes from here for evidence[].quote):\n${transcriptBlock}\n`
          : `Verbatim Diarized Transcript: (no spoken audio transcript detected — leave evidence[].quote as null)\n`,
        `Chronological Interpretation Notes:`,
        notesText || "(none)",
        ``,
        `Sequence Signals:\n${session.interpretation.sequenceObservations.map((s) => `- ${s}`).join("\n") || "- (none)"}`,
        `Flow Signals:\n${session.interpretation.flowObservations.map((s) => `- ${s}`).join("\n") || "- (none)"}`,
        `Artifact Signals:\n${session.interpretation.artifactObservations.map((s) => `- ${s}`).join("\n") || "- (none)"}`,
        `Cultural Signals:\n${session.interpretation.culturalObservations.map((s) => `- ${s}`).join("\n") || "- (none)"}`,
        `Environment Signals:\n${session.interpretation.environmentObservations.map((s) => `- ${s}`).join("\n") || "- (none)"}`,
      ]
        .filter((line) => line !== undefined)
        .join("\n");
    });

    const consolidationUserInput = [
      sessionPayloadBlocks.join("\n\n"),
      contextTextBlocks.length > 0
        ? `\n\n--- Additional Context Documents ---\n${contextTextBlocks.join("\n\n")}`
        : "",
    ].join("");

    logger.info("Running cross-session contextual consolidation", {
      studyId,
      sessionCount: processedSessions.length,
    });

    const consolidationResponse = await openAiBreaker.execute(() =>
      withRetry(
        async () => {
          return openai.responses.create({
            model: config.models.contextualInquiryConsolidation,
            reasoning: {
              effort: config.qualitativeAnalysis.reasoningEffort,
            },
            stream: false,
            input: [
              { role: "system", content: consolidationSystemPrompt },
              { role: "user", content: consolidationUserInput },
            ],
            text: {
              format: zodTextFormat(
                ConsolidationResponseSchema,
                "contextual_inquiry_consolidation",
              ),
            },
          });
        },
        {
          maxAttempts: 3,
          operationName: `ci-consolidation-${studyId}`,
          context: { studyId },
        },
      ),
    );

    const consolidationRaw = consolidationResponse.output_text?.trim();
    if (!consolidationRaw) {
      throw new Error("Consolidation model returned empty output");
    }

    const parsedConsolidationJson = JSON.parse(consolidationRaw);
    const consolidated: ConsolidationResponse =
      ConsolidationResponseSchema.parse(
        parsedConsolidationJson?.contextual_inquiry_consolidation ??
          parsedConsolidationJson,
      );

    // 5. Resolve sourceFileId & uploaded keyframeKey references
    const sessionById = new Map<string, ProcessedSession>();
    for (const s of processedSessions) {
      sessionById.set(s.file.id, s);
    }

    const resolveSessionForParticipant = (
      participant?: string | null,
    ): ProcessedSession | undefined => {
      if (processedSessions.length === 1) return processedSessions[0];
      if (!participant) return undefined;
      const lower = participant.toLowerCase().trim();
      return (
        processedSessions.find(
          (s) => s.participant.toLowerCase() === lower,
        ) ||
        processedSessions.find(
          (s) =>
            s.participant.toLowerCase().includes(lower) ||
            lower.includes(s.participant.toLowerCase()) ||
            (s.file.originalName || "").toLowerCase().includes(lower),
        )
      );
    };

    const resolveKeyframeForSession = (
      session: ProcessedSession | undefined,
      timestamp?: string | null,
    ): string | null => {
      if (!session || session.uploadedFrames.length === 0) return null;
      const sec = parseTimestampToSeconds(timestamp);
      if (sec === null) return null;
      let best: (typeof session.uploadedFrames)[number] | null = null;
      let bestDelta = Infinity;
      for (const uf of session.uploadedFrames) {
        const delta = Math.abs(uf.timestampSeconds - sec);
        if (delta < bestDelta) {
          bestDelta = delta;
          best = uf;
        }
      }
      return best && bestDelta <= 45 ? best.key : null;
    };

    const enrichEvidence = (
      refs: Array<{
        participant: string | null;
        timestamp: string | null;
        quote: string | null;
      }>,
    ): EvidenceRef[] =>
      refs
        .map((ref) => {
          const cleanParticipant = sanitizeNullableString(ref.participant);
          const cleanRawTs = sanitizeNullableString(ref.timestamp);
          const cleanQuote = sanitizeNullableString(ref.quote);

          const session = resolveSessionForParticipant(cleanParticipant);
          const hasTranscript = Boolean(session?.transcript?.trim());
          const sec = parseTimestampToSeconds(cleanRawTs);
          // Only retain timestamps that actually parse as valid HH:MM:SS / MM:SS / seconds
          const normalizedTs = sec !== null ? formatFrameTimestamp(sec) : null;

          return {
            sourceFileId: session?.file.id ?? null,
            participant: cleanParticipant || session?.participant || null,
            timestamp: normalizedTs,
            // Never surface analyst visual descriptions or sentinel placeholders as participant quotes
            quote: hasTranscript && cleanQuote ? cleanQuote : null,
            keyframeKey: resolveKeyframeForSession(session, normalizedTs),
          };
        })
        .filter((ev) => Boolean(ev.participant || ev.timestamp || ev.quote));

    // 6. Generate concise study name if blank + cover image
    const effectiveGoal =
      payload.goal?.trim() ||
      consolidated.inferredGoal?.trim() ||
      consolidated.summary.slice(0, 200);

    let generatedStudyName: string | undefined;
    if (!payload.name?.trim()) {
      generatedStudyName = await generateStudyName(
        effectiveGoal,
        studyId,
        locale,
      );
    }

    let coverImageKey: string | null = null;
    try {
      const themeNames = consolidated.affinityDiagram.themes
        .map((t) => t.title)
        .slice(0, 4);
      const coverPrompt = [
        "Abstract, modern editorial cover illustration representing human workflow observation and work systems.",
        effectiveGoal ? `Research focus: ${effectiveGoal}` : null,
        themeNames.length > 0 ? `Key themes: ${themeNames.join(", ")}` : null,
        "minimalist geometric flows, clean light aesthetic, no text, no people, soft lighting, muted professional palette",
      ]
        .filter(Boolean)
        .join(". ");

      const { buffer, contentType } = await generatePersonaImage(
        coverPrompt,
        "1024x1024",
      );
      const teamId = jobData.teamId || jobData.userId;
      const key = `studies/${teamId}/${studyId}/inquiry/cover-${randomUUID()}.png`;
      coverImageKey = await uploadBufferToS3({ buffer, key, contentType });
    } catch (coverErr) {
      logger.warn("Failed to generate cover image for contextual inquiry", {
        studyId,
        error: coverErr instanceof Error ? coverErr.message : String(coverErr),
      });
    }

    // 7. Assemble validated final result
    const assembled: ContextualInquiryResult = ContextualInquiryResultSchema.parse({
      summary: consolidated.summary,
      inferredGoal: payload.goal?.trim()
        ? null
        : sanitizeNullableString(consolidated.inferredGoal),
      inferredGuide: payload.focusGuide?.trim()
        ? null
        : sanitizeNullableString(consolidated.inferredGuide),
      studyName: generatedStudyName ?? null,
      coverImageKey,
      affinityDiagram: {
        themes: consolidated.affinityDiagram.themes.map((theme) => ({
          id: theme.id,
          title: theme.title,
          description: sanitizeNullableString(theme.description),
          groups: theme.groups.map((group) => ({
            id: group.id,
            title: group.title,
            notes: group.notes.map((note) => ({
              id: note.id,
              observation: note.observation,
              category: note.category,
              evidence: enrichEvidence(note.evidence),
            })),
          })),
        })),
      },
      sequenceModel: {
        sequences: consolidated.sequenceModel.sequences.map((seq) => ({
          id: seq.id,
          title: seq.title,
          trigger: seq.trigger,
          intent: seq.intent,
          steps: seq.steps.map((step) => ({
            id: step.id,
            action: step.action,
            intent: step.intent,
            isWorkaround: step.isWorkaround,
            breakdowns: step.breakdowns,
            evidence: enrichEvidence(step.evidence),
          })),
        })),
      },
      flowModel: {
        primaryActor: consolidated.flowModel.primaryActor,
        actors: consolidated.flowModel.actors,
        flows: consolidated.flowModel.flows.map((edge) => ({
          id: edge.id,
          fromId: edge.fromId,
          toId: edge.toId,
          label: edge.label,
          artifact: sanitizeNullableString(edge.artifact),
          hasBreakdown: edge.hasBreakdown,
          breakdownReason: edge.hasBreakdown
            ? sanitizeNullableString(edge.breakdownReason)
            : null,
          evidence: enrichEvidence(edge.evidence),
        })),
        breakdowns: consolidated.flowModel.breakdowns,
      },
      artifactModel: {
        artifacts: consolidated.artifactModel.artifacts.map((art) => {
          const enrichedEvidence = enrichEvidence(art.evidence);
          const cleanKfParticipant = sanitizeNullableString(
            art.keyframeParticipant,
          );
          const cleanKfTs = sanitizeNullableString(art.keyframeTimestamp);
          const explicitSession = resolveSessionForParticipant(
            cleanKfParticipant || enrichedEvidence[0]?.participant,
          );
          const keyframeKey =
            resolveKeyframeForSession(
              explicitSession,
              cleanKfTs || enrichedEvidence[0]?.timestamp,
            ) ||
            enrichedEvidence.find((e) => e.keyframeKey)?.keyframeKey ||
            null;

          return {
            id: art.id,
            name: art.name,
            artifactType: art.artifactType,
            purpose: art.purpose,
            structure: art.structure,
            howUsed: art.howUsed,
            breakdowns: art.breakdowns,
            workarounds: art.workarounds,
            keyframeKey,
            evidence: enrichedEvidence,
          };
        }),
      },
      culturalModel: {
        coreRole: consolidated.culturalModel.coreRole,
        influencers: consolidated.culturalModel.influencers.map((inf) => ({
          id: inf.id,
          name: inf.name,
          category: inf.category,
          influence: inf.influence,
          isConstraint: inf.isConstraint,
          hasBreakdown: inf.hasBreakdown,
          breakdownReason: inf.hasBreakdown
            ? sanitizeNullableString(inf.breakdownReason)
            : null,
          evidence: enrichEvidence(inf.evidence),
        })),
        pressures: consolidated.culturalModel.pressures,
        norms: consolidated.culturalModel.norms,
      },
      physicalModel: {
        environmentType: consolidated.physicalModel.environmentType,
        summary: consolidated.physicalModel.summary,
        zones: consolidated.physicalModel.zones,
        movementPaths: consolidated.physicalModel.movementPaths.map((p) => ({
          ...p,
          breakdownReason: p.hasBreakdown
            ? sanitizeNullableString(p.breakdownReason)
            : null,
        })),
        interruptions: consolidated.physicalModel.interruptions,
        evidence: enrichEvidence(consolidated.physicalModel.evidence),
        insufficientEvidenceNote: sanitizeNullableString(
          consolidated.physicalModel.insufficientEvidenceNote,
        ),
      },
      interpretationNotes: processedSessions.map((s) => s.log),
    });

    // 8. Persist via db-worker
    await addContextualInquiry(jobData, assembled);

    logger.info("Contextual inquiry completed successfully", {
      studyId,
      sessions: processedSessions.length,
      themes: assembled.affinityDiagram.themes.length,
      sequences: assembled.sequenceModel.sequences.length,
      artifacts: assembled.artifactModel.artifacts.length,
      processingDuration: Date.now() - startTime,
    });
  } catch (error) {
    await handleProcessingError(jobData, error, "contextual_inquiry");
    throw error;
  }
}
