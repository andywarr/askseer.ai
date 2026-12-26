import { z } from "zod";

// ============================================================================
// Shared Evidence Reference
// ============================================================================

export const EvidenceRefSchema = z.object({
  sourceFileId: z.string().nullable().optional(),
  participant: z.string().nullable().optional(),
  timestamp: z.string().nullable().optional(), // e.g. "00:04:12" or "04:12"
  quote: z.string().nullable().optional(),
  keyframeKey: z.string().nullable().optional(),
});

export type EvidenceRef = z.infer<typeof EvidenceRefSchema>;

// ============================================================================
// 1. Affinity Diagram
// ============================================================================

export const AffinityNoteSchema = z.object({
  id: z.string(),
  observation: z.string(),
  category: z.string().nullable().optional(), // e.g. "breakdown", "workaround", "need", "behavior", "quote"
  evidence: z.array(EvidenceRefSchema).default([]),
});

export const AffinityGroupSchema = z.object({
  id: z.string(),
  title: z.string(),
  notes: z.array(AffinityNoteSchema).default([]),
});

export const AffinityThemeSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().nullable().optional(),
  groups: z.array(AffinityGroupSchema).default([]),
});

export const AffinityDiagramSchema = z.object({
  themes: z.array(AffinityThemeSchema).default([]),
});

export type AffinityNote = z.infer<typeof AffinityNoteSchema>;
export type AffinityGroup = z.infer<typeof AffinityGroupSchema>;
export type AffinityTheme = z.infer<typeof AffinityThemeSchema>;
export type AffinityDiagram = z.infer<typeof AffinityDiagramSchema>;

// ============================================================================
// 2. Sequence Model
// ============================================================================

export const SequenceStepSchema = z.object({
  id: z.string(),
  action: z.string(),
  intent: z.string(),
  isWorkaround: z.boolean().default(false),
  breakdowns: z.array(z.string()).default([]),
  evidence: z.array(EvidenceRefSchema).default([]),
});

export const SequenceSchema = z.object({
  id: z.string(),
  title: z.string(),
  trigger: z.string(),
  intent: z.string(),
  steps: z.array(SequenceStepSchema).default([]),
});

export const SequenceModelSchema = z.object({
  sequences: z.array(SequenceSchema).default([]),
});

export type SequenceStep = z.infer<typeof SequenceStepSchema>;
export type WorkSequence = z.infer<typeof SequenceSchema>;
export type SequenceModel = z.infer<typeof SequenceModelSchema>;

// ============================================================================
// 3. Flow Model
// ============================================================================

export const FlowActorTypeEnum = z.enum(["person", "system", "tool"]);

export const FlowActorSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: z.string(),
  type: FlowActorTypeEnum,
});

export const FlowEdgeSchema = z.object({
  id: z.string(),
  fromId: z.string(),
  toId: z.string(),
  label: z.string(),
  artifact: z.string().nullable().optional(),
  hasBreakdown: z.boolean().default(false),
  breakdownReason: z.string().nullable().optional(),
  evidence: z.array(EvidenceRefSchema).default([]),
});

export const FlowModelSchema = z.object({
  primaryActor: z.string(),
  actors: z.array(FlowActorSchema).default([]),
  flows: z.array(FlowEdgeSchema).default([]),
  breakdowns: z.array(z.string()).default([]),
});

export type FlowActor = z.infer<typeof FlowActorSchema>;
export type FlowEdge = z.infer<typeof FlowEdgeSchema>;
export type FlowModel = z.infer<typeof FlowModelSchema>;

// ============================================================================
// 4. Artifact Model
// ============================================================================

export const ArtifactTypeEnum = z.enum(["digital", "physical"]);

export const ArtifactItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  artifactType: ArtifactTypeEnum,
  purpose: z.string(),
  structure: z.string(),
  howUsed: z.string(),
  breakdowns: z.array(z.string()).default([]),
  workarounds: z.array(z.string()).default([]),
  keyframeKey: z.string().nullable().optional(),
  evidence: z.array(EvidenceRefSchema).default([]),
});

export const ArtifactModelSchema = z.object({
  artifacts: z.array(ArtifactItemSchema).default([]),
});

export type ArtifactItem = z.infer<typeof ArtifactItemSchema>;
export type ArtifactModel = z.infer<typeof ArtifactModelSchema>;

// ============================================================================
// 5. Cultural Model
// ============================================================================

