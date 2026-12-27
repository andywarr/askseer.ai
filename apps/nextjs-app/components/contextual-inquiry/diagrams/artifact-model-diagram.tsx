"use client";

import { AlertTriangle, CornerDownRight, FileText, Monitor } from "lucide-react";
import type { ArtifactModel } from "@/apps/shared/contextualInquirySchema";
import { TranslationWrapper } from "@/apps/nextjs-app/components/i18n/translation-wrapper";
import {
  EvidenceChipList,
  type EvidenceSeekPayload,
} from "../evidence-chip";

interface ArtifactModelDiagramProps {
  data: ArtifactModel;
  /** Map from S3 keyframeKey -> presigned URL */
  keyframeUrlMap?: Record<string, string>;
  studyLocale?: string;
  onSeek?: (payload: EvidenceSeekPayload) => void;
  emptyLabel?: string;
}

export function ArtifactModelDiagram({
  data,
  keyframeUrlMap = {},
  studyLocale = "en",
  onSeek,
  emptyLabel = "No digital or physical artifacts were observed.",
}: ArtifactModelDiagramProps) {
  const artifacts = data?.artifacts || [];

  if (artifacts.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-zinc-300 p-8 text-center text-sm text-zinc-500 dark:border-zinc-700">
        {emptyLabel}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      {artifacts.map((art, idx) => {
        const imageUrl = art.keyframeKey
          ? keyframeUrlMap[art.keyframeKey]
          : undefined;
        const isDigital = art.artifactType === "digital";

        return (
          <div
            key={art.id || `art-${idx}`}
            className="flex break-inside-avoid flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-xs dark:border-zinc-800 dark:bg-zinc-900"
          >
            {/* Optional Video Keyframe Still */}
            {imageUrl && (
              <div className="relative aspect-video w-full overflow-hidden border-b border-zinc-200 bg-zinc-950 dark:border-zinc-800">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={imageUrl}
                  alt={`Captured frame showing ${art.name}`}
                  className="h-full w-full object-contain"
                  loading="lazy"
                />
              </div>
            )}

            <div className="flex flex-1 flex-col gap-3 p-4">
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  <TranslationWrapper
                    text={art.name}
                    sourceLocale={studyLocale}
                    inline
                  />
                </h3>
                <span
                  className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase ${
                    isDigital
                      ? "bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300"
                      : "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                  }`}
                >
                  {isDigital ? (
                    <Monitor className="h-3 w-3" />
                  ) : (
                    <FileText className="h-3 w-3" />
                  )}
                  {art.artifactType}
                </span>
              </div>

              <dl className="grid grid-cols-1 gap-2 text-xs text-zinc-700 dark:text-zinc-300">
                <div className="rounded-md bg-zinc-50 p-2.5 dark:bg-zinc-950/60">
                  <dt className="font-semibold text-zinc-500 uppercase dark:text-zinc-400">
                    Purpose
                  </dt>
                  <dd className="mt-0.5 leading-relaxed">
                    <TranslationWrapper
                      text={art.purpose}
                      sourceLocale={studyLocale}
                      inline
                    />
                  </dd>
                </div>
                <div className="rounded-md bg-zinc-50 p-2.5 dark:bg-zinc-950/60">
                  <dt className="font-semibold text-zinc-500 uppercase dark:text-zinc-400">
                    Structure &amp; Layout
                  </dt>
                  <dd className="mt-0.5 leading-relaxed">
                    <TranslationWrapper
                      text={art.structure}
                      sourceLocale={studyLocale}
                      inline
                    />
                  </dd>
                </div>
                <div className="rounded-md bg-zinc-50 p-2.5 dark:bg-zinc-950/60">
                  <dt className="font-semibold text-zinc-500 uppercase dark:text-zinc-400">
                    How Used in Practice
                  </dt>
                  <dd className="mt-0.5 leading-relaxed">
                    <TranslationWrapper
                      text={art.howUsed}
                      sourceLocale={studyLocale}
                      inline
                    />
                  </dd>
                </div>
              </dl>

              {(art.breakdowns || []).length > 0 && (
                <div className="rounded-md border border-red-200 bg-red-50/70 p-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
                  <p className="mb-1 flex items-center gap-1 font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    Breakdowns
                  </p>
                  <ul className="list-disc space-y-1 pl-4">
                    {art.breakdowns.map((bd, bIdx) => (
                      <li key={bIdx}>
                        <TranslationWrapper
                          text={bd}
                          sourceLocale={studyLocale}
                          inline
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {(art.workarounds || []).length > 0 && (
                <div className="rounded-md border border-amber-200 bg-amber-50/70 p-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                  <p className="mb-1 flex items-center gap-1 font-semibold">
                    <CornerDownRight className="h-3.5 w-3.5" />
                    Workarounds
                  </p>
                  <ul className="list-disc space-y-1 pl-4">
                    {art.workarounds.map((wk, wIdx) => (
                      <li key={wIdx}>
                        <TranslationWrapper
                          text={wk}
                          sourceLocale={studyLocale}
                          inline
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <EvidenceChipList
                evidence={art.evidence}
                onSeek={onSeek}
                className="mt-auto pt-1"
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
