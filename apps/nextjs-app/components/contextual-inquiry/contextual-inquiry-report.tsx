"use client";

import { useState, useCallback, useEffect } from "react";
import { ChevronDown, ChevronUp, Clock, Play, Video } from "lucide-react";
import { useTranslations } from "next-intl";

import type {
  AffinityDiagram,
  ArtifactModel,
  CulturalModel,
  FlowModel,
  InterpretationNotes,
  PhysicalModel,
  SequenceModel,
} from "@/apps/shared/contextualInquirySchema";
import { TranslationWrapper } from "@/apps/nextjs-app/components/i18n/translation-wrapper";
import { MediaPlayer } from "@/apps/nextjs-app/app/[locale]/(auth)/analysis/[id]/media-player";
import { Button } from "@/apps/nextjs-app/components/ui/button";
import { AffinityDiagramBoard } from "./diagrams/affinity-diagram-board";
import { SequenceModelDiagram } from "./diagrams/sequence-model-diagram";
import { FlowModelDiagram } from "./diagrams/flow-model-diagram";
import { ArtifactModelDiagram } from "./diagrams/artifact-model-diagram";
import { CulturalModelDiagram } from "./diagrams/cultural-model-diagram";
import { PhysicalModelDiagram } from "./diagrams/physical-model-diagram";
import {
  cleanDisplayString,
  parseTimestampSeconds,
  type EvidenceSeekPayload,
} from "./evidence-chip";

export interface ContextualInquirySourceFile {
  id: string;
  originalName: string | null;
  fileType: string | null;
  identifier: string | null;
  transcript: string | null;
  mediaUrl: string | null;
}

export interface ContextualInquiryReportProps {
  summary: string;
  affinityDiagram: AffinityDiagram;
  sequenceModel: SequenceModel;
  flowModel: FlowModel;
  artifactModel: ArtifactModel;
  culturalModel: CulturalModel;
  physicalModel: PhysicalModel;
  interpretationNotes: InterpretationNotes;
  sourceFiles: ContextualInquirySourceFile[];
  keyframeUrlMap: Record<string, string>;
  studyLocale?: string;
}

const SECTION_IDS = [
  "summary",
  "affinity",
  "sequence",
  "flow",
  "artifacts",
  "culture",
  "environment",
  "sessions",
] as const;

type SectionId = (typeof SECTION_IDS)[number];

const CATEGORY_BADGE_STYLES: Record<string, string> = {
  breakdown:
    "bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300",
  workaround:
    "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
  artifact: "bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300",
  cultural:
    "bg-violet-100 text-violet-800 dark:bg-violet-950/60 dark:text-violet-300",
  environment:
    "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300",
  intent:
    "bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300",
  observation:
    "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
};

