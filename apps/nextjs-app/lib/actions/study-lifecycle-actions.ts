"use server";

// ==========================================
// Imports
// ==========================================
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import { StudyType } from "@prisma/client";
import { z } from "zod";

import { logger } from "@/apps/shared/logger";
import { STUDY_STATUS_PENDING } from "@/apps/shared/constants";
import {
  parseJobEnvelope,
  CognitiveWalkthroughPayloadV2,
  HeuristicEvaluationPayloadV2,
  PersonaPayloadV2,
  QualAnalysisPayloadV2,
  ContextualInquiryPayloadV2,
  TaskV2Enum,
  JobEnvelopeV2,
  FileSchema,
  LiveSessionPayloadV2,
  InterviewPayloadV2,
} from "@/apps/shared/jobSchema";
import {
  TEAM_WITHOUT_COMPANY_MAX_STUDY_FILES,
  LONG_FLOW_WARNING_THRESHOLD,
} from "@/apps/nextjs-app/lib/utils/constants";
import {
  PERSONAL_EVALUATION_COST_CENTS,
  PERSONAL_WALKTHROUGH_COST_CENTS,
  PERSONAL_PERSONA_COST_CENTS,
  PERSONAL_QUAL_ANALYSIS_COST_CENTS,
  PERSONAL_CONTEXTUAL_INQUIRY_COST_CENTS,
  PERSONAL_LIVE_SESSION_COST_CENTS,
  PERSONAL_INTERVIEW_COST_CENTS,
  COMPANY_EVALUATION_COST_CENTS,
  COMPANY_WALKTHROUGH_COST_CENTS,
  COMPANY_PERSONA_COST_CENTS,
  COMPANY_QUAL_ANALYSIS_COST_CENTS,
  COMPANY_CONTEXTUAL_INQUIRY_COST_CENTS,
  COMPANY_LIVE_SESSION_COST_CENTS,
  COMPANY_INTERVIEW_COST_CENTS,
  isBillingFree,
  getEffectiveCostCents,
} from "@/apps/shared/pricing";
import {
  getStudyUploadLimitForTeam,
  getAnalysisUploadPolicyForTeam,
  getContextualInquiryUploadPolicyForTeam,
} from "@/apps/nextjs-app/lib/db/study";
import {
  getStudy,
  updateAttempts,
  updateStatus,
  initStudyDb,
  initLiveSessionDb,
  attachLiveSessionGuideDb,
  createLiveSessionTagDb,
  createLiveSessionNoteDb,
  finalizeStudyDb,
  listHeuristicFamilies,
  consumeTeamBalanceByStudy,
  updateStudyTeam,
  getTeam,
  getCompanyByMyDomain,
  deleteStudySilent,
  finalizeLiveSessionRecordingDb,
  createBackroomMessageDb,
  getBackroomMessagesDb,
  updateLiveSessionStatusDb,
  setLiveSessionRecordingStartedAtDb,
  getLiveSessionDetailsDb,
  renameLiveSessionDb,
  deleteLiveSessionDb,
  getUserTeamRole,
  isUserTeamAdmin,
  canAccessStudy,
  addTeamBalance,
} from "@/apps/nextjs-app/lib/db/data";
import { canUserCreatePersonas } from "@/apps/nextjs-app/lib/db/user";
import {
  requireAuth,
  actionSuccess,
  actionError,
  ActionResult,
  generateRandomFileName,
} from "@/apps/nextjs-app/lib/actions/shared";
import { generatePresignedPutUrl } from "@/apps/nextjs-app/lib/actions/s3-actions";
import { sendLongFlowAlert } from "@/apps/nextjs-app/lib/actions/email-actions";

// ==========================================
// Constants
// ==========================================

// Presigned URL expiration time in seconds (1 hour)
// Allows time for concurrent upload batching and retries
const PRESIGNED_URL_EXPIRY_SECONDS = 3600;

// ==========================================
// Live Session Authorization Helpers
// ==========================================

/**
 * Verify the current user is a member of the team that owns a live session.
 * Returns the session details on success.
 * Throws if the session doesn't exist or the user has no team access.
 */
async function requireLiveSessionAccess(
  liveSessionId: string,
  userId: string,
): Promise<any> {
  const session = await getLiveSessionDetailsDb(liveSessionId);
  if (!session) {
    throw new Error("Live session not found");
  }
  const teamId = session.study?.teamId;
  if (!teamId) {
    throw new Error("Live session has no associated team");
  }
  const role = await getUserTeamRole(userId, teamId);
  if (!role) {
    throw new Error("You do not have access to this session");
  }
  return session;
}

/**
 * Verify the current user can manage (rename/delete) a live session.
 * Requires being the study creator or a team admin.
 */
async function requireLiveSessionManageAccess(
  liveSessionId: string,
  userId: string,
): Promise<any> {
  const session = await requireLiveSessionAccess(liveSessionId, userId);
  const isCreator = session.study?.createdByUserId === userId;
  const teamId = session.study?.teamId;
  const isAdmin = teamId ? await isUserTeamAdmin(userId, teamId) : false;
  if (!isCreator && !isAdmin) {
    throw new Error(
      "Only the study creator or a team admin can perform this action",
    );
  }
  return session;
}

/**
 * Verify the current user has access to a study by studyId.
 * Throws if access is denied.
 */
async function requireStudyAccess(
  studyId: string,
  userId: string,
): Promise<void> {
  const hasAccess = await canAccessStudy(studyId, userId);
  if (!hasAccess) {
    throw new Error("You do not have access to this study");
  }
}

// Study types
const cognitiveWalkthroughType = "cognitive_walkthrough";
const heuristicEvaluationType = "heuristic_evaluation";
const personaType = "persona";
const qualAnalysisType = "qual_analysis";
const contextualInquiryType = "contextual_inquiry";

const STUDY_CONFIG = {
  cognitive_walkthrough: {
    type: cognitiveWalkthroughType,
    logLabel: "Cognitive walkthrough",
    studyType: StudyType.COGNITIVE_WALKTHROUGH,
    personalCostCents: PERSONAL_WALKTHROUGH_COST_CENTS,
    companyCostCents: COMPANY_WALKTHROUGH_COST_CENTS,
  },
  heuristic_evaluation: {
    type: heuristicEvaluationType,
    logLabel: "Heuristic evaluation",
    studyType: StudyType.HEURISTIC_EVALUATION,
    personalCostCents: PERSONAL_EVALUATION_COST_CENTS,
    companyCostCents: COMPANY_EVALUATION_COST_CENTS,
  },
  persona: {
    type: personaType,
    logLabel: "Persona",
    studyType: StudyType.PERSONA,
    personalCostCents: PERSONAL_PERSONA_COST_CENTS,
    companyCostCents: COMPANY_PERSONA_COST_CENTS,
  },
  qual_analysis: {
    type: qualAnalysisType,
    logLabel: "Analysis",
    studyType: StudyType.QUAL_ANALYSIS,
    personalCostCents: PERSONAL_QUAL_ANALYSIS_COST_CENTS,
    companyCostCents: COMPANY_QUAL_ANALYSIS_COST_CENTS,
  },
  contextual_inquiry: {
    type: contextualInquiryType,
    logLabel: "Contextual Inquiry",
    studyType: StudyType.CONTEXTUAL_INQUIRY,
    personalCostCents: PERSONAL_CONTEXTUAL_INQUIRY_COST_CENTS,
    companyCostCents: COMPANY_CONTEXTUAL_INQUIRY_COST_CENTS,
  },
  live_session: {
    type: "live_session",
    logLabel: "Live Session",
    studyType: StudyType.LIVE_SESSION,
    personalCostCents: PERSONAL_LIVE_SESSION_COST_CENTS,
    companyCostCents: COMPANY_LIVE_SESSION_COST_CENTS,
  },
  interview: {
    type: "interview",
    logLabel: "Interview",
    studyType: StudyType.INTERVIEW,
    personalCostCents: PERSONAL_INTERVIEW_COST_CENTS,
    companyCostCents: COMPANY_INTERVIEW_COST_CENTS,
  },
} as const;

