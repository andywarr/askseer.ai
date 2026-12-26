// Next imports
import { notFound } from "next/navigation";
import Link from "next/link";
import Image from "next/image";

// Lib function imports
import { getStudyByShareToken } from "@/apps/nextjs-app/lib/db/data";
import { getPublicPresignedUrl } from "@/apps/nextjs-app/lib/actions/s3-actions";
import { logger } from "@/apps/shared/logger";
import { StudyType } from "@prisma/client";

// Components imports
import { SharedHeuristicEvaluation } from "@/apps/nextjs-app/app/[locale]/(no-auth)/shared/[token]/shared-heuristic-evaluation";
import { SharedCognitiveWalkthrough } from "@/apps/nextjs-app/app/[locale]/(no-auth)/shared/[token]/shared-cognitive-walkthrough";
import { SharedPersonaView } from "@/apps/nextjs-app/app/[locale]/(no-auth)/shared/[token]/shared-persona-view";
import { SharedAnalysisInsightsClient } from "@/apps/nextjs-app/app/[locale]/(no-auth)/shared/[token]/shared-analysis-insights-client";
import { SharedTakeaways } from "@/apps/nextjs-app/app/[locale]/(no-auth)/shared/[token]/shared-takeaways";
import { ContextualInquiryReport } from "@/apps/nextjs-app/components/contextual-inquiry/contextual-inquiry-report";
import {
  AffinityDiagramSchema,
  ArtifactModelSchema,
  CulturalModelSchema,
  FlowModelSchema,
  InterpretationNotesSchema,
  PhysicalModelSchema,
  SequenceModelSchema,
} from "@/apps/shared/contextualInquirySchema";
import Gallery from "@/apps/nextjs-app/components/study/gallery";
import { TranslationProvider } from "@/apps/nextjs-app/components/i18n/translation-context";
import { GlobalTranslateButton } from "@/apps/nextjs-app/components/i18n/global-translate-button";
import { TranslationWrapper } from "@/apps/nextjs-app/components/i18n/translation-wrapper";

// UI component imports
import { Button } from "@/apps/nextjs-app/components/ui/button";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/apps/nextjs-app/components/ui/avatar";
import { Music, Video, FileText } from "lucide-react";

function FileIcon({ fileType }: { fileType: string | null }) {
  const type = (fileType || "").toUpperCase();
  const className = "h-5 w-5 text-zinc-400";
  switch (type) {
    case "AUDIO":
      return <Music className={className} />;
    case "VIDEO":
      return <Video className={className} />;
    default:
      return <FileText className={className} />;
  }
}

import { getTranslations } from "next-intl/server";

export async function generateMetadata(props: {
  params: Promise<{ token: string; locale: string }>;
}) {
  const { locale } = await props.params;
  const tShared = await getTranslations({ locale, namespace: "SharedStudy" });
  return {
    title: `${tShared("sharedStudy")} | Seer`,
    description: tShared("ctaDesc"),
  };
}

