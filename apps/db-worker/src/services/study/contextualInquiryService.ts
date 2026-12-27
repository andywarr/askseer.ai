import prisma from "@/apps/db-worker/src/services/db.ts";
import { Prisma, StudyStatus } from "@prisma/client";
import { logger } from "@/apps/shared/logger.ts";
import { ContextualInquiryResultSchema } from "@/apps/shared/contextualInquirySchema.ts";
import {
  getUserMembershipIds,
  buildStudyVisibilityConditions,
} from "../shared/authorization.ts";
import { BadRequestError, ForbiddenError } from "../shared/errors.ts";
import type { ContextualInquiryData } from "../shared/types.ts";

// ============================================================================
// Contextual Inquiry CRUD
// ============================================================================

/**
 * Creates (or replaces on retry) a contextual inquiry report in a single transaction,
 * links any selected personas, marks the study COMPLETED, and creates a completion notification.
 */
export async function dbPostContextualInquiry(data: ContextualInquiryData) {
  const { studyData, result } = data;
  const { studyId } = studyData;
  const { goal, user, context, focusGuide, personas } = studyData.payload;

  const validatedResult = ContextualInquiryResultSchema.safeParse(result);
  if (!validatedResult.success) {
    logger.warn("Contextual inquiry result failed schema validation", {
      studyId,
      issues: validatedResult.error.issues,
    });
    throw BadRequestError("Invalid contextual inquiry result payload");
  }

  const parsed = validatedResult.data;

  try {
    await prisma.$transaction(async (tx) => {
      // Delete existing contextual inquiry if any (for re-runs)
      await tx.contextualInquiry.deleteMany({
        where: { studyId },
      });

      // Resolve linked personas by studyId or personaId
      const personaIdsToLink: string[] = [];
      if (personas && personas.length > 0) {
        const lookupStudyIds = personas
          .map((p) => p.studyId)
          .filter((id): id is string => Boolean(id));
        const lookupPersonaIds = personas
          .map((p) => p.personaId)
          .filter((id): id is string => Boolean(id));

        if (lookupStudyIds.length > 0 || lookupPersonaIds.length > 0) {
          const matchedPersonas = await tx.persona.findMany({
            where: {
              OR: [
                ...(lookupStudyIds.length > 0
                  ? [{ studyId: { in: lookupStudyIds } }]
                  : []),
                ...(lookupPersonaIds.length > 0
                  ? [{ id: { in: lookupPersonaIds } }]
                  : []),
              ],
            },
            select: { id: true },
          });
          const seen = new Set<string>();
          for (const p of matchedPersonas) {
            if (!seen.has(p.id)) {
              seen.add(p.id);
              personaIdsToLink.push(p.id);
            }
          }
        }
      }

      const contextualInquiry = await tx.contextualInquiry.create({
        data: {
          studyId,
          goal: goal || null,
          user: user || null,
          context: context || null,
          focusGuide: focusGuide || null,
          inferredGoal: parsed.inferredGoal || null,
          inferredGuide: parsed.inferredGuide || null,
          summary: parsed.summary || null,
          coverImageKey: parsed.coverImageKey || null,
          affinityDiagram:
            parsed.affinityDiagram as unknown as Prisma.InputJsonValue,
          sequenceModel:
            parsed.sequenceModel as unknown as Prisma.InputJsonValue,
          flowModel: parsed.flowModel as unknown as Prisma.InputJsonValue,
          artifactModel:
            parsed.artifactModel as unknown as Prisma.InputJsonValue,
          culturalModel:
            parsed.culturalModel as unknown as Prisma.InputJsonValue,
          physicalModel:
            parsed.physicalModel as unknown as Prisma.InputJsonValue,
          interpretationNotes:
            parsed.interpretationNotes as unknown as Prisma.InputJsonValue,
          ...(personaIdsToLink.length > 0
            ? {
                personas: {
                  create: personaIdsToLink.map((personaId) => ({ personaId })),
                },
              }
            : {}),
        },
      });

      // Update study status to COMPLETED and set generated name if needed
      const studyUpdateData: Record<string, unknown> = {
        status: StudyStatus.COMPLETED,
      };
      if (parsed.studyName) {
        const currentStudy = await tx.study.findUnique({
          where: { id: studyId },
          select: { name: true },
        });
        if (!currentStudy?.name?.trim()) {
          studyUpdateData.name = parsed.studyName;
        }
      }
      await tx.study.update({
        where: { id: studyId },
        data: studyUpdateData,
      });

      return contextualInquiry;
    });

    // Create notification outside transaction (non-critical)
    try {
      const study = await prisma.study.findUnique({
        where: { id: studyId },
        select: { name: true, createdByUserId: true },
      });

      if (study?.createdByUserId) {
        const themeCount = parsed.affinityDiagram.themes.length;
        await prisma.notification.create({
          data: {
            userId: study.createdByUserId,
            type: "STUDY_COMPLETE",
            title: `Contextual Inquiry complete: ${study.name || "Untitled"}`,
            message: `Your contextual inquiry identified ${themeCount} affinity theme${themeCount === 1 ? "" : "s"} and 5 work models.`,
            actionUrl: `/inquiry/${studyId}`,
          },
        });
      }
    } catch (notifError) {
      logger.warn("Failed to create completion notification", {
        studyId,
        error: (notifError as Error).message,
      });
    }

    logger.info("Contextual inquiry created successfully", {
      studyId,
      themes: parsed.affinityDiagram.themes.length,
      sequences: parsed.sequenceModel.sequences.length,
      artifacts: parsed.artifactModel.artifacts.length,
    });
  } catch (error) {
    logger.error("Failed to create contextual inquiry", {
      studyId,
      error: (error as Error).message,
    });
    throw error;
  }
}

/**
 * Get a contextual inquiry by study ID (with access control).
 * Returns the Study object with nested contextualInquiry.
 */
export async function dbGetContextualInquiry(studyId: string, userId: string) {
  const membershipIds = await getUserMembershipIds(userId);
  const visibilityConditions = buildStudyVisibilityConditions(
    userId,
    membershipIds.teamIds,
    membershipIds.companyIds,
    membershipIds.adminTeamIds,
    membershipIds.adminCompanyIds,
  );

  const study = await prisma.study.findFirst({
    where: {
      id: studyId,
      OR: visibilityConditions,
    },
    include: {
      files: true,
      createdByUser: {
        select: {
          id: true,
          name: true,
          email: true,
          image: true,
          imageKey: true,
          status: true,
        },
      },
      lastModifiedByUser: {
        select: {
          id: true,
          name: true,
          email: true,
          image: true,
          imageKey: true,
          status: true,
        },
      },
      team: {
        select: { id: true, companyId: true, isPersonal: true },
      },
      contextualInquiry: {
        include: {
          personas: {
            include: {
              persona: {
                select: {
                  id: true,
                  studyId: true,
                  name: true,
                  description: true,
                  photoFileId: true,
                  photoFile: { select: { key: true } },
                },
              },
            },
          },
        },
      },
    },
  });

  if (!study) {
    throw ForbiddenError("Study not found or access denied");
  }

  logger.info("Successfully fetched contextual inquiry", {
    studyId,
    userId,
    found: !!study?.contextualInquiry,
  });

  return study;
}