/** Union type for all valid study kinds */
type StudyKind = keyof typeof STUDY_CONFIG;

// ==========================================
// Type Definitions
// ==========================================

type StudyFile = z.infer<typeof FileSchema> & { identifier?: string };

interface FinalizeStudyData {
  studyId: string;
  files: StudyFile[];
  jobData: JobEnvelopeV2;
}

// Internal payload types - overloads ensure type safety at call sites
interface CWPayloadWithFiles extends CognitiveWalkthroughPayloadV2 {
  files: StudyFile[];
}

interface HEPayloadWithFiles extends HeuristicEvaluationPayloadV2 {
  files: StudyFile[];
}

/** Common fields for building a JobEnvelopeV2 */
interface JobEnvelopeBase {
  studyId: string;
  userId: string;
  teamId?: string | null;
  companyId?: string | null;
  retry?: boolean;
  locale?: string;
}

// ==========================================
// Module-Level Instances
// ==========================================

// SQS client - created once at module level for reuse
const sqsClient = new SQSClient({
  region: process.env.AWS_REGION,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
  },
});

// ==========================================
// Internal Helpers
// ==========================================

/**
 * Builds a JobEnvelopeV2 from base fields and payload.
 * Centralizes the job envelope construction logic used by both
 * finalizeAndQueueStudy and retryStudy.
 */
function buildJobEnvelope(
  base: JobEnvelopeBase,
  type: "cognitive_walkthrough",
  payload: CognitiveWalkthroughPayloadV2,
): JobEnvelopeV2;
function buildJobEnvelope(
  base: JobEnvelopeBase,
  type: "heuristic_evaluation",
  payload: HeuristicEvaluationPayloadV2,
): JobEnvelopeV2;
function buildJobEnvelope(
  base: JobEnvelopeBase,
  type: "persona",
  payload: PersonaPayloadV2,
): JobEnvelopeV2;
function buildJobEnvelope(
  base: JobEnvelopeBase,
  type: "qual_analysis",
  payload: QualAnalysisPayloadV2,
): JobEnvelopeV2;
function buildJobEnvelope(
  base: JobEnvelopeBase,
  type: "contextual_inquiry",
  payload: ContextualInquiryPayloadV2,
): JobEnvelopeV2;
function buildJobEnvelope(
  base: JobEnvelopeBase,
  type: "live_session",
  payload: LiveSessionPayloadV2,
): JobEnvelopeV2;
function buildJobEnvelope(
  base: JobEnvelopeBase,
  type: "interview",
  payload: InterviewPayloadV2,
): JobEnvelopeV2;
function buildJobEnvelope(
  base: JobEnvelopeBase,
  type: StudyKind,
  payload:
    | CognitiveWalkthroughPayloadV2
    | HeuristicEvaluationPayloadV2
    | PersonaPayloadV2
    | QualAnalysisPayloadV2
    | ContextualInquiryPayloadV2
    | LiveSessionPayloadV2
    | InterviewPayloadV2,
): JobEnvelopeV2 {
  const envelope = {
    version: 2 as const,
    studyId: base.studyId,
    userId: base.userId,
    teamId: base.teamId ?? undefined,
    companyId: base.companyId ?? null,
    type,
    payload,
    ...(base.retry ? { retry: true } : {}),
    locale: base.locale,
  };
  return envelope as JobEnvelopeV2;
}

/** Result of buildStudyJobData - either success with jobData or an error */
type BuildJobDataResult =
  | { success: true; jobData: JobEnvelopeV2 }
  | { success: false; error: string };

/**
 * Builds the JobEnvelopeV2 for a study based on its kind.
 * Validates the payload structure and constructs the appropriate envelope.
 * Returns a result object to allow callers to handle errors gracefully.
 */
function buildStudyJobData(
  kind: StudyKind,
  jobBase: JobEnvelopeBase,
  payload:
    | CWPayloadWithFiles
    | HEPayloadWithFiles
    | PersonaPayloadV2
    | QualAnalysisPayloadV2
    | ContextualInquiryPayloadV2
    | LiveSessionPayloadV2
    | InterviewPayloadV2,
): BuildJobDataResult {
  if (kind === "persona") {
    const personaPayload = payload as PersonaPayloadV2;
    // Persona: validate and pass payload through
    if (
      !personaPayload ||
      typeof personaPayload !== "object" ||
      !personaPayload.persona ||
      typeof personaPayload.persona !== "object"
    ) {
      return { success: false, error: "Invalid persona payload" };
    }
    return {
      success: true,
      jobData: buildJobEnvelope(jobBase, "persona", personaPayload),
    };
  }

  if (kind === "live_session") {
    const lsPayload = payload as LiveSessionPayloadV2;
    return {
      success: true,
      jobData: buildJobEnvelope(jobBase, "live_session", lsPayload),
    };
  }

  if (kind === "interview") {
    const ivPayload = payload as InterviewPayloadV2;
    return {
      success: true,
      jobData: buildJobEnvelope(jobBase, "interview", ivPayload),
    };
  }

  if (kind === "heuristic_evaluation") {
    const hePayload = payload as HEPayloadWithFiles;
    const studyPayload: HeuristicEvaluationPayloadV2 = {
      name: hePayload.name,
      goal: hePayload.goal,
      user: hePayload.user,
      context: hePayload.context,
      files: hePayload.files,
      persona: hePayload.persona,
      heuristic: hePayload.heuristic,
    };
    return {
      success: true,
      jobData: buildJobEnvelope(jobBase, "heuristic_evaluation", studyPayload),
    };
  }

  if (kind === "cognitive_walkthrough") {
    const cwPayload = payload as CWPayloadWithFiles;
    const studyPayload: CognitiveWalkthroughPayloadV2 = {
      name: cwPayload.name,
      goal: cwPayload.goal,
      user: cwPayload.user,
      context: cwPayload.context,
      files: cwPayload.files,
      persona: cwPayload.persona,
    };
    return {
      success: true,
      jobData: buildJobEnvelope(jobBase, "cognitive_walkthrough", studyPayload),
    };
  }

  if (kind === "qual_analysis") {
    const anPayload = payload as QualAnalysisPayloadV2;
    const studyPayload: QualAnalysisPayloadV2 = {
      name: anPayload.name,
      goal: anPayload.goal,
      researchQuestions: anPayload.researchQuestions,
      hypotheses: anPayload.hypotheses,
      discussionGuide: anPayload.discussionGuide,
      context: anPayload.context,
      files: anPayload.files,
      contextFiles: anPayload.contextFiles,
      personas: anPayload.personas,
    };
    return {
      success: true,
      jobData: buildJobEnvelope(jobBase, "qual_analysis", studyPayload),
    };
  }

  if (kind === "contextual_inquiry") {
    const ciPayload = payload as ContextualInquiryPayloadV2;
    const studyPayload: ContextualInquiryPayloadV2 = {
      name: ciPayload.name,
      goal: ciPayload.goal,
      user: ciPayload.user,
      context: ciPayload.context,
      focusGuide: ciPayload.focusGuide,
      files: ciPayload.files,
      contextFiles: ciPayload.contextFiles,
      personas: ciPayload.personas,
    };
    return {
      success: true,
      jobData: buildJobEnvelope(jobBase, "contextual_inquiry", studyPayload),
    };
  }

  return { success: false, error: "Unhandled study kind" };
}

/**
 * Extracts the files to persist based on study kind.
 * - For persona: files live at payload.persona.files
 * - For heuristic_evaluation and cognitive_walkthrough: files live at payload.files
 * - For plan: no files at this phase
 */
