// Next imports
import { redirect } from "next/navigation";
import Link from "next/link";

// Lib function imports
import { getCurrentSession } from "@/apps/nextjs-app/lib/db/user";
import {
  getContextualInquiry,
  getBookmarkedStudyIds,
  getStudyPublicRedirectInfo,
  getStudyShareInfo,
  isUserTeamAdmin,
  updateStudyName,
  getStudyTransferPermissions,
  getStudyTakeaways,
} from "@/apps/nextjs-app/lib/db/data";
import { logger } from "@/apps/shared/logger";
import {
  formatDateTime,
  buildDisplayUsers,
} from "@/apps/nextjs-app/lib/utils/study-helpers";
import { getUserImageUrl } from "@/apps/nextjs-app/lib/utils/user-image";
import { getPresignedUrlsBatch } from "@/apps/nextjs-app/lib/actions/s3-actions";
import { getTranslations } from "next-intl/server";
import {
  AffinityDiagramSchema,
  ArtifactModelSchema,
  CulturalModelSchema,
  FlowModelSchema,
  InterpretationNotesSchema,
  PhysicalModelSchema,
  SequenceModelSchema,
} from "@/apps/shared/contextualInquirySchema";

// Component imports
import MoreMenu from "@/apps/nextjs-app/components/study/study-details-more-menu";
import { StudyAccessDenied } from "@/apps/nextjs-app/components/study/study-access-denied";
import { BookmarkStudyButton } from "@/apps/nextjs-app/components/study/bookmark-study-button";
import { ShareStudyButton } from "@/apps/nextjs-app/components/study/share-study-button";
import { MenuSurface } from "@/apps/nextjs-app/lib/utils/constants";
import Title from "@/apps/nextjs-app/components/study/title";
import { StudyTldr } from "@/apps/nextjs-app/components/study/study-tldr";
import { ContextualInquiryReport } from "@/apps/nextjs-app/components/contextual-inquiry/contextual-inquiry-report";
import { TranslationProvider } from "@/apps/nextjs-app/components/i18n/translation-context";
import { GlobalTranslateButton } from "@/apps/nextjs-app/components/i18n/global-translate-button";
import { TranslationWrapper } from "@/apps/nextjs-app/components/i18n/translation-wrapper";
import { UserMetadataDisplay } from "@/apps/nextjs-app/components/study/user-metadata";

// UI component imports
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/apps/nextjs-app/components/ui/breadcrumb";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/apps/nextjs-app/components/ui/avatar";
import { FileText, Video } from "lucide-react";

const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "avi", "mkv", "wmv", "m4v"]);

function isVideoFile(file: { fileType?: string | null; originalName?: string | null }) {
  const ft = (file.fileType || "").toUpperCase();
  if (ft === "VIDEO") return true;
  const ext = ((file.originalName || "").split(".").pop() || "").toLowerCase();
  return VIDEO_EXTS.has(ext);
}

