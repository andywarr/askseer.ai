"use client";

import { Play } from "lucide-react";
import type { EvidenceRef } from "@/apps/shared/contextualInquirySchema";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/apps/nextjs-app/components/ui/tooltip";

const SENTINEL_STRING_PATTERN =
  /^(?:\.?dummy|null|undefined|none|n\/?a|tbd|[-–—]+)$/i;

/**
 * Clean optional display strings defensively so legacy or model-emitted
 * placeholder tokens (e.g. `".dummy"`, `"null"`, `"N/A"`) never appear in the UI.
 */
export function cleanDisplayString(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || SENTINEL_STRING_PATTERN.test(trimmed)) return null;
  return trimmed;
}

/**
 * Parse a timestamp string like "00:04:12", "04:12", or "125" into seconds.
 */
export function parseTimestampSeconds(
  timestamp: string | null | undefined,
): number | null {
  const cleanedRaw = cleanDisplayString(timestamp);
  if (!cleanedRaw) return null;
  const cleaned = cleanedRaw.replace(/^\[|\]$/g, "").trim();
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

export interface EvidenceSeekPayload {
  sourceFileId?: string | null;
  participant?: string | null;
  timestampSeconds: number;
}

interface EvidenceChipProps {
  evidence: EvidenceRef;
  onSeek?: (payload: EvidenceSeekPayload) => void;
}

export function EvidenceChip({ evidence, onSeek }: EvidenceChipProps) {
  const participant = cleanDisplayString(evidence.participant);
  const timestamp = cleanDisplayString(evidence.timestamp);
  const quote = cleanDisplayString(evidence.quote);
  const seconds = parseTimestampSeconds(timestamp);
  const labelParts = [participant, seconds !== null ? timestamp : null].filter(
    Boolean,
  );
  if (labelParts.length === 0) return null;

  const clickable = Boolean(onSeek && seconds !== null);

  const chip = (
    <button
      type="button"
      disabled={!clickable}
      onClick={() => {
        if (clickable && onSeek && seconds !== null) {
          onSeek({
            sourceFileId: evidence.sourceFileId,
            participant,
            timestampSeconds: seconds,
          });
        }
      }}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums transition-colors ${
        clickable
          ? "cursor-pointer border-zinc-200 bg-zinc-50 text-zinc-700 hover:border-zinc-400 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:border-zinc-500"
          : "cursor-default border-zinc-200 bg-zinc-50/70 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400"
      }`}
    >
      {clickable && <Play className="h-2.5 w-2.5 fill-current" />}
      <span>{labelParts.join(" · ")}</span>
    </button>
  );

  if (quote) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>{chip}</TooltipTrigger>
        <TooltipContent className="max-w-xs text-xs">
          <p className="italic">&ldquo;{quote}&rdquo;</p>
        </TooltipContent>
      </Tooltip>
    );
  }

  return chip;
}

export function EvidenceChipList({
  evidence,
  onSeek,
  className = "",
}: {
  evidence?: EvidenceRef[] | null;
  onSeek?: (payload: EvidenceSeekPayload) => void;
  className?: string;
}) {
  if (!evidence || evidence.length === 0) return null;
  const visible = evidence.filter(
    (e) =>
      cleanDisplayString(e.participant) ||
      parseTimestampSeconds(e.timestamp) !== null,
  );
  if (visible.length === 0) return null;

  return (
    <div className={`flex flex-wrap items-center gap-1.5 ${className}`}>
      {visible.map((ev, idx) => (
        <EvidenceChip
          key={`${ev.sourceFileId || ev.participant || "ev"}-${ev.timestamp || idx}-${idx}`}
          evidence={ev}
          onSeek={onSeek}
        />
      ))}
    </div>
  );
}