function getFilesToPersist(
  kind: StudyKind,
  payload:
    | CWPayloadWithFiles
    | HEPayloadWithFiles
    | PersonaPayloadV2
    | QualAnalysisPayloadV2
    | ContextualInquiryPayloadV2
    | LiveSessionPayloadV2
    | InterviewPayloadV2,
): StudyFile[] {
  if (kind === "persona") {
    const personaPayload = payload as PersonaPayloadV2;
    return personaPayload.persona?.files ?? [];
  }
  if (kind === "qual_analysis") {
    const anPayload = payload as QualAnalysisPayloadV2;
    const interviewFiles: StudyFile[] = (anPayload.files ?? []).map((f) => ({
      name: f.name,
      key: f.key,
      size: f.size,
      type: f.type,
      ...(f.participantLabel?.trim()
        ? { identifier: f.participantLabel.trim() }
        : {}),
    }));
    // Combine interview files and context files
    return [...interviewFiles, ...(anPayload.contextFiles ?? [])];
  }
  if (kind === "contextual_inquiry") {
    const ciPayload = payload as ContextualInquiryPayloadV2;
    const videoFiles: StudyFile[] = (ciPayload.files ?? []).map((f) => ({
      name: f.name,
      key: f.key,
      size: f.size,
      type: f.type,
      ...(f.participantLabel?.trim()
        ? { identifier: f.participantLabel.trim() }
        : {}),
    }));
    return [...videoFiles, ...(ciPayload.contextFiles ?? [])];
  }
  if (kind === "live_session") {
    const lsPayload = payload as LiveSessionPayloadV2;
    // Combine guide files and context files
    return [...(lsPayload.files ?? []), ...(lsPayload.contextFiles ?? [])];
  }
  if (kind === "interview") {
    const ivPayload = payload as InterviewPayloadV2;
    // Combine guide files and context files
    return [...(ivPayload.files ?? []), ...(ivPayload.contextFiles ?? [])];
  }
  const filePayload = payload as CWPayloadWithFiles | HEPayloadWithFiles;
  return filePayload.files ?? [];
}

async function getStudyUploadLimit(teamId: string | null | undefined) {
  if (!teamId) {
    return TEAM_WITHOUT_COMPANY_MAX_STUDY_FILES;
  }

  const team = await getTeam(teamId);
  return getStudyUploadLimitForTeam(team);
}

const addJobToQueue = async (jobData: object) => {
  try {
    const params = {
      QueueUrl: process.env.AWS_SQS_QUEUE_URL!,
      MessageBody: JSON.stringify(jobData),
    };

    const command = new SendMessageCommand(params);
    const response = await sqsClient.send(command);

    logger.debug("Successfully sent message to SQS", {
      messageId: response.MessageId,
      queueUrl: process.env.AWS_SQS_QUEUE_URL,
    });

    return actionSuccess({ messageId: response.MessageId });
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error("Error sending message to SQS", {
      error: err.message,
      queueUrl: process.env.AWS_SQS_QUEUE_URL,
      stack: err.stack,
    });
    return actionError(err.message);
  }
};

/**
 * Internal helper to generate presigned PUT URLs for study file uploads.
 * Shared by getStudyUploadUrls and putPresignedUrls.
 */
async function generateUploadUrls(
  user: { id: string; selectedTeamId?: string | null },
  studyId: string,
  fileMetadata: Array<{ name: string; size?: number; type: string }>,
) {
  const study = await getStudy(studyId, user.id, StudyType.UNKNOWN);

  if (
    study.type === StudyType.QUAL_ANALYSIS ||
    study.type === StudyType.CONTEXTUAL_INQUIRY
  ) {
    const team = user.selectedTeamId
      ? await getTeam(user.selectedTeamId)
      : null;
    const policy =
      study.type === StudyType.CONTEXTUAL_INQUIRY
        ? getContextualInquiryUploadPolicyForTeam(team)
        : getAnalysisUploadPolicyForTeam(team);

    // 1. Enforce Max Files
    if (fileMetadata.length > policy.maxFiles) {
      logger.warn("Study upload file count exceeds limit", {
        userId: user.id,
        teamId: user.selectedTeamId,
        studyId,
        fileCount: fileMetadata.length,
        maxFiles: policy.maxFiles,
      });
      throw new Error(
        `You can upload up to ${policy.maxFiles} files for this team.`,
      );
    }

    const urls = await Promise.all(
      fileMetadata.map(async (file) => {
        // 2. Enforce File Size
        if (file.size && file.size > policy.maxSizeBytes) {
          logger.warn("Study upload file size exceeds limit", {
            userId: user.id,
            teamId: user.selectedTeamId,
            studyId,
            fileName: file.name,
            fileSize: file.size,
            maxSize: policy.maxSizeBytes,
          });
          const maxLabel =
            policy.maxSizeMb >= 1024
              ? `${Number((policy.maxSizeMb / 1024).toFixed(1))}GB`
              : `${policy.maxSizeMb}MB`;
          throw new Error(
            `File ${file.name} is too large. Maximum size is ${maxLabel}.`,
          );
        }

        // 3. Enforce File Types (No AV for personal)
        if (!policy.acceptsAudioVideo) {
          const isAudioOrVideo =
            file.type.startsWith("audio/") || file.type.startsWith("video/");
          if (isAudioOrVideo) {
            logger.warn("Study upload invalid file type for tier", {
              userId: user.id,
              teamId: user.selectedTeamId,
              studyId,
              fileName: file.name,
              fileType: file.type,
            });
            throw new Error(
              `Audio and video files are not supported on your current plan.`,
            );
          }
        }

        const fileName = generateRandomFileName(file.name);
        const key = `studies/${user.selectedTeamId}/${studyId}/uploads/${fileName}`;
        try {
          const uploadURL = await generatePresignedPutUrl(
            key,
            file.type,
            PRESIGNED_URL_EXPIRY_SECONDS,
          );
          return { fileName, fileType: file.type, uploadURL, key };
        } catch (error: unknown) {
          const err = error instanceof Error ? error : new Error(String(error));
          logger.error("Error generating presigned URL (study upload)", {
            userId: user.id,
            studyId,
            file: file.name,
            error: err.message,
          });
          throw err;
        }
      }),
    );
    return urls;
  }

  // Generic fallback for other study types
  const maxFiles = await getStudyUploadLimit(user.selectedTeamId);
  if (fileMetadata.length > maxFiles) {
    logger.warn("Study upload file count exceeds limit", {
      userId: user.id,
      teamId: user.selectedTeamId,
      studyId,
      fileCount: fileMetadata.length,
      maxFiles,
    });
    throw new Error(`You can upload up to ${maxFiles} files for this team.`);
  }
  const urls = await Promise.all(
    fileMetadata.map(async (file) => {
      const fileName = generateRandomFileName(file.name);
      const key = `studies/${user.selectedTeamId}/${studyId}/uploads/${fileName}`;
      try {
        const uploadURL = await generatePresignedPutUrl(
          key,
          file.type,
          PRESIGNED_URL_EXPIRY_SECONDS,
        );
        return { fileName, fileType: file.type, uploadURL, key };
      } catch (error: unknown) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.error("Error generating presigned URL (study upload)", {
          userId: user.id,
          studyId,
          file: file.name,
          error: err.message,
        });
        throw err;
      }
    }),
  );
  return urls;
}

// ==========================================
// Exported Functions: Study Initialization
// ==========================================

/**
 * Initialize a new study record in the database.
 * @throws Error if user has no selected team or lacks persona creation permission
 * @returns The created study record with id
 */
export async function initStudy(
  name: string | null,
  type: string,
  benchmarkSourceId?: string | null,
  locale?: string,
) {
  const user = await requireAuth();

  // Ensure user has a selected team
  if (!user.selectedTeamId) {
    logger.warn("User attempted to initialize study without a selected team", {
      userId: user.id,
    });
    throw new Error("Please select a team before creating a study");
  }

  // Check persona creation permission if creating a persona study
  if (type === "persona") {
    const hasPermission = await canUserCreatePersonas(user.id);

    if (!hasPermission) {
      logger.warn(
        "User attempted to initialize persona study without permission",
        {
          userId: user.id,
        },
      );
      throw new Error("You do not have permission to create personas");
    }
  }

  return await initStudyDb(
    name,
    type,
    user.id,
    user.selectedTeamId,
    undefined,
    benchmarkSourceId ?? null,
    locale,
  );
}