export function ContextualInquiryReport({
  summary,
  affinityDiagram,
  sequenceModel,
  flowModel,
  artifactModel,
  culturalModel,
  physicalModel,
  interpretationNotes,
  sourceFiles,
  keyframeUrlMap,
  studyLocale = "en",
}: ContextualInquiryReportProps) {
  const t = useTranslations("ContextualInquiryDetail");
  const [activeSection, setActiveSection] = useState<SectionId>("summary");
  // Map of fileId -> monotonic seek time (adds tiny sub-millisecond jitter so clicking the same timestamp twice still triggers seek)
  const [seekTargets, setSeekTargets] = useState<Record<string, number>>({});
  const [seekCounter, setSeekCounter] = useState(0);
  const [expandedTimelines, setExpandedTimelines] = useState<
    Record<string, boolean>
  >(() => {
    const initial: Record<string, boolean> = {};
    if (sourceFiles[0]) {
      initial[sourceFiles[0].id] = true;
    }
    return initial;
  });

  const videoFiles = sourceFiles.filter((f) => f.mediaUrl);

  // Highlight active section on scroll (position-based so arbitrarily tall sections
  // like Sequence and Sessions always highlight reliably)
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const ACTIVATION_OFFSET_PX = 120;
    let rafId: number | null = null;
    let scheduled = false;

    const updateActiveSection = () => {
      scheduled = false;
      rafId = null;

      const sections = SECTION_IDS.map((id) => ({
        id,
        el: document.getElementById(id),
      })).filter(
        (item): item is { id: SectionId; el: HTMLElement } => item.el !== null,
      );

      if (sections.length === 0) return;

      // If scrolled to the very bottom, activate the last section even if short
      const atBottom =
        window.innerHeight + window.scrollY >=
        document.documentElement.scrollHeight - 24;
      if (atBottom && window.scrollY > 0) {
        setActiveSection(sections[sections.length - 1].id);
        return;
      }

      let current: SectionId = sections[0].id;
      for (const { id, el } of sections) {
        if (el.getBoundingClientRect().top <= ACTIVATION_OFFSET_PX) {
          current = id;
        } else {
          break;
        }
      }
      setActiveSection(current);
    };

    const onScrollOrResize = () => {
      if (scheduled) return;
      scheduled = true;
      rafId = window.requestAnimationFrame(updateActiveSection);
    };

    updateActiveSection();
    window.addEventListener("scroll", onScrollOrResize, { passive: true });
    window.addEventListener("resize", onScrollOrResize, { passive: true });

    return () => {
      window.removeEventListener("scroll", onScrollOrResize);
      window.removeEventListener("resize", onScrollOrResize);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, []);

  const handleJump = useCallback((id: SectionId) => {
    setActiveSection(id);
    const el = document.getElementById(id);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, []);

  const handleSeekToEvidence = useCallback(
    (payload: EvidenceSeekPayload) => {
      // Match target video file by sourceFileId, then by participant identifier, then fall back to first video
      let targetFile = payload.sourceFileId
        ? videoFiles.find((f) => f.id === payload.sourceFileId)
        : undefined;

      if (!targetFile && payload.participant) {
        const lower = payload.participant.toLowerCase();
        targetFile = videoFiles.find(
          (f) =>
            (f.identifier || "").toLowerCase() === lower ||
            (f.originalName || "").toLowerCase().includes(lower),
        );
      }
      if (!targetFile) {
        targetFile = videoFiles[0];
      }

      if (!targetFile) return;

      const nextCounter = seekCounter + 1;
      setSeekCounter(nextCounter);
      setSeekTargets((prev) => ({
        ...prev,
        [targetFile!.id]: payload.timestampSeconds + nextCounter * 0.0001,
      }));
      setExpandedTimelines((prev) => ({ ...prev, [targetFile!.id]: true }));

      const cardEl =
        document.getElementById(`session-video-${targetFile.id}`) ||
        document.getElementById("sessions");
      if (cardEl) {
        cardEl.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    },
    [videoFiles, seekCounter],
  );

  const navItems: Array<{ id: SectionId; label: string }> = [
    { id: "summary", label: t("nav.summary") },
    { id: "affinity", label: t("nav.affinity") },
    { id: "sequence", label: t("nav.sequence") },
    { id: "flow", label: t("nav.flow") },
    { id: "artifacts", label: t("nav.artifacts") },
    { id: "culture", label: t("nav.culture") },
    { id: "environment", label: t("nav.environment") },
    { id: "sessions", label: t("nav.sessions") },
  ];

  return (
    <div className="flex flex-col gap-10">
      {/* Sticky Lightweight Section Jump Bar */}
      <nav
        aria-label={t("nav.ariaLabel")}
        className="sticky top-0 z-20 -mx-2 flex items-center gap-1 overflow-x-auto border-b border-zinc-200 bg-white/95 px-2 py-2.5 backdrop-blur-xs print:hidden dark:border-zinc-800 dark:bg-zinc-950/95"
        style={{ scrollbarWidth: "none" }}
      >
        {navItems.map((item) => {
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleJump(item.id)}
              className={`shrink-0 cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-colors ${
                isActive
                  ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                  : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      {/* 1. Executive Summary */}
      <section id="summary" className="scroll-mt-16">
        <h2 className="mb-3 text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          {t("sections.summaryTitle")}
        </h2>
        <div className="rounded-xl border border-zinc-200 bg-white p-6 text-sm leading-relaxed text-zinc-800 shadow-xs dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
          {summary ? (
            <div className="whitespace-pre-line">
              <TranslationWrapper text={summary} sourceLocale={studyLocale} />
            </div>
          ) : (
            <p className="text-zinc-500">{t("empty.summary")}</p>
          )}
        </div>
      </section>

      {/* 2. Affinity Diagram */}
      <section id="affinity" className="scroll-mt-16">
        <div className="mb-4">
          <h2 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            {t("sections.affinityTitle")}
          </h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            {t("sections.affinityDesc")}
          </p>
        </div>
        <AffinityDiagramBoard
          data={affinityDiagram}
          studyLocale={studyLocale}
          onSeek={videoFiles.length > 0 ? handleSeekToEvidence : undefined}
          emptyLabel={t("empty.affinity")}
        />
      </section>

      {/* 3. Sequence Model */}
      <section id="sequence" className="scroll-mt-16">
        <div className="mb-4">
          <h2 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            {t("sections.sequenceTitle")}
          </h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            {t("sections.sequenceDesc")}
          </p>
        </div>
        <SequenceModelDiagram
          data={sequenceModel}
          studyLocale={studyLocale}
          onSeek={videoFiles.length > 0 ? handleSeekToEvidence : undefined}
          emptyLabel={t("empty.sequence")}
        />
      </section>

      {/* 4. Flow Model */}
      <section id="flow" className="scroll-mt-16">
        <div className="mb-4">
          <h2 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            {t("sections.flowTitle")}
          </h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            {t("sections.flowDesc")}
          </p>
        </div>
        <FlowModelDiagram
          data={flowModel}
          studyLocale={studyLocale}
          onSeek={videoFiles.length > 0 ? handleSeekToEvidence : undefined}
          emptyLabel={t("empty.flow")}
        />
      </section>

      {/* 5. Artifact Model */}
      <section id="artifacts" className="scroll-mt-16">
        <div className="mb-4">
          <h2 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            {t("sections.artifactTitle")}
          </h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            {t("sections.artifactDesc")}
          </p>
        </div>
        <ArtifactModelDiagram
          data={artifactModel}
          keyframeUrlMap={keyframeUrlMap}
          studyLocale={studyLocale}
          onSeek={videoFiles.length > 0 ? handleSeekToEvidence : undefined}
          emptyLabel={t("empty.artifact")}
        />
      </section>

      {/* 6. Cultural Model */}
      <section id="culture" className="scroll-mt-16">
        <div className="mb-4">
          <h2 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            {t("sections.culturalTitle")}
          </h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            {t("sections.culturalDesc")}
          </p>
        </div>
        <CulturalModelDiagram
          data={culturalModel}
          studyLocale={studyLocale}
          onSeek={videoFiles.length > 0 ? handleSeekToEvidence : undefined}
          emptyLabel={t("empty.cultural")}
        />
      </section>

      {/* 7. Physical / Environment Model */}
      <section id="environment" className="scroll-mt-16">
        <div className="mb-4">
          <h2 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            {t("sections.physicalTitle")}
          </h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            {t("sections.physicalDesc")}
          </p>
        </div>
        <PhysicalModelDiagram
          data={physicalModel}
          studyLocale={studyLocale}
          onSeek={videoFiles.length > 0 ? handleSeekToEvidence : undefined}
          emptyLabel={t("empty.physical")}
        />
      </section>

      {/* 8. Sessions, Video Evidence & Interpretation Notes */}
      <section id="sessions" className="scroll-mt-16 pb-8">
        <div className="mb-4">
          <h2 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            {t("sections.sessionsTitle")}
          </h2>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            {t("sections.sessionsDesc")}
          </p>
        </div>

        {videoFiles.length === 0 && interpretationNotes.length === 0 ? (
          <div className="rounded-lg border border-dashed border-zinc-300 p-8 text-center text-sm text-zinc-500 dark:border-zinc-700">
            {t("empty.sessions")}
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            {(videoFiles.length > 0
              ? videoFiles.map((file, idx) => {
                  const matchedLog =
                    interpretationNotes.find((l) => l.fileId === file.id) ||
                    interpretationNotes.find(
                      (l) =>
                        file.originalName &&
                        l.fileName.toLowerCase() ===
                          file.originalName.toLowerCase(),
                    ) ||
                    interpretationNotes[idx];
                  return {
                    id: file.id,
                    fileName: file.originalName || `Session ${idx + 1}`,
                    participant:
                      file.identifier ||
                      matchedLog?.participant ||
                      `P${idx + 1}`,
                    mediaUrl: file.mediaUrl,
                    log: matchedLog || null,
                  };
                })
              : interpretationNotes.map((log, idx) => ({
                  id: log.fileId || `log-${idx}`,
                  fileName: log.fileName,
                  participant: log.participant || `P${idx + 1}`,
                  mediaUrl: null,
                  log,
                }))
            ).map((session) => {
              const isExpanded = !!expandedTimelines[session.id];
              const notes = session.log?.notes || [];

              return (
                <div
                  key={session.id}
                  id={`session-video-${session.id}`}
                  className="break-inside-avoid rounded-xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Video className="h-4 w-4 text-zinc-500" />
                      <span className="rounded-full bg-zinc-900 px-2.5 py-0.5 text-xs font-semibold text-white dark:bg-zinc-100 dark:text-zinc-900">
                        {session.participant}
                      </span>
                      <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {session.fileName}
                      </h3>
                    </div>
                    {notes.length > 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="print:hidden"
                        onClick={() =>
                          setExpandedTimelines((prev) => ({
                            ...prev,
                            [session.id]: !prev[session.id],
                          }))
                        }
                      >
                        <Clock className="mr-1.5 h-3.5 w-3.5" />
                        {isExpanded
                          ? t("hideTimeline", { count: notes.length })
                          : t("showTimeline", { count: notes.length })}
                        {isExpanded ? (
                          <ChevronUp className="ml-1 h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="ml-1 h-3.5 w-3.5" />
                        )}
                      </Button>
                    )}
                  </div>

                  {session.mediaUrl && (
                    <div className="print:hidden">
                      <MediaPlayer
                        src={session.mediaUrl}
                        fileType="VIDEO"
                        fileName={session.fileName}
                        seekTo={seekTargets[session.id] ?? null}
                      />
                    </div>
                  )}

                  {/* Chronological Interpretation Timeline */}
                  {isExpanded && notes.length > 0 && (
                    <div className="mt-4 border-t border-zinc-100 pt-4 dark:border-zinc-800">
                      <ol className="flex flex-col gap-3">
                        {notes.map((note, nIdx) => {
                          const sec =
                            note.timestampSeconds ??
                            parseTimestampSeconds(note.timestamp);
                          const frameUrl = note.keyframeKey
                            ? keyframeUrlMap[note.keyframeKey]
                            : undefined;
                          const badgeClass =
                            CATEGORY_BADGE_STYLES[note.category] ||
                            CATEGORY_BADGE_STYLES.observation;

                          const cleanSpeaker = cleanDisplayString(note.speaker);
                          const cleanSpoken = cleanDisplayString(
                            note.spokenSummary,
                          );
                          return (
                            <li
                              key={`${session.id}-note-${nIdx}`}
                              className="flex flex-col gap-3 rounded-lg border border-zinc-200/80 bg-zinc-50/60 p-3 text-xs sm:flex-row dark:border-zinc-800 dark:bg-zinc-950/60"
                            >
                              <div className="flex flex-1 flex-col gap-1.5">
                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={
                                      !session.mediaUrl || sec === null
                                    }
                                    onClick={() => {
                                      if (session.mediaUrl && sec !== null) {
                                        handleSeekToEvidence({
                                          sourceFileId: session.id,
                                          participant: session.participant,
                                          timestampSeconds: sec,
                                        });
                                      }
                                    }}
                                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium ${
                                      session.mediaUrl && sec !== null
                                        ? "cursor-pointer border-zinc-300 bg-white text-zinc-800 hover:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                                        : "border-zinc-200 bg-zinc-100 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900"
                                    }`}
                                  >
                                    {session.mediaUrl && sec !== null && (
                                      <Play className="h-2.5 w-2.5 fill-current" />
                                    )}
                                    {note.timestamp}
                                  </button>
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${badgeClass}`}
                                  >
                                    {note.category}
                                  </span>
                                  {cleanSpeaker && (
                                    <span className="text-[11px] font-medium text-zinc-500">
                                      {cleanSpeaker}
                                    </span>
                                  )}
                                </div>
                                <p className="leading-relaxed text-zinc-800 dark:text-zinc-200">
                                  <span className="font-semibold text-zinc-600 dark:text-zinc-400">
                                    Visual:{" "}
                                  </span>
                                  <TranslationWrapper
                                    text={note.visualObservation}
                                    sourceLocale={studyLocale}
                                    inline
                                  />
                                </p>
                                {cleanSpoken && (
                                  <p className="leading-relaxed text-zinc-600 dark:text-zinc-400">
                                    <span className="font-semibold text-zinc-500">
                                      Spoken:{" "}
                                    </span>
                                    <TranslationWrapper
                                      text={cleanSpoken}
                                      sourceLocale={studyLocale}
                                      inline
                                    />
                                  </p>
                                )}
                              </div>
                              {frameUrl && (
                                <div className="h-20 w-36 shrink-0 overflow-hidden rounded border border-zinc-200 bg-zinc-950 dark:border-zinc-800">
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={frameUrl}
                                    alt={`Frame at ${note.timestamp}`}
                                    className="h-full w-full object-cover"
                                    loading="lazy"
                                  />
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ol>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
