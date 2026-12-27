/**
 * Contextual Inquiry controller handlers.
 */

import { logger } from "@/apps/shared/logger.ts";
import { JobEnvelopeV2Schema } from "@/apps/shared/jobSchema.ts";
import {
  requireParam,
  sendSuccess,
  sendError,
  withErrorHandler,
} from "./utils.ts";
import {
  dbPostContextualInquiry,
  dbGetContextualInquiry,
} from "@/apps/db-worker/src/services/index.ts";
import type { ContextualInquiryData } from "@/apps/db-worker/src/services/shared/types.ts";

// ==================== Contextual Inquiry Endpoints ====================

export const getContextualInquiry = withErrorHandler(async (req, res) => {
  const studyId = requireParam(req, res, "studyId", "Study ID", "study-id");
  if (!studyId) return;

  const userId = requireParam(req, res, "userId", "User ID", "user-id");
  if (!userId) return;

  const data = await dbGetContextualInquiry(studyId, userId);
  sendSuccess(res, data);
}, "GET /contextual-inquiry");

export const postContextualInquiry = withErrorHandler(async (req, res) => {
  const data: ContextualInquiryData = req.body;
  const parsed = JobEnvelopeV2Schema.safeParse(data?.studyData);
  if (!parsed.success || parsed.data.type !== "contextual_inquiry") {
    logger.warn("POST /contextual-inquiry invalid v2 jobData", {
      issues: parsed.success ? ["Expected contextual_inquiry type"] : parsed.error.issues,
    });
    return sendError(res, "Invalid jobData");
  }

  if (!data || !data.result) {
    return sendError(res, "There is no data to process");
  }

  await dbPostContextualInquiry({
    studyData: parsed.data,
    result: data.result,
  });
  return sendSuccess(res);
}, "POST /contextual-inquiry");