/**
 * Initialize a new Live Session study record in the database.
 * @throws Error if user has no selected team
 * @returns The created study and live session record payload
 */
export async function initLiveSession(
  name: string,
  context?: {
    goal: string;
    researchQuestions: string[];
    hypotheses: string[];
    participantCount?: number;
  },
  guideFileId?: string,
) {
  const user = await requireAuth();

  if (!user.selectedTeamId) {
    logger.warn("User attempted to initialize live session without team", {
      userId: user.id,
    });
    throw new Error("Please select a team before creating a study");
  }

  // First create the generic Study record
  const study = await initStudyDb(
    name,
    "LIVE_SESSION",
    user.id,
    user.selectedTeamId,
    context, // Persist the initial context in Study.jobData
  );

  // Create the specified number of Live Session records (one per participant)
  const participantCount = Math.max(
    1,
    Math.min(context?.participantCount || 1, 24),
  );
  const liveSessions = [];
  for (let i = 0; i < participantCount; i++) {
    const sessionName =
      participantCount > 1 ? `Participant ${i + 1}` : undefined;
    const liveSession = await initLiveSessionDb(
      study.id,
      guideFileId,
      sessionName,
    );
    liveSessions.push(liveSession);
  }

  return { study, liveSession: liveSessions[0], liveSessions };
}

/**
 * Create N LiveSession records for an existing study.
 * Each session generates unique Interviewer, Participant, and Observer links.
 */
export async function createLiveSessionRecords(
  studyId: string,
  count: number = 1,
) {
  const user = await requireAuth();

  if (!user.selectedTeamId) {
    throw new Error("Please select a team before creating sessions");
  }

  await requireStudyAccess(studyId, user.id);

  const participantCount = Math.max(1, Math.min(count, 24));

  // Balance check: verify team can afford all sessions
  const team = await getTeam(user.selectedTeamId);
  const perSessionCost = getEffectiveCostCents(
    team?.companyId
      ? COMPANY_LIVE_SESSION_COST_CENTS
      : PERSONAL_LIVE_SESSION_COST_CENTS,
  );
  const totalCost = perSessionCost * participantCount;

  if (!team || (!isBillingFree() && (team?.balanceCents ?? 0) < totalCost)) {
    throw new Error(
      `Insufficient funds. Creating ${participantCount} session(s) costs $${(totalCost / 100).toFixed(2)}.`,
    );
  }

  const liveSessions = [];
  for (let i = 0; i < participantCount; i++) {
    const sessionName =
      participantCount > 1 ? `Participant ${i + 1}` : undefined;
    const liveSession = await initLiveSessionDb(
      studyId,
      undefined,
      sessionName,
    );
    liveSessions.push(liveSession);
  }

  // Charge for the sessions
  if (totalCost > 0) {
    await addTeamBalance({
      teamId: user.selectedTeamId,
      amountCents: -totalCost,
      byUserId: user.id,
      reason: `consume_live_sessions_${participantCount}`,
    });
  }

  return liveSessions;
}

/**
 * Create an Interview record and N InterviewSession records.
 * Called during form submission, before queueing the AI job.
 */
export async function createInterviewRecords(
  studyId: string,
  count: number = 1,
  endDate?: Date,
  startDate?: Date,
) {
  const user = await requireAuth();

  if (!user.selectedTeamId) {
    throw new Error("Please select a team before creating sessions");
  }

  await requireStudyAccess(studyId, user.id);

  const sessionCount = Math.max(1, Math.min(count, 24));

  const res = await fetch(
    `${process.env.DB_WORKER_URL}/api/study/interview/init`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        studyId,
        sessionCount,
        endDate: endDate?.toISOString(),
        startDate: startDate?.toISOString(),
      }),
    },
  );

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.message || "Failed to create interview records");
  }

  const { data } = await res.json();
  return data;
}

/**
 * Attach an uploaded guide file to a Live Session.
 */
export async function attachLiveSessionGuide(
  studyId: string,
  file: { name: string; key: string; size: number; type: string },
) {
  const user = await requireAuth();
  await requireStudyAccess(studyId, user.id);
  return await attachLiveSessionGuideDb(studyId, file);
}

/**
 * Creates a reaction tag for a Live Session (e.g. BUG, IDEA)
 */
export async function createLiveSessionTag(
  liveSessionId: string,
  tagType: "BUG" | "IDEA" | "PAIN_POINT" | "INSIGHT",
  timestamp: number,
  screenshotKey?: string | null,
) {
  const user = await requireAuth();
  await requireLiveSessionAccess(liveSessionId, user.id);
  return await createLiveSessionTagDb(
    liveSessionId,
    user.id,
    tagType,
    timestamp,
    screenshotKey,
  );
}

/**
 * Creates a timestamped note for a Live Session
 */
export async function createLiveSessionNote(
  liveSessionId: string,
  text: string,
  timestamp: number,
  screenshotKey?: string | null,
) {
  const user = await requireAuth();
  await requireLiveSessionAccess(liveSessionId, user.id);
  return await createLiveSessionNoteDb(
    liveSessionId,
    user.id,
    text,
    timestamp,
    screenshotKey,
  );
}

/**
 * Generates a presigned PUT URL for uploading a live session screenshot to S3.
 */
export async function getLiveSessionScreenshotUploadUrl(
  liveSessionId: string,
  fileName: string,
  teamId: string,
  studyId: string,
) {
  const user = await requireAuth();
  await requireLiveSessionAccess(liveSessionId, user.id);
  const key = `studies/${teamId}/${studyId}/live-sessions/${liveSessionId}/screenshots/${fileName}`;
  const uploadUrl = await generatePresignedPutUrl(
    key,
    "image/jpeg",
    PRESIGNED_URL_EXPIRY_SECONDS,
  );
  return { uploadUrl, key };
}

/**
 * Sends a message in the Backroom chat (visible only to observers and interviewer)
 */
export async function createBackroomMessage(
  liveSessionId: string,
  text: string,
  timestamp: number,
) {
  const user = await requireAuth();
  await requireLiveSessionAccess(liveSessionId, user.id);
  return await createBackroomMessageDb(liveSessionId, user.id, text, timestamp);
}

/**
 * Retrieves all backroom chat messages for a live session
 */
export async function getBackroomMessages(liveSessionId: string) {
  const user = await requireAuth();
  await requireLiveSessionAccess(liveSessionId, user.id);
  return await getBackroomMessagesDb(liveSessionId);
}

/**
 * Updates the status of a live session (SCHEDULED → LIVE → ENDED → PROCESSING → COMPLETED)
 */
export async function updateLiveSessionStatus(
  liveSessionId: string,
  status: "SCHEDULED" | "LIVE" | "ENDED" | "PROCESSING" | "COMPLETED",
) {
  const user = await requireAuth();
  await requireLiveSessionAccess(liveSessionId, user.id);
  const now = new Date().toISOString();
  const startedAt =
    status === "LIVE" ? now : status === "SCHEDULED" ? null : undefined;
  const endedAt = status === "ENDED" ? now : undefined;
  return await updateLiveSessionStatusDb(
    liveSessionId,
    status,
    startedAt,
    endedAt,
  );
}

/**
 * Records the moment the interviewer clicked "Start Session" (recording begins).
 */
export async function setLiveSessionRecordingStarted(liveSessionId: string) {
  const user = await requireAuth();
  await requireLiveSessionAccess(liveSessionId, user.id);
  return await setLiveSessionRecordingStartedAtDb(liveSessionId);
}

/**
 * Gets full details of a live session (for post-session output page)
 */
export async function getLiveSessionDetails(liveSessionId: string) {
  const user = await requireAuth();
  await requireLiveSessionAccess(liveSessionId, user.id);
  return await getLiveSessionDetailsDb(liveSessionId);
}

