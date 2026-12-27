/**
 * Speaker diarization utility for interview / contextual inquiry transcripts.
 *
 * Uses GPT to assign "Interviewer" / "Participant" speaker labels to each
 * line of a timestamped Whisper transcript.
 */

import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { z } from "zod";

import { logger } from "@/apps/shared/logger.ts";
import { config } from "../config.ts";
import { openAiBreaker } from "./circuitBreaker.ts";
import { withRetry } from "./withRetry.ts";

const openai = new OpenAI();

/** Speaker label for each transcript line (diarization). */
const DiarizationSchema = z.object({
  lines: z.array(
    z.object({
      speaker: z
        .string()
        .describe('Speaker label, e.g. "Interviewer" or "Participant"'),
    }),
  ),
});

/**
 * Use GPT to assign speaker labels ("Interviewer" / "Participant") to each
 * line of a timestamped Whisper transcript.
 *
 * Input format:   [00:00:12] Hello, welcome.
 * Output format:  [00:00:12] Interviewer: Hello, welcome.
 *
 * Falls back to the original transcript if the model returns a mismatch.
 */
export async function diarizeTranscript(transcript: string): Promise<string> {
  const lines = transcript.split("\n").filter(Boolean);
  if (lines.length === 0) return transcript;

  // Skip if already diarized (lines already have "Interviewer:" or "Participant:")
  const alreadyDiarized = lines.some((l) =>
    /^(?:\[\d+(?::\d+)+\]\s*)?(?:Interviewer|Participant):/i.test(l),
  );
  if (alreadyDiarized) {
    return transcript;
  }

  // Number each line so the model can track them
  const numberedLines = lines.map((l, i) => `${i + 1}. ${l}`).join("\n");

  const response = await openAiBreaker.execute(() =>
    withRetry(
      async () => {
        const result = await openai.responses.create({
          model: config.models.diarization,
          stream: false,
          input: [
            {
              role: "system",
              content: [
                "You are a speaker-diarization assistant.",
                "You will receive a numbered, timestamped transcript from a user-research session between an Interviewer and a Participant.",
                "",
                "Rules:",
                '- There are exactly two speakers: "Interviewer" and "Participant".',
                "- The Interviewer asks questions, provides prompts, and guides the conversation.",
                "- The Participant provides answers, explanations, and narrates their work.",
                "- Use conversational turn-taking cues: a question followed by the answer typically indicates a speaker change.",
                `- Return exactly ${lines.length} entries in the "lines" array (one per input line), in the same order.`,
              ].join("\n"),
            },
            {
              role: "user",
              content: numberedLines,
            },
          ],
          text: {
            format: zodTextFormat(DiarizationSchema, "diarization"),
          },
        });
        return result;
      },
      {
        maxAttempts: 2,
        operationName: "diarize-transcript",
      },
    ),
  );

  const parsed = JSON.parse(response.output_text || "{}");
  const result = DiarizationSchema.safeParse(parsed);

  if (!result.success || result.data.lines.length !== lines.length) {
    logger.warn("Diarization output mismatch, returning original transcript", {
      expected: lines.length,
      got: result.success ? result.data.lines.length : 0,
    });
    return transcript;
  }

  // Merge speaker labels into the original transcript lines
  return lines
    .map((line, i) => {
      const speaker = result.data.lines[i].speaker;
      // Match "[MM:SS] text" or "[H:MM:SS] text" and inject the speaker label
      const match = line.match(/^(\[\d+(?::\d+)+\])\s*(.+)$/);
      if (match) {
        return `${match[1]} ${speaker}: ${match[2]}`;
      }
      return `${speaker}: ${line}`;
    })
    .join("\n");
}