export default async function Page(props: {
  params: Promise<{ id: string; locale: string }>;
}) {
  const { id, locale } = await props.params;
  const session = await getCurrentSession();

  const [study, bookmarkedStudyIds, shareInfo, t, tMeta] = await Promise.all([
    getContextualInquiry(id, session.userId),
    getBookmarkedStudyIds(session.userId),
    getStudyShareInfo(id, session.userId),
    getTranslations({ locale, namespace: "ContextualInquiryDetail" }),
    getTranslations({ locale, namespace: "StudyMetadata" }),
  ]);

  const hasCompany = !!study?.team?.companyId;
  const isPersonalTeam = study?.team?.isPersonal ?? false;
  const isBookmarked = bookmarkedStudyIds.includes(id);

  if (!study || !study.contextualInquiry) {
    const publicInfo = await getStudyPublicRedirectInfo(id);
    if (publicInfo?.shareToken) {
      redirect(`/shared/${publicInfo.shareToken}`);
    }

    logger.warn("Contextual inquiry not found or access denied", {
      userId: session.userId,
      studyId: id,
      studyExists: !!study,
      contextualInquiryExists: !!study?.contextualInquiry,
    });
    return <StudyAccessDenied studyType="study" />;
  }

  const isOwner = session.userId === study.createdByUserId;
  const isTeamAdmin = study.teamId
    ? await isUserTeamAdmin(session.userId, study.teamId)
    : false;
  const canManage = isOwner || isTeamAdmin;

  const { adminTeams, canTransfer, transferDisabledReason } =
    hasCompany && study?.team?.companyId
      ? await getStudyTransferPermissions(
          study.team.companyId,
          session.userId,
          isOwner,
        )
      : {
          adminTeams: [],
          canTransfer: false,
          transferDisabledReason: undefined,
        };

  const [createdByImageUrl, lastModifiedByImageUrl, takeaways] =
    await Promise.all([
      getUserImageUrl(study.createdByUser),
      getUserImageUrl(study.lastModifiedByUser ?? study.createdByUser),
      getStudyTakeaways(id, session.userId),
    ]);

  const { createdByDisplayUser, lastModifiedByDisplayUser } = buildDisplayUsers(
    study,
    createdByImageUrl,
    lastModifiedByImageUrl,
  );

  const ci = study.contextualInquiry;
  const files = study.files || [];

  // Safely parse JSON columns with Zod defaults
  const affinityParsed = AffinityDiagramSchema.safeParse(ci.affinityDiagram);
  const sequenceParsed = SequenceModelSchema.safeParse(ci.sequenceModel);
  const flowParsed = FlowModelSchema.safeParse(ci.flowModel);
  const artifactParsed = ArtifactModelSchema.safeParse(ci.artifactModel);
  const culturalParsed = CulturalModelSchema.safeParse(ci.culturalModel);
  const physicalParsed = PhysicalModelSchema.safeParse(ci.physicalModel);
  const notesParsed = InterpretationNotesSchema.safeParse(
    ci.interpretationNotes,
  );

  const affinityDiagram = affinityParsed.success
    ? affinityParsed.data
    : { themes: [] };
  const sequenceModel = sequenceParsed.success
    ? sequenceParsed.data
    : { sequences: [] };
  const flowModel = flowParsed.success
    ? flowParsed.data
    : { primaryActor: "", actors: [], flows: [], breakdowns: [] };
  const artifactModel = artifactParsed.success
    ? artifactParsed.data
    : { artifacts: [] };
  const culturalModel = culturalParsed.success
    ? culturalParsed.data
    : { coreRole: "", influencers: [], pressures: [], norms: [] };
  const physicalModel = physicalParsed.success
    ? physicalParsed.data
    : {
        environmentType: "digital" as const,
        summary: "",
        zones: [],
        movementPaths: [],
        interruptions: [],
        evidence: [],
      };
  const interpretationNotes = notesParsed.success ? notesParsed.data : [];

  // Collect all S3 keys (study files + persona photos + extracted keyframes) for a single batch presign
  const fileKeys = files
    .map((f: { key?: string }) => f.key)
    .filter((k: string | undefined): k is string => Boolean(k));

  const keyframeKeysSet = new Set<string>();
  for (const art of artifactModel.artifacts) {
    if (art.keyframeKey) keyframeKeysSet.add(art.keyframeKey);
  }
  for (const log of interpretationNotes) {
    for (const note of log.notes) {
      if (note.keyframeKey) keyframeKeysSet.add(note.keyframeKey);
    }
  }
  const keyframeKeys = Array.from(keyframeKeysSet);

  const linkedPersonas: Array<{
    persona: {
      id: string;
      studyId: string;
      name: string | null;
      description: string | null;
      photoFile?: { key?: string | null } | null;
    };
  }> = ci.personas || [];

  const personaPhotoKeys = linkedPersonas
    .map((p) => p.persona?.photoFile?.key)
    .filter((k): k is string => Boolean(k));

  const allKeys = Array.from(
    new Set([...fileKeys, ...keyframeKeys, ...personaPhotoKeys]),
  );
  const presignedBatch =
    allKeys.length > 0 ? await getPresignedUrlsBatch(allKeys) : [];
  const urlByKey: Record<string, string> = {};
  allKeys.forEach((key, idx) => {
    if (presignedBatch[idx]) {
      urlByKey[key] = presignedBatch[idx];
    }
  });

  const extraS3Keys = [
    ...(ci.coverImageKey ? [ci.coverImageKey] : []),
    ...keyframeKeys,
  ];

  return (
    <TranslationProvider studyId={id}>
      <div>
        <Breadcrumb className="mb-6 print:hidden">
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbLink asChild>
                <Link href="/studies">{t("breadcrumb.studies")}</Link>
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>{t("breadcrumb.inquiry")}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>

        {/* Header */}
        <div className="mb-4 flex items-start justify-between">
          <div className="flex grow flex-col">
            <small className="text-sm leading-none font-bold text-zinc-500 uppercase">
              {t("contextualInquiry")}
            </small>
            <Title
              studyId={study.id}
              userId={session.userId}
              updateStudyName={updateStudyName}
              canEdit={canManage}
            >
              {study.name ? study.name : t("untitled")}
            </Title>
          </div>
          <div className="ml-4 flex items-center gap-1 print:hidden">
            <GlobalTranslateButton studyLocale={study.locale || "en"} />
            <BookmarkStudyButton
              studyId={id}
              userId={session.userId}
              isBookmarked={isBookmarked}
            />
            {shareInfo && (
              <ShareStudyButton
                studyId={id}
                visibility={shareInfo.visibility}
                shareToken={shareInfo.shareToken}
                hasCompany={hasCompany}
                isPersonalTeam={isPersonalTeam}
              />
            )}
            <MoreMenu
              study={study}
              userId={session.userId}
              surface={MenuSurface.CONTEXTUAL_INQUIRY}
              s3Keys={extraS3Keys}
              canDelete={canManage}
              deleteDisabledReason={
                !canManage ? t("deleteOnlyOwner") : undefined
              }
              canShare={canManage}
              shareDisabledReason={!canManage ? t("shareOnlyOwner") : undefined}
              isBookmarked={isBookmarked}
              hasCompany={hasCompany}
              isPersonalTeam={isPersonalTeam}
              canTransfer={canTransfer}
              transferDisabledReason={transferDisabledReason}
              adminTeams={adminTeams}
            />
          </div>
        </div>

        {/* Study Metadata Card */}
        <div className="mb-8 min-w-0 overflow-hidden rounded-lg bg-gray-100 p-6 text-sm dark:bg-zinc-900">
          <div className="mb-4 grid grid-cols-1 gap-4 md:grid-cols-2">
            {(ci.goal || ci.inferredGoal) && (
              <div>
                <p className="leading-5 font-semibold tracking-tight">
                  {t("researchFocus")}
                </p>
                <p className="mt-0.5 leading-5 text-zinc-700 dark:text-zinc-300">
                  <TranslationWrapper
                    text={ci.goal || ci.inferredGoal}
                    sourceLocale={study.locale || "en"}
                    inline
                  />
                </p>
              </div>
            )}

            {(ci.user || linkedPersonas.length > 0) && (
              <div>
                <p className="leading-5 font-semibold tracking-tight">
                  {tMeta("targetUser")}
                </p>
                {linkedPersonas.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-2">
                    {linkedPersonas.map(({ persona }) => {
                      const pName = persona.name || tMeta("unnamedPersona");
                      const pPhoto = persona.photoFile?.key
                        ? urlByKey[persona.photoFile.key]
                        : undefined;
                      return (
                        <Link
                          key={persona.id}
                          href={`/persona/${persona.studyId}`}
                          className="inline-flex items-center gap-2 rounded-full border border-zinc-200 bg-white py-1 pr-3 pl-1 text-xs font-medium text-zinc-800 transition-colors hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                        >
                          <Avatar className="h-6 w-6">
                            {pPhoto && <AvatarImage src={pPhoto} alt={pName} />}
                            <AvatarFallback className="text-[10px]">
                              {pName.slice(0, 2).toUpperCase()}
                            </AvatarFallback>
                          </Avatar>
                          <span>{pName}</span>
                        </Link>
                      );
                    })}
                  </div>
                )}
                {ci.user && (
                  <p className="mt-1 leading-5 text-zinc-700 dark:text-zinc-300">
                    <TranslationWrapper
                      text={ci.user}
                      sourceLocale={study.locale || "en"}
                      inline
                    />
                  </p>
                )}
              </div>
            )}
          </div>

          {files.length > 0 && (
            <div
              className="mb-4 flex gap-3 overflow-x-auto pb-2"
              style={{ scrollbarWidth: "none" }}
            >
              {files.map(
                (file: {
                  id: string;
                  key?: string;
                  originalName?: string;
                  fileType?: string;
                  identifier?: string | null;
                }) => {
                  const url = file.key ? urlByKey[file.key] : undefined;
                  const isVid = isVideoFile(file);
                  return (
                    <a
                      key={file.id}
                      href={url || "#"}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex shrink-0 items-center gap-2 rounded-md border border-zinc-200 bg-white px-3 py-2 transition-colors hover:border-zinc-400 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800"
                    >
                      {isVid ? (
                        <Video className="h-4 w-4 text-zinc-500" />
                      ) : (
                        <FileText className="h-4 w-4 text-zinc-400" />
                      )}
                      {file.identifier && (
                        <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-semibold text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200">
                          {file.identifier}
                        </span>
                      )}
                      <span className="max-w-44 truncate text-xs text-zinc-600 dark:text-zinc-300">
                        {file.originalName || t("untitledFile")}
                      </span>
                    </a>
                  );
                },
              )}
            </div>
          )}

          <div className="grid gap-4 text-sm text-zinc-600 sm:grid-cols-4 dark:text-zinc-400">
            <div>
              <p className="font-semibold text-zinc-700 dark:text-zinc-300">
                {tMeta("createdBy")}
              </p>
              <UserMetadataDisplay
                user={createdByDisplayUser}
                className="mt-1"
              />
            </div>
            <div>
              <p className="font-semibold text-zinc-700 dark:text-zinc-300">
                {tMeta("createdOn")}
              </p>
              <p>{formatDateTime(study.createdAt, locale)}</p>
            </div>
            <div>
              <p className="font-semibold text-zinc-700 dark:text-zinc-300">
                {tMeta("modifiedBy")}
              </p>
              <UserMetadataDisplay
                user={lastModifiedByDisplayUser}
                className="mt-1"
              />
            </div>
            <div>
              <p className="font-semibold text-zinc-700 dark:text-zinc-300">
                {tMeta("lastModified")}
              </p>
              <p>{formatDateTime(study.updatedAt, locale)}</p>
            </div>
          </div>
        </div>

        {/* Key Takeaways */}
        <StudyTldr
          studyId={study.id}
          userId={session.userId}
          initialTldrStatus={(study as any).tldrStatus || "PENDING"}
          initialTakeaways={takeaways}
          canManage={canManage}
          studyLocale={study.locale || "en"}
        />

        {/* Single-page Sectioned Contextual Inquiry Report */}
        <ContextualInquiryReport
          summary={ci.summary || ""}
          affinityDiagram={affinityDiagram}
          sequenceModel={sequenceModel}
          flowModel={flowModel}
          artifactModel={artifactModel}
          culturalModel={culturalModel}
          physicalModel={physicalModel}
          interpretationNotes={interpretationNotes}
          keyframeUrlMap={urlByKey}
          studyLocale={study.locale || "en"}
          sourceFiles={files.map(
            (f: {
              id: string;
              key?: string;
              originalName?: string | null;
              fileType?: string | null;
              identifier?: string | null;
              transcript?: string | null;
            }) => ({
              id: f.id,
              originalName: f.originalName || null,
              fileType: f.fileType || null,
              identifier: f.identifier || null,
              transcript: f.transcript || null,
              mediaUrl: isVideoFile(f) && f.key ? urlByKey[f.key] || null : null,
            }),
          )}
        />
      </div>
    </TranslationProvider>
  );
}