/**
 * Polls live session data for a study without triggering a full page refresh.
 * Returns only the session list (with recording presigned URLs) so that
 * unchanged parts of the page (e.g. avatar images) are not re-rendered.
 */
export async function pollLiveStudySessions(studyId: string) {
  const user = await requireAuth();

  // Fetch the study (includes liveSessions via DB worker)
  const study = await getStudy(studyId, user.id, StudyType.LIVE_SESSION);
  if (!study) return [];

  const sessions: any[] = study.liveSessions || [];

  // Generate presigned URLs for any session recordings
  const recordingKeys = sessions
    .map((s: any) => s.recordingKey)
    .filter((key: unknown): key is string => !!key);

  if (recordingKeys.length === 0) {
    return sessions.map((s: any) => ({ ...s, recordingUrl: null }));
  }

  const { getPresignedUrlsBatch } =
    await import("@/apps/nextjs-app/lib/actions/s3-actions");
  const recordingPresignedUrls = await getPresignedUrlsBatch(recordingKeys);
  const recordingKeyToUrl = new Map<string, string>();
  recordingKeys.forEach((key: string, i: number) => {
    recordingKeyToUrl.set(key, recordingPresignedUrls[i]);
  });

  return sessions.map((s: any) => ({
    ...s,
    recordingUrl: s.recordingKey
      ? recordingKeyToUrl.get(s.recordingKey) || null
      : null,
  }));
}

/**
 * Renames a live session
 */
export async function renameLiveSession(
  liveSessionId: string,
  name: string,
): Promise<ActionResult> {
  const user = await requireAuth();
  try {
    await requireLiveSessionManageAccess(liveSessionId, user.id);
    await renameLiveSessionDb(liveSessionId, name);
    return actionSuccess(undefined);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes("creator or a team admin")
    ) {
      return actionError(error.message);
    }
    return actionError("Failed to rename session");
  }
}

/**
 * Deletes a live session
 */
export async function deleteLiveSessionAction(
  liveSessionId: string,
): Promise<ActionResult> {
  const user = await requireAuth();
  try {
    await requireLiveSessionManageAccess(liveSessionId, user.id);

    // Get session details before deleting (for refund check)
    const sessionDetails = await getLiveSessionDetailsDb(liveSessionId);
    const isScheduled = sessionDetails?.status === "SCHEDULED";
    const study = sessionDetails?.study;
    const teamId = study?.teamId;
    const companyId = study?.team?.companyId;

    // Delete the session
    await deleteLiveSessionDb(liveSessionId);

    // Refund if the session was never started
    if (isScheduled && teamId) {
      const refundAmount = getEffectiveCostCents(
        companyId
          ? COMPANY_LIVE_SESSION_COST_CENTS
          : PERSONAL_LIVE_SESSION_COST_CENTS,
      );
      if (refundAmount > 0) {
        try {
          await addTeamBalance({
            teamId,
            amountCents: refundAmount,
            byUserId: user.id,
            reason: "refund_session",
          });
          logger.info("Refunded live session deletion", {
            liveSessionId,
            teamId,
            refundAmount,
          });
        } catch (refundError) {
          logger.error("Failed to refund live session deletion", {
            liveSessionId,
            teamId,
            error: refundError,
          });
        }
      }
    }

    return actionSuccess(undefined);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes("creator or a team admin")
    ) {
      return actionError(error.message);
    }
    return actionError("Failed to delete session");
  }
}

// ==========================================
// Exported Functions: Study Upload URLs
// ==========================================

/**
 * Generate presigned PUT URLs for uploading study files.
 * @throws Error if file count exceeds team limit or URL generation fails
 * @returns Array of presigned URL objects with fileName, fileType, uploadURL, and key
 */
export async function getStudyUploadUrls(
  studyId: string,
  fileMetadata: Array<{ name: string; size: number; type: string }>,
) {
  const user = await requireAuth();
  logger.debug("Generating presigned URLs for study upload", {
    userId: user.id,
    teamId: user.selectedTeamId,
    studyId,
    fileCount: fileMetadata.length,
  });

  return generateUploadUrls(user, studyId, fileMetadata);
}

/**
 * Generate presigned PUT URLs for file uploads with validation.
 * @throws Error if studyId is missing, fileMetadata is invalid, or URL generation fails
 * @returns Array of presigned URL objects with fileName, fileType, uploadURL, and key
 */
export async function putPresignedUrls(
  fileMetadata: Array<{ name: string; type: string; size: number }>,
  studyId: string,
) {
  const user = await requireAuth();

  // Additional validation for this endpoint
  if (!studyId) {
    logger.error("putPresignedUrls called without studyId (hard enforcement)", {
      userId: user.id,
    });
    throw new Error("studyId is required");
  }
  if (!Array.isArray(fileMetadata) || fileMetadata.length === 0) {
    logger.error("putPresignedUrls called with invalid file metadata", {
      userId: user.id,
      studyId,
    });
    throw new Error("fileMetadata must be a non-empty array");
  }
  if (fileMetadata.some((f) => !f.name || !f.type || !f.size)) {
    logger.error("putPresignedUrls called with incomplete file metadata", {
      userId: user.id,
      studyId,
      fileMetadata,
    });
    throw new Error("Each file must have name, type, and size");
  }

  logger.debug("Generating presigned URLs for file upload", {
    userId: user.id,
    fileCount: fileMetadata.length,
    studyId,
  });

  return generateUploadUrls(user, studyId, fileMetadata);
}

// ==========================================
// Exported Functions: Study Finalization
// ==========================================

/**
 * Finalize a study with uploaded files and job data.
 * @throws Error if studyId is invalid or database operation fails
 * @returns The finalized study data
 */
export async function finalizeStudy(studyId: string, data: FinalizeStudyData) {
  if (!studyId || typeof studyId !== "string" || studyId.trim() === "") {
    throw new Error("studyId is required");
  }
  // data expected: { studyId, files, jobData }
  return await finalizeStudyDb(studyId, data.files, data.jobData);
}

/**
 * Finalize a study, queue it for processing, and consume a team credit.
 * Validates team selection, credits, and study type before processing.
 * @returns ActionResult indicating success, or redirects to /studies on success
 */