export default async function SharedStudyPage(props: {
  params: Promise<{ token: string; locale: string }>;
}) {
  const { token, locale } = await props.params;
  const tShared = await getTranslations({ locale, namespace: "SharedStudy" });
  const tMeta = await getTranslations({ locale, namespace: "StudyMetadata" });

  const study = await getStudyByShareToken(token);

  if (!study) {
    logger.info("Shared study not found or not public", { token });
    notFound();
  }

  logger.info("Shared study page rendered", {
    studyId: study.id,
    studyType: study.type,
  });

  // Get presigned URLs for the study files (using public function since study is already verified as public)
  const presignedUrls = await Promise.all(
    study.files.map(async (file: any) => {
      if (!file.key) return "";
      const result = await getPublicPresignedUrl(file.key);
      return result.success && result.data ? result.data : "";
    }),
  );

  // Get persona photo URL if linked
  let personaName: string | null = null;
  let personaDescription: string | null = null;
  let personaPhotoUrl: string | null = null;
  let personaInitials: string = "?";

  // Check for linked persona in heuristic evaluation or cognitive walkthrough
  const linkedPersona =
    (study as any)?.heuristicEvaluation?.persona ||
    (study as any)?.cognitiveWalkthrough?.persona;

  if (linkedPersona?.name) {
    personaName = linkedPersona.name;
    personaDescription = linkedPersona.description ?? null;
    const parts = String(personaName).trim().split(/\s+/);
    personaInitials =
      parts
        .slice(0, 2)
        .map((p) => p[0]?.toUpperCase())
        .join("") || "?";

    // Get photo URL if available
    if (linkedPersona.photoFile?.key) {
      try {
        const result = await getPublicPresignedUrl(linkedPersona.photoFile.key);
        personaPhotoUrl = result.success && result.data ? result.data : null;
      } catch (e) {
        logger.warn("Failed to get persona photo URL", { error: e });
      }
    }
  }

  const formatDateTime = (value: string | Date) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
    }).format(new Date(value));

  const createdAtFormatted = formatDateTime(study.createdAt);
  const updatedAtFormatted = formatDateTime(study.updatedAt);

  // Get display names for metadata (just names for public sharing, no emails/avatars)
  const createdByName = study.createdByUser?.name || tMeta("unknown");
  const lastModifiedByName =
    (study as any).lastModifiedByUser?.name ||
    study.createdByUser?.name ||
    tMeta("unknown");

  const getStudyTypeLabel = (type: StudyType): string => {
    switch (type) {
      case StudyType.COGNITIVE_WALKTHROUGH:
        return tShared("typeLabel.walkthrough");
      case StudyType.HEURISTIC_EVALUATION:
        return tShared("typeLabel.evaluation");
      case StudyType.PERSONA:
        return tShared("typeLabel.persona");
      case StudyType.QUAL_ANALYSIS:
        return tShared("typeLabel.analysis");
      case StudyType.CONTEXTUAL_INQUIRY:
        return tShared("typeLabel.inquiry");
      default:
        return tShared("typeLabel.study");
    }
  };

  // Handle persona type differently
  if (study.type === StudyType.PERSONA && study.persona) {
    return (
      <TranslationProvider studyId={study.id}>
        <div className="min-h-screen bg-white dark:bg-zinc-950">
          {/* Header */}
          <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
            <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-4 sm:px-6 lg:px-8">
              <Link href="/" className="flex items-center gap-2">
                <Image
                  alt="logo"
                  className="h-8 w-8"
                  src="/logo.svg"
                  width={32}
                  height={32}
                />
                <h1 className="scroll-m-20 text-4xl font-extrabold tracking-tight text-black md:text-5xl dark:text-white">
                  Seer
                </h1>
              </Link>
              <div className="flex items-center gap-4">
                <GlobalTranslateButton studyLocale={study.locale || "en"} />
                <Button asChild variant="default" size="sm">
                  <Link href="/signin">{tShared("signin")}</Link>
                </Button>
              </div>
            </div>
          </header>

          {/* Persona content */}
          <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
            <SharedPersonaView
              study={study}
              presignedUrls={presignedUrls}
              shareToken={token}
              locale={locale}
            />
          </main>

          {/* Footer CTA */}
          <footer className="border-t border-zinc-200 bg-white py-8 dark:border-zinc-800 dark:bg-zinc-900">
            <div className="mx-auto max-w-7xl px-4 text-center sm:px-6 lg:px-8">
              <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
                {tShared("wantUncoverInsights")}
              </h2>
              <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
                {tShared("ctaDesc")}
              </p>
              <Button asChild className="mt-4">
                <Link href="/signin">{tShared("getStartedFree")}</Link>
              </Button>
            </div>
          </footer>
        </div>
      </TranslationProvider>
    );
  }

  // Pre-sign extracted keyframes for shared Contextual Inquiry reports
  const ciKeyframeUrlMap: Record<string, string> = {};
  if (
    study.type === StudyType.CONTEXTUAL_INQUIRY &&
    (study as any).contextualInquiry
  ) {
    const ciData = (study as any).contextualInquiry;
    const kfKeys = new Set<string>();
    const parsedArt = ArtifactModelSchema.safeParse(ciData.artifactModel);
    if (parsedArt.success) {
      for (const a of parsedArt.data.artifacts) {
        if (a.keyframeKey) kfKeys.add(a.keyframeKey);
      }
    }
    const parsedNotes = InterpretationNotesSchema.safeParse(
      ciData.interpretationNotes,
    );
    if (parsedNotes.success) {
      for (const log of parsedNotes.data) {
        for (const n of log.notes) {
          if (n.keyframeKey) kfKeys.add(n.keyframeKey);
        }
      }
    }
    const kfList = Array.from(kfKeys);
    const kfUrls = await Promise.all(
      kfList.map(async (key) => {
        const res = await getPublicPresignedUrl(key);
        return res.success && res.data ? res.data : "";
      }),
    );
    kfList.forEach((key, idx) => {
      if (kfUrls[idx]) ciKeyframeUrlMap[key] = kfUrls[idx];
    });
  }

  return (
    <TranslationProvider studyId={study.id}>
      <div className="min-h-screen bg-white dark:bg-zinc-950">
      {/* Header */}
      <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 py-4 sm:px-6 lg:px-8">
          <Link href="/" className="flex items-center gap-2">
            <Image
              alt="logo"
              className="h-8 w-8"
              src="/logo.svg"
              width={32}
              height={32}
            />
            <h1 className="scroll-m-20 text-4xl font-extrabold tracking-tight text-black md:text-5xl dark:text-white">
              Seer
            </h1>
          </Link>
          <Button asChild variant="default" size="sm">
            <Link href="/signin">{tShared("signin")}</Link>
          </Button>
        </div>
      </header>

      {/* Main content */}
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <div>
          {/* Title section matching auth pages */}
          <div className="mb-4 flex items-start justify-between">
            <div className="flex grow flex-col">
              <small className="text-sm leading-none font-bold text-zinc-500 uppercase">
                {getStudyTypeLabel(study.type)}
              </small>
              <h1 className="text-2xl font-bold tracking-tight text-zinc-900 sm:text-3xl dark:text-zinc-100">
                {study.name || tShared("untitled")}
              </h1>
            </div>
            <div className="ml-4 flex items-center gap-1 print:hidden">
              <GlobalTranslateButton studyLocale={study.locale || "en"} />
            </div>
          </div>

          {/* Study details box */}
          {study.type === StudyType.QUAL_ANALYSIS ||
          study.type === StudyType.CONTEXTUAL_INQUIRY ? (
            <div className="mb-8 min-w-0 overflow-hidden rounded-lg bg-gray-100 p-6 text-sm dark:bg-zinc-800">
              {((study as any).qualitativeAnalysis?.goal ||
                (study as any).qualitativeAnalysis?.inferredGoal ||
                (study as any).contextualInquiry?.goal ||
                (study as any).contextualInquiry?.inferredGoal) && (
                <div className="mb-4">
                  <p className="leading-5 font-semibold tracking-tight">
                    {tMeta("researchGoal")}
                  </p>
                  <p className="leading-5">
                    <TranslationWrapper
                      text={
                        (study as any).qualitativeAnalysis?.goal ||
                        (study as any).qualitativeAnalysis?.inferredGoal ||
                        (study as any).contextualInquiry?.goal ||
                        (study as any).contextualInquiry?.inferredGoal
                      }
                      sourceLocale={study.locale || "en"}
                      inline
                    />
                  </p>
                </div>
              )}

              {study.files && study.files.length > 0 && (
                <div
                  className="mb-4 flex gap-3 overflow-x-auto pb-2"
                  style={{ scrollbarWidth: "none" }}
                >
                  {study.files.map((file: any, index: number) => {
                    const url = presignedUrls[index];
                    return (
                      <a
                        key={file.id}
                        href={url || "#"}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex shrink-0 items-center gap-2 rounded-md border border-zinc-200 bg-white px-3 py-2 transition-colors hover:border-zinc-400 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:border-zinc-500 dark:hover:bg-zinc-800"
                      >
                        <FileIcon fileType={file.fileType || null} />
                        <span className="max-w-40 truncate text-xs text-zinc-600 dark:text-zinc-400">
                          {file.originalName || tShared("untitled")}
                        </span>
                      </a>
                    );
                  })}
                </div>
              )}

              {/* Metadata */}
              <div className="grid gap-4 text-sm text-zinc-600 sm:grid-cols-4 dark:text-zinc-400">
                <div>
                  <p className="font-semibold text-zinc-700 dark:text-zinc-300">
                    {tMeta("createdBy")}
                  </p>
                  <p>{createdByName}</p>
                </div>
                <div>
                  <p className="font-semibold text-zinc-700 dark:text-zinc-300">
                    {tMeta("createdOn")}
                  </p>
                  <p>{createdAtFormatted}</p>
                </div>
                <div>
                  <p className="font-semibold text-zinc-700 dark:text-zinc-300">
                    {tMeta("modifiedBy")}
                  </p>
                  <p>{lastModifiedByName}</p>
                </div>
                <div>
                  <p className="font-semibold text-zinc-700 dark:text-zinc-300">
                    {tMeta("lastModified")}
                  </p>
                  <p>{updatedAtFormatted}</p>
                </div>
              </div>
            </div>
          ) : (
            <div className="mb-8 min-w-0 overflow-hidden rounded-lg bg-gray-100 p-6 text-sm dark:bg-zinc-800">
              <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
                {/* Goal */}
                <div>
                  <p className="leading-5 font-semibold tracking-tight">
                    {study.type === StudyType.QUAL_ANALYSIS
                      ? tMeta("researchGoal")
                      : tMeta("userGoal")}
                  </p>
                  <p className="leading-5">
                    {study.heuristicEvaluation?.goal ||
                      study.cognitiveWalkthrough?.goal ||
                      (study as any).qualitativeAnalysis?.goal ||
                      (study as any).qualitativeAnalysis?.inferredGoal ||
                      tMeta("notDefined")}
                  </p>
                </div>

                {/* Target user */}
                <div>
                  <p className="leading-5 font-semibold tracking-tight">
                    {tMeta("targetUser")}
                  </p>
                  {linkedPersona ? (
                    <div className="mt-1 flex items-center gap-3">
                      <Avatar className="h-10 w-10">
                        {personaPhotoUrl ? (
                          <AvatarImage
                            src={personaPhotoUrl}
                            alt={personaName ?? "Persona"}
                          />
                        ) : (
                          <AvatarFallback>{personaInitials}</AvatarFallback>
                        )}
                      </Avatar>
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate leading-5 font-medium">
                          {personaName ?? tMeta("unnamedPersona")}
                        </span>
                        <span className="truncate leading-5 text-zinc-600">
                          {personaDescription ?? tMeta("noDescription")}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <p className="leading-5">
                      {study.heuristicEvaluation?.user ||
                        study.cognitiveWalkthrough?.user ||
                        tMeta("notDefined")}
                    </p>
                  )}
                </div>

                {/* Heuristics (for evaluation) */}
                {study.type === StudyType.HEURISTIC_EVALUATION &&
                  study.heuristicEvaluation && (
                    <div>
                      <p className="leading-5 font-semibold tracking-tight">
                        {tMeta("heuristics")}
                      </p>
                      <p className="leading-5">
                        {study.heuristicEvaluation.heuristicFamily?.name ||
                          tMeta("unknown")}
                      </p>
                    </div>
                  )}

                {/* Context */}
                {(study.heuristicEvaluation?.context ||
                  study.cognitiveWalkthrough?.context ||
                  (study as any).qualitativeAnalysis?.context) && (
                  <div className="sm:col-span-2 lg:col-span-3">
                    <p className="leading-5 font-semibold tracking-tight">
                      {tMeta("additionalContext")}
                    </p>
                    <p className="leading-5">
                      {study.heuristicEvaluation?.context ||
                        study.cognitiveWalkthrough?.context ||
                        (study as any).qualitativeAnalysis?.context}
                    </p>
                  </div>
                )}
              </div>

              {/* Gallery */}
              {presignedUrls.length > 0 && (
                <div>
                  <Gallery presignedUrls={presignedUrls} />
                </div>
              )}

              {/* Metadata */}
              <div className="mt-6 grid gap-4 text-sm text-zinc-600 sm:grid-cols-4 dark:text-zinc-400">
                <div>
                  <p className="font-semibold text-zinc-700 dark:text-zinc-300">
                    {tMeta("createdBy")}
                  </p>
                  <p>{createdByName}</p>
                </div>
                <div>
                  <p className="font-semibold text-zinc-700 dark:text-zinc-300">
                    {tMeta("createdOn")}
                  </p>
                  <p>{createdAtFormatted}</p>
                </div>
                <div>
                  <p className="font-semibold text-zinc-700 dark:text-zinc-300">
                    {tMeta("modifiedBy")}
                  </p>
                  <p>{lastModifiedByName}</p>
                </div>
                <div>
                  <p className="font-semibold text-zinc-700 dark:text-zinc-300">
                    {tMeta("lastModified")}
                  </p>
                  <p>{updatedAtFormatted}</p>
                </div>
              </div>
            </div>
          )}

          {/* Key Takeaways */}
          {(study as any).tldrStatus === "COMPLETED" &&
            (study as any).takeaways?.length > 0 && (
              <SharedTakeaways
                takeaways={(study as any).takeaways}
                studyLocale={study.locale || "en"}
              />
            )}

          {/* Study Results */}
          {study.type === StudyType.HEURISTIC_EVALUATION &&
            study.heuristicEvaluation && (
              <SharedHeuristicEvaluation
                evaluation={study.heuristicEvaluation}
                presignedUrls={presignedUrls}
                files={study.files}
                studyLocale={study.locale || "en"}
              />
            )}

          {study.type === StudyType.COGNITIVE_WALKTHROUGH &&
            study.cognitiveWalkthrough && (
              <SharedCognitiveWalkthrough
                walkthrough={study.cognitiveWalkthrough}
                presignedUrls={presignedUrls}
                files={study.files}
                studyLocale={study.locale || "en"}
              />
            )}

          {study.type === StudyType.QUAL_ANALYSIS &&
            (study as any).qualitativeAnalysis && (
              <SharedAnalysisInsightsClient
                summary={(study as any).qualitativeAnalysis.summary}
                summarySource={(study as any).qualitativeAnalysis.summarySource}
                insights={(study as any).qualitativeAnalysis.insights || []}
                studyId={study.id}
                qualitativeAnalysisId={(study as any).qualitativeAnalysis.id}
                studyLocale={study.locale || "en"}
                sourceFiles={study.files.map((file: any, index: number) => ({
                  id: file.id,
                  originalName: file.originalName,
                  fileType: file.fileType,
                  transcript: file.transcript,
                  identifier: file.identifier,
                  mediaUrl: presignedUrls[index] || null,
                }))}
              />
            )}

          {study.type === StudyType.CONTEXTUAL_INQUIRY &&
            (study as any).contextualInquiry && (() => {
              const ci = (study as any).contextualInquiry;
              const affinity = AffinityDiagramSchema.safeParse(ci.affinityDiagram);
              const sequence = SequenceModelSchema.safeParse(ci.sequenceModel);
              const flow = FlowModelSchema.safeParse(ci.flowModel);
              const artifact = ArtifactModelSchema.safeParse(ci.artifactModel);
              const cultural = CulturalModelSchema.safeParse(ci.culturalModel);
              const physical = PhysicalModelSchema.safeParse(ci.physicalModel);
              const notes = InterpretationNotesSchema.safeParse(ci.interpretationNotes);
              return (
                <ContextualInquiryReport
                  summary={ci.summary || ""}
                  affinityDiagram={affinity.success ? affinity.data : { themes: [] }}
                  sequenceModel={sequence.success ? sequence.data : { sequences: [] }}
                  flowModel={
                    flow.success
                      ? flow.data
                      : { primaryActor: "", actors: [], flows: [], breakdowns: [] }
                  }
                  artifactModel={artifact.success ? artifact.data : { artifacts: [] }}
                  culturalModel={
                    cultural.success
                      ? cultural.data
                      : { coreRole: "", influencers: [], pressures: [], norms: [] }
                  }
                  physicalModel={
                    physical.success
                      ? physical.data
                      : {
                          environmentType: "digital",
                          summary: "",
                          zones: [],
                          movementPaths: [],
                          interruptions: [],
                          evidence: [],
                        }
                  }
                  interpretationNotes={notes.success ? notes.data : []}
                  keyframeUrlMap={ciKeyframeUrlMap}
                  studyLocale={study.locale || "en"}
                  sourceFiles={study.files.map((file: any, index: number) => ({
                    id: file.id,
                    originalName: file.originalName || null,
                    fileType: file.fileType || null,
                    identifier: file.identifier || null,
                    transcript: file.transcript || null,
                    mediaUrl:
                      (file.fileType || "").toUpperCase() === "VIDEO"
                        ? presignedUrls[index] || null
                        : null,
                  }))}
                />
              );
            })()}
        </div>
      </main>

      {/* Footer CTA */}
      <footer className="border-t border-zinc-200 bg-white py-8 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mx-auto max-w-7xl px-4 text-center sm:px-6 lg:px-8">
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
            {tShared("wantUncoverInsights")}
          </h2>
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
            {tShared("ctaDesc")}
          </p>
          <Button asChild className="mt-4">
            <Link href="/signin">{tShared("getStartedFree")}</Link>
          </Button>
        </div>
      </footer>
      </div>
    </TranslationProvider>
  );
}
