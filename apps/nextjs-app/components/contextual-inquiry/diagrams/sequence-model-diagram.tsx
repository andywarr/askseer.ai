"use client";

import { AlertTriangle, CornerDownRight, Flag, Target } from "lucide-react";
import type { SequenceModel } from "@/apps/shared/contextualInquirySchema";
import { TranslationWrapper } from "@/apps/nextjs-app/components/i18n/translation-wrapper";
import {
  EvidenceChipList,
  type EvidenceSeekPayload,
} from "../evidence-chip";

interface SequenceModelDiagramProps {
  data: SequenceModel;
  studyLocale?: string;
  onSeek?: (payload: EvidenceSeekPayload) => void;
  emptyLabel?: string;
}

export function SequenceModelDiagram({
  data,
  studyLocale = "en",
  onSeek,
  emptyLabel = "No task sequences were observed.",
}: SequenceModelDiagramProps) {
  const sequences = data?.sequences || [];

  if (sequences.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-zinc-300 p-8 text-center text-sm text-zinc-500 dark:border-zinc-700">
        {emptyLabel}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {sequences.map((seq, sIdx) => (
        <div
          key={seq.id || `seq-${sIdx}`}
          className="break-inside-avoid rounded-xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900"
        >
          {/* Sequence Header */}
          <div className="mb-4 flex flex-col gap-2 border-b border-zinc-100 pb-4 dark:border-zinc-800">
            <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              <TranslationWrapper
                text={seq.title}
                sourceLocale={studyLocale}
                inline
              />
            </h3>
            <div className="flex flex-wrap gap-3 text-xs">
              <div className="inline-flex items-center gap-1.5 rounded-md bg-indigo-50 px-2.5 py-1 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
                <Flag className="h-3.5 w-3.5 shrink-0" />
                <span className="font-semibold">Trigger:</span>
                <span>
                  <TranslationWrapper
                    text={seq.trigger}
                    sourceLocale={studyLocale}
                    inline
                  />
                </span>
              </div>
              <div className="inline-flex items-center gap-1.5 rounded-md bg-emerald-50 px-2.5 py-1 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200">
                <Target className="h-3.5 w-3.5 shrink-0" />
                <span className="font-semibold">Intent:</span>
                <span>
                  <TranslationWrapper
                    text={seq.intent}
                    sourceLocale={studyLocale}
                    inline
                  />
                </span>
              </div>
            </div>
          </div>

          {/* Connected Step Nodes */}
          <ol className="relative flex flex-col">
            {(seq.steps || []).map((step, idx) => {
              const hasBreakdowns = (step.breakdowns || []).length > 0;
              const isLast = idx === seq.steps.length - 1;

              return (
                <li
                  key={step.id || `step-${sIdx}-${idx}`}
                  className="relative flex gap-4 pb-5 last:pb-0"
                >
                  {/* Vertical SVG Connector Line & Step Badge */}
                  <div className="flex flex-col items-center">
                    <div
                      className={`z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-bold ${
                        hasBreakdowns
                          ? "border-red-400 bg-red-50 text-red-700 dark:border-red-700 dark:bg-red-950 dark:text-red-300"
                          : step.isWorkaround
                            ? "border-amber-400 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-300"
                            : "border-zinc-300 bg-zinc-100 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                      }`}
                    >
                      {idx + 1}
                    </div>
                    {!isLast && (
                      <svg
                        aria-hidden="true"
                        width="16"
                        height="100%"
                        className="my-1 min-h-6 flex-1 text-zinc-300 dark:text-zinc-700"
                        preserveAspectRatio="none"
                      >
                        <line
                          x1="8"
                          y1="0"
                          x2="8"
                          y2="100%"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeDasharray={step.isWorkaround ? "4 3" : undefined}
                        />
                      </svg>
                    )}
                  </div>

                  {/* Step Body */}
                  <div
                    className={`flex-1 rounded-lg border p-3.5 ${
                      hasBreakdowns
                        ? "border-red-200 bg-red-50/30 dark:border-red-900/60 dark:bg-red-950/20"
                        : step.isWorkaround
                          ? "border-dashed border-amber-300 bg-amber-50/40 dark:border-amber-800 dark:bg-amber-950/20"
                          : "border-zinc-200 bg-zinc-50/60 dark:border-zinc-800 dark:bg-zinc-950/50"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        <TranslationWrapper
                          text={step.action}
                          sourceLocale={studyLocale}
                          inline
                        />
                      </p>
                      <div className="flex items-center gap-1.5">
                        {step.isWorkaround && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-950/70 dark:text-amber-300">
                            <CornerDownRight className="h-3 w-3" />
                            Workaround
                          </span>
                        )}
                        {hasBreakdowns && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700 dark:bg-red-950/70 dark:text-red-300">
                            <AlertTriangle className="h-3 w-3" />
                            Breakdown
                          </span>
                        )}
                      </div>
                    </div>

                    {step.intent && (
                      <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                        <span className="font-medium text-zinc-700 dark:text-zinc-300">
                          Intent:{" "}
                        </span>
                        <TranslationWrapper
                          text={step.intent}
                          sourceLocale={studyLocale}
                          inline
                        />
                      </p>
                    )}

                    {/* Breakdown Callouts */}
                    {hasBreakdowns && (
                      <div className="mt-2.5 flex flex-col gap-1 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-900/70 dark:bg-red-950/50 dark:text-red-200">
                        {step.breakdowns.map((bd, bIdx) => (
                          <div key={bIdx} className="flex items-start gap-1.5">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" />
                            <span>
                              <TranslationWrapper
                                text={bd}
                                sourceLocale={studyLocale}
                                inline
                              />
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    <EvidenceChipList
                      evidence={step.evidence}
                      onSeek={onSeek}
                      className="mt-2.5"
                    />
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      ))}
    </div>
  );
}