// Overloads for stricter payloads per study kind
export async function finalizeAndQueueStudy(
  kind: "cognitive_walkthrough",
  studyId: string,
  payload: CognitiveWalkthroughPayloadV2 & {
    files: NonNullable<CognitiveWalkthroughPayloadV2["files"]>;
  },
): Promise<ActionResult | never>;
export async function finalizeAndQueueStudy(
  kind: "heuristic_evaluation",
  studyId: string,
  payload: HeuristicEvaluationPayloadV2 & {
    files: NonNullable<HeuristicEvaluationPayloadV2["files"]>;
  },
): Promise<ActionResult | never>;
export async function finalizeAndQueueStudy(
  kind: "persona",
  studyId: string,
  payload: PersonaPayloadV2,
): Promise<ActionResult | never>;
export async function finalizeAndQueueStudy(
  kind: "qual_analysis",
  studyId: string,
  payload: QualAnalysisPayloadV2,
): Promise<ActionResult | never>;
export async function finalizeAndQueueStudy(
  kind: "contextual_inquiry",
  studyId: string,
  payload: ContextualInquiryPayloadV2,
): Promise<ActionResult | never>;
export async function finalizeAndQueueStudy(
  kind: "live_session",
  studyId: string,
  payload: LiveSessionPayloadV2,
): Promise<ActionResult | never>;
export async function finalizeAndQueueStudy(
  kind: "interview",
  studyId: string,
  payload: InterviewPayloadV2,
): Promise<ActionResult | never>;
export async function finalizeAndQueueStudy(
  kind: StudyKind,
  studyId: string,
  payload:
    | CWPayloadWithFiles
    | HEPayloadWithFiles
    | PersonaPayloadV2
    | QualAnalysisPayloadV2
    | ContextualInquiryPayloadV2
    | LiveSessionPayloadV2
    | InterviewPayloadV2,
) {
  // Authentication - outside try/catch since it redirects on failure
  const user = await requireAuth();

  // Validate team selection
  if (!user.selectedTeamId) {
    logger.warn(`User has no selected team for ${kind} (finalize phase)`, {
      userId: user.id,
      studyId,
    });
    return actionError("Please select a team before running the study.");
  }

  // Validate team balance
  const team = await getTeam(user.selectedTeamId);
  const config = STUDY_CONFIG[kind];
  const perSessionCost = getEffectiveCostCents(
    team?.companyId ? config.companyCostCents : config.personalCostCents,
  );

  // For live/interview studies, charge per-session × initial session count
  let sessionMultiplier = 1;
  if (kind === "live_session") {
    const livePayload = payload as LiveSessionPayloadV2 & {
      participantCount?: number;
    };
    sessionMultiplier = Math.max(
      1,
      Math.min(livePayload.participantCount || 1, 24),
    );
  } else if (kind === "interview") {
    // Interview sessions are created via createInterviewRecords before finalize.
    // We need to count them from the study data.
    try {
      const studyData = await getStudy(studyId, user.id, StudyType.INTERVIEW);
      const interviewSessions = studyData?.interviews?.[0]?.sessions || [];
      sessionMultiplier = Math.max(1, interviewSessions.length);
    } catch {
      sessionMultiplier = 1;
    }
  }

  const totalCostCents = perSessionCost * sessionMultiplier;
  if (!team || (!isBillingFree() && (team?.balanceCents ?? 0) < totalCostCents)) {
    logger.warn(`Team lacks funds for ${kind} (finalize phase)`, {
      userId: user.id,
      teamId: user.selectedTeamId,
      studyId,
      totalCostCents,
      sessionCount: sessionMultiplier,
    });
    return actionError("Your team doesn't have enough funds.");
  }

  // Validate study type configuration (config already resolved above)
  if (!config?.type) {
    logger.error("Unrecognized study type in finalizeAndQueueStudy", {
      userId: user.id,
      studyId,
      kind,
    });
    return actionError("Invalid study type");
  }

  const taskType = config.type;
  const allowedTypeCheck = TaskV2Enum.safeParse(taskType);
  if (!allowedTypeCheck.success) {
    logger.error("Study type not allowed by TaskV2Enum", {
      userId: user.id,
      studyId,
      kind,
      type: taskType,
    });
    return actionError("Invalid study type");
  }

  try {
    // Retrieve study metadata to read its locale
    const studyRecord = await getStudy(studyId, user.id, StudyType.UNKNOWN);
    const locale = studyRecord?.locale || "en";

    // Build payload based on study kind
    const jobBase: JobEnvelopeBase = {
      studyId,
      userId: user.id,
      teamId: user.selectedTeamId,
      companyId: team?.companyId || null,
      locale,
    };

    const jobDataResult = buildStudyJobData(kind, jobBase, payload);
    if (!jobDataResult.success) {
      logger.error("Failed to build job data in finalizeAndQueueStudy", {
        userId: user.id,
        studyId,
        kind,
        error: jobDataResult.error,
      });
      return actionError("Invalid job data");
    }
    const { jobData } = jobDataResult;

    try {
      parseJobEnvelope(jobData);
    } catch (e) {
      logger.error("Invalid v2 jobData on finalize", {
        studyId,
        userId: user.id,
        kind,
        error: (e as Error)?.message,
      });
      return actionError("Invalid job data");
    }

    // Persist uploaded files according to study kind
    const filesToPersist = getFilesToPersist(kind, payload);

    try {
      await updateStudyTeam(studyId, user.selectedTeamId, user.id);
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error("Failed to update study team prior to finalize", {
        userId: user.id,
        studyId,
        teamId: user.selectedTeamId,
        error: err.message,
      });
      return actionError(err.message || "Failed to update study team");
    }

    await finalizeStudy(studyId, {
      studyId,
      files: filesToPersist,
      jobData,
    });

    // Queue the study for processing
    const resp = await addJobToQueue(jobData);
    if (!resp.success) {
      logger.error(`Failed to enqueue ${kind} after finalize`, {
        userId: user.id,
        studyId,
        error: resp.error,
      });
      return actionError("Failed to enqueue job");
    }

    // Consume balance from the team for this study
    // For live/interview, charge per-session × count
    if (totalCostCents > 0) {
      if (
        (kind === "live_session" || kind === "interview") &&
        sessionMultiplier > 1
      ) {
        await addTeamBalance({
          teamId: user.selectedTeamId!,
          amountCents: -totalCostCents,
          byUserId: user.id,
          reason: `consume_study_${sessionMultiplier}_sessions`,
        });
      } else {
        await consumeTeamBalanceByStudy(studyId, user.id);
      }
    }
    logger.info(`${config.logLabel} finalized & queued`, {
      userId: user.id,
      studyId,
      messageId: resp.data?.messageId,
      heuristic:
        kind === "heuristic_evaluation"
          ? (payload as HEPayloadWithFiles).heuristic
          : undefined,
    });

    // Send email alert if the study has more screens than the warning threshold
    // This is for heuristic_evaluation and cognitive_walkthrough studies only
    if (
      (kind === "heuristic_evaluation" || kind === "cognitive_walkthrough") &&
      filesToPersist.length > LONG_FLOW_WARNING_THRESHOLD
    ) {
      // Fire-and-forget: don't block the user flow for email sending
      sendLongFlowAlert({
        userId: user.id,
        userEmail: user.email || "unknown",
        userName: user.name || null,
        teamId: user.selectedTeamId ?? null,
        teamName: team?.name || null,
        companyName: null, // Company name not readily available, companyId is in team
        studyId,
        studyName:
          (payload as CWPayloadWithFiles | HEPayloadWithFiles).name ||
          "Unnamed Study",
        studyType: kind,
        screenCount: filesToPersist.length,
      }).catch((err) => {
        // Silently log any errors - don't fail the study
        logger.error("Failed to send long flow alert (caught)", {
          studyId,
          error: err?.message,
        });
      });
    }
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error(`Error finalizing & queueing ${kind}`, {
      studyId,
      userId: user.id,
      error: err.message,
      stack: err.stack,
    });
    return actionError("Internal server error");
  }
  redirect("/studies");
}

// ==========================================
// Exported Functions: Study Retry
// ==========================================

/**
 * Retry a failed study by re-queuing its job.
 * @returns ActionResult indicating success or failure with error message
 */