export const CulturalCategoryEnum = z.enum([
  "policy",
  "organization",
  "peer",
  "customer",
  "norm",
]);

export const CulturalInfluencerSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: CulturalCategoryEnum,
  influence: z.string(),
  isConstraint: z.boolean().default(false),
  hasBreakdown: z.boolean().default(false),
  breakdownReason: z.string().nullable().optional(),
  evidence: z.array(EvidenceRefSchema).default([]),
});

export const CulturalModelSchema = z.object({
  coreRole: z.string(),
  influencers: z.array(CulturalInfluencerSchema).default([]),
  pressures: z.array(z.string()).default([]),
  norms: z.array(z.string()).default([]),
});

export type CulturalInfluencer = z.infer<typeof CulturalInfluencerSchema>;
export type CulturalModel = z.infer<typeof CulturalModelSchema>;

// ============================================================================
// 6. Physical / Environment Model
// ============================================================================

export const EnvironmentTypeEnum = z.enum(["physical", "digital", "hybrid"]);

export const PhysicalZoneSchema = z.object({
  id: z.string(),
  name: z.string(),
  tools: z.array(z.string()).default([]),
  activities: z.array(z.string()).default([]),
  constraints: z.array(z.string()).default([]),
});

export const MovementPathSchema = z.object({
  id: z.string(),
  fromZoneId: z.string(),
  toZoneId: z.string(),
  label: z.string(),
  hasBreakdown: z.boolean().default(false),
  breakdownReason: z.string().nullable().optional(),
});

export const PhysicalModelSchema = z.object({
  environmentType: EnvironmentTypeEnum,
  summary: z.string(),
  zones: z.array(PhysicalZoneSchema).default([]),
  movementPaths: z.array(MovementPathSchema).default([]),
  interruptions: z.array(z.string()).default([]),
  evidence: z.array(EvidenceRefSchema).default([]),
  insufficientEvidenceNote: z.string().nullable().optional(),
});

export type PhysicalZone = z.infer<typeof PhysicalZoneSchema>;
export type MovementPath = z.infer<typeof MovementPathSchema>;
export type PhysicalModel = z.infer<typeof PhysicalModelSchema>;

// ============================================================================
// 7. Per-Session Interpretation Notes
// ============================================================================

export const InterpretationCategoryEnum = z.enum([
  "observation",
  "breakdown",
  "workaround",
  "artifact",
  "cultural",
  "environment",
  "intent",
]);

export const InterpretationNoteItemSchema = z.object({
  timestamp: z.string(), // e.g. "00:02:15"
  timestampSeconds: z.number().nonnegative().nullable().optional(),
  speaker: z.string().nullable().optional(), // e.g. "Participant" | "Interviewer"
  spokenSummary: z.string().nullable().optional(),
  visualObservation: z.string(),
  category: InterpretationCategoryEnum.default("observation"),
  keyframeKey: z.string().nullable().optional(),
});

export const SessionInterpretationLogSchema = z.object({
  fileId: z.string().nullable().optional(),
  fileName: z.string(),
  participant: z.string().nullable().optional(),
  environmentType: EnvironmentTypeEnum.nullable().optional(),
  notes: z.array(InterpretationNoteItemSchema).default([]),
});

export const InterpretationNotesSchema = z.array(
  SessionInterpretationLogSchema,
);

export type InterpretationNoteItem = z.infer<
  typeof InterpretationNoteItemSchema
>;
export type SessionInterpretationLog = z.infer<
  typeof SessionInterpretationLogSchema
>;
export type InterpretationNotes = z.infer<typeof InterpretationNotesSchema>;

// ============================================================================
// Complete Contextual Inquiry Result
// ============================================================================

export const ContextualInquiryResultSchema = z.object({
  summary: z.string(),
  inferredGoal: z.string().nullable().optional(),
  inferredGuide: z.string().nullable().optional(),
  studyName: z.string().nullable().optional(),
  coverImageKey: z.string().nullable().optional(),
  affinityDiagram: AffinityDiagramSchema,
  sequenceModel: SequenceModelSchema,
  flowModel: FlowModelSchema,
  artifactModel: ArtifactModelSchema,
  culturalModel: CulturalModelSchema,
  physicalModel: PhysicalModelSchema,
  interpretationNotes: InterpretationNotesSchema.default([]),
});

export type ContextualInquiryResult = z.infer<
  typeof ContextualInquiryResultSchema
>;