export async function retryStudy(studyId: string) {
  if (!studyId || typeof studyId !== "string" || studyId.trim() === "") {
    logger.error("retryStudy called with invalid studyId", { studyId });
    return actionError("studyId is required");
  }

  let user;
  try {
    user = await requireAuth();

    logger.debug("Starting study retry", {
      userId: user.id,
      studyId,
    });

    // Get the study (type is only used for logging, pass UNKNOWN since we don't know yet)
    const study = await getStudy(studyId, user.id, StudyType.UNKNOWN);

    let jobData: JobEnvelopeV2;
    const stored = study.jobData || {};

    try {
      parseJobEnvelope(stored);
    } catch (e) {
      logger.error("Invalid v2 jobData on retry", {
        studyId,
        userId: user.id,
        error: (e as Error)?.message,
      });
      throw new Error("Invalid v2 jobData on retry");
    }

    // Get companyId from team if not already in stored jobData
    const companyId =
      stored?.companyId || (await getTeam(study.teamId!))?.companyId || null;

    const task = (study.type || "").toLowerCase() as StudyKind;
    const basePayload = stored?.payload || { files: study.files || [] };
    const jobBase: JobEnvelopeBase = {
      studyId: study.id,
      userId: user.id,
      teamId: study.teamId,
      companyId,
      retry: true,
      locale: study.locale || "en",
    };

    if (task === "heuristic_evaluation") {
      const hePayload: HeuristicEvaluationPayloadV2 = {
        ...basePayload,
        heuristic:
          (basePayload as HeuristicEvaluationPayloadV2)?.heuristic || "",
      };
      jobData = buildJobEnvelope(jobBase, task, hePayload);
    } else if (task === "persona") {
      jobData = buildJobEnvelope(
        jobBase,
        task,
        basePayload as PersonaPayloadV2,
      );
    } else if (task === "qual_analysis") {
      jobData = buildJobEnvelope(
        jobBase,
        task,
        basePayload as QualAnalysisPayloadV2,
      );
    } else if (task === "contextual_inquiry") {
      jobData = buildJobEnvelope(
        jobBase,
        task,
        basePayload as ContextualInquiryPayloadV2,
      );
    } else if (task === "live_session") {
      jobData = buildJobEnvelope(
        jobBase,
        task,
        basePayload as LiveSessionPayloadV2,
      );
    } else if (task === "interview") {
      jobData = buildJobEnvelope(
        jobBase,
        task,
        basePayload as InterviewPayloadV2,
      );
    } else {
      jobData = buildJobEnvelope(
        jobBase,
        "cognitive_walkthrough",
        basePayload as CognitiveWalkthroughPayloadV2,
      );
    }

    // Add the job to the queue
    const response = await addJobToQueue(jobData);

    if (!response.success) {
      logger.error("Failed to add retry job to queue", {
        userId: user.id,
        studyId,
        error: response.error,
      });
    }

    logger.info("Study retry job added to queue", {
      userId: user.id,
      studyId,
      studyType: study.type,
      messageId: response.success ? response.data?.messageId : undefined,
      success: response.success,
    });

    // TODO: This should be one call to the database worker
    await updateAttempts(studyId);
    await updateStatus(studyId, STUDY_STATUS_PENDING);

    revalidatePath("/studies");
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error("Error retrying study", {
      userId: user?.id,
      studyId,
      error: err.message,
      stack: err.stack,
    });
    return actionError("Failed to retry study. Please try again.");
  }

  // Do not redirect; let caller handle UI refresh/state.
  return actionSuccess();
}

// ==========================================
// Exported Functions: Study Cleanup
// ==========================================

/**
 * Clean up an orphaned study that was created but never finalized.
 * This is used in form error handlers to delete studies when file upload fails.
 */
export async function cleanupOrphanedStudy(studyId: string) {
  if (!studyId || typeof studyId !== "string" || studyId.trim() === "") {
    logger.error("cleanupOrphanedStudy called with invalid studyId", {
      studyId,
    });
    return;
  }

  let user;
  try {
    user = await requireAuth();
  } catch {
    // If auth fails during cleanup, log and exit silently - we don't want to throw
    // during error handling
    logger.error("cleanupOrphanedStudy called without authenticated user");
    return;
  }

  logger.info("Cleaning up orphaned study", {
    studyId,
    userId: user.id,
  });

  const success = await deleteStudySilent(studyId, user.id);

  if (success) {
    logger.info("Successfully cleaned up orphaned study", {
      studyId,
      userId: user.id,
    });
  }
  // deleteStudySilent handles its own error logging, so we don't need additional error handling here
}

// ==========================================
// Exported Functions: Heuristic Families
// ==========================================

/**
 * List heuristic families visible to the current user's company.
 * @throws Error if authentication fails or data fetch fails
 * @returns Array of heuristic family records
 */
export async function listMyHeuristicFamilies() {
  await requireAuth();

  // Get the user's company via their email domain (same approach as library page)
  const domainInfo = await getCompanyByMyDomain();
  const companyId = domainInfo?.company?.id || null;

  // Fetch heuristic families visible to this company (includes global and company-specific)
  return await listHeuristicFamilies(companyId);
}

// ==========================================
// Exported Functions: Live Session Queueing
// ==========================================

/**
 * Queue a completed live session recording for AI processing.
 * This is designed to be called by an unauthenticated webhook,
 * so it retrieves the necessary context from the database instead of auth session.
 *
 * @param liveSessionId The ID of the Live Session
 * @param fileKey The S3 key of the recording
 * @param fileSize The byte size of the recording
 */
export async function queueLiveSessionAIProcessing(
  liveSessionId: string,
  fileKey: string,
  fileSize: number,
) {
  try {
    // 1. Finalize recording in DB via db-worker (creates File and returns study info)
    const {
      studyId,
      userId,
      teamId,
      jobData: initialJobData,
    } = await finalizeLiveSessionRecordingDb(liveSessionId, fileKey, fileSize);

    // 2. Build Job envelope
    const jobBase: JobEnvelopeBase = {
      studyId,
      userId,
      teamId,
    };

    const payload: LiveSessionPayloadV2 = {
      liveSessionId,
      name: initialJobData?.name || "Live Session Recording",
      goal: initialJobData?.goal,
      researchQuestions: initialJobData?.researchQuestions,
      hypotheses: initialJobData?.hypotheses,
      files: [
        {
          name: "recording.mp4",
          key: fileKey,
          size: fileSize,
          type: "video/mp4",
        },
      ],
      contextFiles: [],
    };

    const jobData = buildJobEnvelope(jobBase, "live_session", payload);

    try {
      parseJobEnvelope(jobData);
    } catch (e) {
      logger.error("Invalid v2 jobData for live session", {
        studyId,
        userId,
        error: (e as Error)?.message,
      });
      throw new Error("Invalid job data");
    }

    // 3. Queue the job
    const resp = await addJobToQueue(jobData);
    if (!resp.success) {
      logger.error(`Failed to enqueue live_session`, {
        userId,
        studyId,
        error: resp.error,
      });
      throw new Error("Failed to enqueue job");
    }

    // 4. Balance is NOT consumed here — transcription is free.
    // Balance is consumed when the user explicitly runs full analysis
    // via runLiveStudyAnalysis().

    logger.info(
      "Live Session recording finalized and queued for AI processing",
      {
        liveSessionId,
        studyId,
        userId,
        messageId: resp.data?.messageId,
      },
    );
  } catch (error) {
    logger.error("Error in queueLiveSessionAIProcessing", {
      liveSessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

// ==========================================
// Run analysis across all live sessions
// ==========================================

/**
 * Formats a timestamp in seconds to mm:ss.
 */
function fmtTimestamp(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * Queues a qualitative analysis job for a live-session study, enriching
 * the context with tags, notes, and transcripts from all sessions.
 *
 * Uses `qual_analysis` type (not `live_session`) so the AI worker goes
 * straight into the qualitative-analysis pipeline rather than the
 * guide-mode / recording-mode dual-path logic.
 */
export async function runLiveStudyAnalysis(
  studyId: string,
): Promise<ActionResult> {
  const user = await requireAuth();
  const userId = user.id;

  try {
    // 1. Fetch study (includes liveSessions with tags/notes, files, and jobData)
    const study = await getStudy(studyId, userId, StudyType.LIVE_SESSION);
    if (!study) {
      return actionError("Study not found");
    }

    const sessions: any[] = (study as any).liveSessions || [];
    const studyFiles: any[] = (study as any).files || [];
    const jobData = (study as any).jobData ?? {};
    const qa = (study as any).qualitativeAnalysis;
    const teamId: string = (study as any).teamId;

    // 2. Verify all sessions are complete
    const allComplete =
      sessions.length > 0 &&
      sessions.every(
        (s: any) =>
          s.status === "ENDED" ||
          s.status === "PROCESSING" ||
          s.status === "COMPLETED",
      );
    if (!allComplete) {
      return actionError(
        "All sessions must be complete before running analysis",
      );
    }

    // 3. Collect recording files from File records (created by dev finalize or production webhook).
    const mediaTypes = new Set(["VIDEO", "AUDIO"]);
    const recordingFiles = studyFiles.filter((f: any) =>
      mediaTypes.has(f.fileType),
    );
    const contextDocFiles = studyFiles.filter(
      (f: any) => !mediaTypes.has(f.fileType),
    );

    if (recordingFiles.length === 0) {
      return actionError(
        "No recordings found. Sessions must have recordings before analysis.",
      );
    }

    // 4. Build enriched context from tags, notes, and transcripts
    const contextParts: string[] = [];

    for (const session of sessions) {
      const label = session.name || `Session ${sessions.indexOf(session) + 1}`;
      const sectionParts: string[] = [];

      // Transcript
      if (session.transcriptText) {
        sectionParts.push(`Transcript:\n${session.transcriptText}`);
      }

      // Tags
      const tags = session.tags || [];
      if (tags.length > 0) {
        const tagLines = tags.map(
          (t: any) =>
            `  - [${fmtTimestamp(t.timestamp)}] ${t.tagType}${t.user?.name ? ` (by ${t.user.name})` : ""}`,
        );
        sectionParts.push(`Tags:\n${tagLines.join("\n")}`);
      }

      // Notes
      const notes = session.notes || [];
      if (notes.length > 0) {
        const noteLines = notes.map(
          (n: any) =>
            `  - [${fmtTimestamp(n.timestamp)}] ${n.text}${n.user?.name ? ` (by ${n.user.name})` : ""}`,
        );
        sectionParts.push(`Notes:\n${noteLines.join("\n")}`);
      }

      if (sectionParts.length > 0) {
        contextParts.push(`=== ${label} ===\n${sectionParts.join("\n\n")}`);
      }
    }

    const enrichedContext = [
      jobData.context || "",
      contextParts.length > 0
        ? `\n\n--- Session Data ---\n\n${contextParts.join("\n\n")}`
        : "",
    ]
      .filter(Boolean)
      .join("");

    // 5. Build job envelope as qual_analysis (bypass live_session dual-mode)
    const jobBase: JobEnvelopeBase = {
      studyId,
      userId,
      teamId,
    };

    // Use the inferred goal from existing analysis if available, otherwise jobData.
    // If none exists, leave undefined so the AI worker infers one from the content.
    const goal = qa?.goal || qa?.inferredGoal || jobData.goal || undefined;

    const payload: QualAnalysisPayloadV2 = {
      name: (study as any).name || "Live Session Analysis",
      goal,
      researchQuestions: jobData.researchQuestions,
      hypotheses: jobData.hypotheses,
      discussionGuide: jobData.discussionGuide,
      context: enrichedContext || undefined,
      files: recordingFiles.map((f: any) => ({
        name: f.originalName || "recording.mp4",
        key: f.key,
        size: f.size || 0,
        type: f.fileType === "VIDEO" ? "video/mp4" : "audio/mpeg",
      })),
      contextFiles: contextDocFiles.map((f: any) => ({
        name: f.originalName || "document",
        key: f.key,
        size: f.size || 0,
        type: "application/pdf",
      })),
    };

    const envelope = buildJobEnvelope(jobBase, "qual_analysis", payload);

    try {
      parseJobEnvelope(envelope);
    } catch (e) {
      logger.error("Invalid v2 jobData for live study analysis", {
        studyId,
        userId,
        error: (e as Error)?.message,
      });
      return actionError("Invalid job data");
    }

    // 6. Queue the job
    const resp = await addJobToQueue(envelope);
    if (!resp.success) {
      logger.error("Failed to enqueue live study analysis", {
        userId,
        studyId,
        error: resp.error,
      });
      return actionError("Failed to queue analysis job");
    }

    // 7. Consume balance
    if (!isBillingFree()) {
      try {
        await consumeTeamBalanceByStudy(studyId, userId);
      } catch (e) {
        logger.error("Failed to consume team balance for live study analysis", {
          studyId,
          userId,
          error: (e as Error)?.message,
        });
      }
    }

    logger.info("Live study analysis queued successfully", {
      studyId,
      userId,
      sessionCount: sessions.length,
      recordingCount: recordingFiles.length,
      messageId: resp.data?.messageId,
    });

    return actionSuccess();
  } catch (error) {
    logger.error("Error in runLiveStudyAnalysis", {
      studyId,
      error: error instanceof Error ? error.message : String(error),
    });
    return actionError("An unexpected error occurred");
  }
}

// ==========================================
// Exported Functions: Interview Analysis
// ==========================================

/**
 * Queue an analysis job for an Interview study.
 * Requires at least one completed session with messages.
 * Dispatches a `mode: "analyze"` interview job to the AI worker.
 */
export async function runInterviewAnalysis(
  studyId: string,
): Promise<ActionResult> {
  const user = await requireAuth();
  const userId = user.id;

  try {
    const study = await getStudy(studyId, userId, StudyType.INTERVIEW);
    if (!study) {
      return actionError("Study not found");
    }

    const teamId: string = (study as any).teamId;
    const jobData = (study as any).jobData ?? {};
    const qa = (study as any).qualitativeAnalysis;

    const jobBase: JobEnvelopeBase = {
      studyId,
      userId,
      teamId,
    };

    const goal = qa?.goal || qa?.inferredGoal || jobData.goal || undefined;

    const payload: InterviewPayloadV2 = {
      mode: "analyze",
      name: (study as any).name || "Interview Analysis",
      goal,
      researchQuestions: jobData.researchQuestions,
      hypotheses: jobData.hypotheses,
      context: jobData.context || undefined,
    };

    const envelope = buildJobEnvelope(jobBase, "interview", payload);

    try {
      parseJobEnvelope(envelope);
    } catch (e) {
      logger.error("Invalid v2 jobData for interview analysis", {
        studyId,
        userId,
        error: (e as Error)?.message,
      });
      return actionError("Invalid job data");
    }

    const resp = await addJobToQueue(envelope);
    if (!resp.success) {
      logger.error("Failed to enqueue interview analysis", {
        userId,
        studyId,
        error: resp.error,
      });
      return actionError("Failed to queue analysis job");
    }

    logger.info("Interview analysis queued successfully", {
      studyId,
      userId,
      messageId: resp.data?.messageId,
    });

    return actionSuccess();
  } catch (error) {
    logger.error("Error in runInterviewAnalysis", {
      studyId,
      error: error instanceof Error ? error.message : String(error),
    });
    return actionError("An unexpected error occurred");
  }
}

// ==========================================
// Exported Functions: TLDR Generation
// ==========================================

/**
 * Queue a TLDR generation job for an existing completed study.
 * Sets the study's tldrStatus to GENERATING and sends a lightweight
 * SQS message for the worker to pick up.
 */
export async function generateStudyTldr(
  studyId: string,
): Promise<ActionResult> {
  const user = await requireAuth();

  if (!studyId || typeof studyId !== "string" || studyId.trim() === "") {
    return actionError("studyId is required");
  }

  // Verify access
  try {
    await requireStudyAccess(studyId, user.id);
  } catch {
    return actionError("You do not have access to this study");
  }

  try {
    // Set status to GENERATING
    const { updateStudyTldrStatus } =
      await import("@/apps/nextjs-app/lib/db/data");
    await updateStudyTldrStatus(studyId, "GENERATING", user.id);

    const studyRecord = await getStudy(studyId, user.id, StudyType.UNKNOWN);
    const locale = studyRecord?.locale || "en";

    // Queue the job
    const jobData = {
      version: 2,
      studyId,
      userId: user.id,
      teamId: user.selectedTeamId ?? undefined,
      type: "generate_tldr",
      payload: {},
      locale,
    };

    const resp = await addJobToQueue(jobData);
    if (!resp.success) {
      // Revert status on failure
      await updateStudyTldrStatus(studyId, "PENDING", user.id);
      logger.error("Failed to enqueue TLDR generation", {
        studyId,
        userId: user.id,
        error: resp.error,
      });
      return actionError("Failed to start TLDR generation");
    }

    logger.info("TLDR generation queued", {
      studyId,
      userId: user.id,
      messageId: resp.data?.messageId,
    });

    return actionSuccess();
  } catch (error) {
    logger.error("Error in generateStudyTldr", {
      studyId,
      userId: user.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return actionError("An unexpected error occurred");
  }
}
