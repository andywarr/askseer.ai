import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockResponsesCreate, mockFetch } = vi.hoisted(() => ({
  mockResponsesCreate: vi.fn(),
  mockFetch: vi.fn(),
}));

vi.mock("@/apps/shared/logger.ts", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../config.ts", () => ({
  config: {
    aws: {
      region: "us-east-1",
      accessKeyId: "test",
      secretAccessKey: "test",
      sqsQueueUrl: "https://sqs.test/q",
      bucketName: "test-bucket",
    },
    dbWorker: { url: "http://localhost:4000" },
    models: {
      heuristicEvaluation: "gpt-6.1-terra",
      cognitiveWalkthrough: "gpt-6.1-terra",
      persona: "gpt-6.3-astra",
      deduplication: "gpt-6-luna",
      qualitativeAnalysis: "gpt-6.3-astra",
      contextualInquiryVision: "gpt-6.1-terra",
      contextualInquiryConsolidation: "gpt-6.3-astra",
      diarization: "gpt-6-luna",
      transcription: "gpt-transcribe",
      imageGeneration: "gpt-image-2.6-flare",
    },
    qualitativeAnalysis: {
      reasoningEffort: "high",
      ensembleRuns: 1,
      consensusThreshold: 1,
    },
    processing: {
      heEvalConcurrency: 3,
      heMaxAttempts: 3,
      cwMaxAttempts: 3,
      presignedUrlExpiry: 3600,
    },
    sqs: {
      maxNumberOfMessages: 1,
      waitTimeSeconds: 20,
      visibilityTimeout: 3600,
    },
  },
}));

vi.mock("openai", () => ({
  default: class OpenAIMock {
    responses = { create: mockResponsesCreate };
    audio = { transcriptions: { create: vi.fn() } };
  },
  toFile: vi.fn(),
}));

vi.mock("../lib/s3Client.ts", () => ({
  getPresignedUrl: vi.fn().mockResolvedValue("https://s3.test/video.mp4"),
  uploadBufferToS3: vi
    .fn()
    .mockImplementation(({ key }: { key: string }) => Promise.resolve(key)),
}));

const mockGetFiles = vi.fn();
const mockAddContextualInquiry = vi.fn().mockResolvedValue(undefined);
const mockUpdateFileTranscript = vi.fn().mockResolvedValue(undefined);
const mockUpdateFileIdentifier = vi.fn().mockResolvedValue(undefined);

vi.mock("../lib/dbWorkerClient.ts", () => ({
  getFiles: (...args: unknown[]) => mockGetFiles(...args),
  addContextualInquiry: (...args: unknown[]) => mockAddContextualInquiry(...args),
  updateFileTranscript: (...args: unknown[]) => mockUpdateFileTranscript(...args),
  updateFileIdentifier: (...args: unknown[]) => mockUpdateFileIdentifier(...args),
}));

vi.mock("../lib/errorHandler.ts", () => ({
  handleProcessingError: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../lib/inference.ts", () => ({
  generateStudyName: vi.fn().mockResolvedValue("Invoice Reconciliation Inquiry"),
}));

vi.mock("./persona.ts", () => ({
  generatePersonaImage: vi.fn().mockResolvedValue({
    buffer: Buffer.from("fake-png"),
    contentType: "image/png",
  }),
}));

vi.mock("../lib/diarization.ts", () => ({
  diarizeTranscript: vi.fn((t: string) => Promise.resolve(t)),
}));

vi.mock("../lib/videoFrames.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/videoFrames.ts")>();
  const mockFrames = [
    {
      timestampSeconds: 15,
      timestampLabel: "00:00:15",
      buffer: Buffer.from("jpeg-1"),
    },
    {
      timestampSeconds: 90,
      timestampLabel: "00:01:30",
      buffer: Buffer.from("jpeg-2"),
    },
  ];
  return {
    ...actual,
    extractVideoKeyframes: vi.fn().mockResolvedValue(mockFrames),
    extractVideoKeyframesFromPath: vi.fn().mockResolvedValue(mockFrames),
    uploadNotableKeyframes: vi.fn().mockImplementation(
      async ({ fileId, frames }: { fileId: string; frames: Array<{ timestampLabel: string }> }) => {
        const map = new Map<string, string>();
        for (const f of frames) {
          map.set(f.timestampLabel, `studies/t1/s1/ci-frames/${fileId}-${f.timestampLabel}.jpg`);
        }
        return map;
      },
    ),
  };
});

vi.mock("./qualitativeAnalysis.ts", () => ({
  buildFileContent: vi.fn().mockResolvedValue(["--- Transcript/Document: plan.pdf ---\nResearch plan\n--- End ---"]),
  extractAudioFromVideo: vi.fn().mockResolvedValue(Buffer.from("mp3-data")),
  extractAudioFromVideoPath: vi.fn().mockResolvedValue(Buffer.from("mp3-data")),
  needsAudioExtraction: vi.fn().mockReturnValue(true),
  transcribeFile: vi
    .fn()
    .mockResolvedValue("[00:00:15] Participant: I copy invoice numbers into Excel first."),
  transcribeLargeFile: vi.fn().mockResolvedValue(""),
  WHISPER_MAX_BYTES: 25 * 1024 * 1024,
  WHISPER_SUPPORTED_EXTENSIONS: /\.(mp3|mp4|mov|webm)$/i,
}));

import {
  parseJobEnvelope,
  ContextualInquiryPayloadV2Schema,
  type JobEnvelopeV2_CI,
} from "@/apps/shared/jobSchema.ts";
import { ContextualInquiryResultSchema } from "@/apps/shared/contextualInquirySchema.ts";
import {
  PERSONAL_CONTEXTUAL_INQUIRY_COST_CENTS,
  COMPANY_CONTEXTUAL_INQUIRY_COST_CENTS,
  STUDY_PRICING,
} from "@/apps/shared/pricing.ts";
import {
  buildSessionInterpretationPrompt,
  buildContextualConsolidationPrompt,
} from "../prompts/contextualInquiry.ts";
import { buildTldrPrompt } from "./generateTldr.ts";
import {
  processContextualInquiry,
  sanitizeNullableString,
  sanitizeSpokenSummary,
} from "./contextualInquiry.ts";

function makeSessionVisionResponse(participant: string) {
  return {
    output_text: JSON.stringify({
      participantIdentifier: participant,
      environmentType: "digital",
      sessionSummary: `${participant} reconciles invoices across ERP and Excel.`,
      notes: [
        {
          timestamp: "00:00:15",
          speaker: "Participant",
          spokenSummary: "Copies vendor invoice ID into a side spreadsheet.",
          visualObservation: "Two windows side by side: ERP portal and Excel tracker.",
          category: "artifact",
          isNotableFrame: true,
        },
        {
          timestamp: "00:01:30",
          speaker: "Participant",
          spokenSummary: "Manual validation fails when line items lack PO codes.",
          visualObservation: "Red error banner appears in ERP; user opens Slack.",
          category: "breakdown",
          isNotableFrame: true,
        },
      ],
      sequenceObservations: ["Opens ERP -> exports CSV -> cross-checks in Excel"],
      flowObservations: ["Asks AP Manager in Slack for missing PO numbers"],
      artifactObservations: ["Local Excel Reconciliation Tracker used as workaround"],
      culturalObservations: ["Month-end close deadline creates approval pressure"],
      environmentObservations: ["Screen-share only: dual browser + Excel windows"],
    }),
  };
}

function makeConsolidationResponse(participants: string[]) {
  const firstP = participants[0];
  return {
    output_text: JSON.stringify({
      summary: "Analysts rely heavily on personal Excel trackers to bridge gaps in ERP invoice matching.",
      inferredGoal: "Understand how analysts reconcile monthly vendor invoices.",
      inferredGuide: "Observe invoice intake, PO validation, and exception escalations.",
      affinityDiagram: {
        themes: [
          {
            id: "theme-1",
            title: "Manual Workarounds Around ERP Gaps",
            description: "Users maintain parallel spreadsheets to prevent silent reconciliation errors.",
            groups: [
              {
                id: "group-1-1",
                title: "Spreadsheet Tracking",
                notes: [
                  {
                    id: "note-1-1-1",
                    observation: "Participants copy invoice IDs into a local Excel file before submission.",
                    category: "workaround",
                    evidence: [
                      {
                        participant: firstP,
                        timestamp: "00:00:15",
                        quote: "I copy invoice numbers into Excel first.",
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
      sequenceModel: {
        sequences: [
          {
            id: "seq-1",
            title: "Reconcile Vendor Invoice",
            trigger: "New vendor invoice arrives in inbox",
            intent: "Verify line items and approve payment before close",
            steps: [
              {
                id: "step-1-1",
                action: "Copy invoice number into personal Excel tracker",
                intent: "Keep an audit trail across browser refreshes",
                isWorkaround: true,
                breakdowns: ["ERP does not save draft reconciliation progress"],
                evidence: [
                  {
                    participant: firstP,
                    timestamp: "00:00:15",
                    quote: "I copy invoice numbers into Excel first.",
                  },
                ],
              },
            ],
          },
        ],
      },
      flowModel: {
        primaryActor: "Operations Analyst",
        actors: [
          { id: "actor-1", name: "Operations Analyst", role: "Primary user", type: "person" },
          { id: "actor-2", name: "ERP Portal", role: "Billing system", type: "system" },
          { id: "actor-3", name: "AP Manager", role: "Approver", type: "person" },
        ],
        flows: [
          {
            id: "flow-1",
            fromId: "actor-1",
            toId: "actor-3",
            label: "Escalates missing PO code via Slack",
            artifact: "Invoice PDF",
            hasBreakdown: true,
            breakdownReason: "Asynchronous Slack delays stall invoice approval",
            evidence: [{ participant: firstP, timestamp: "00:01:30", quote: null }],
          },
        ],
        breakdowns: ["Missing PO codes force out-of-band Slack escalations"],
      },
      artifactModel: {
        artifacts: [
          {
            id: "art-1",
            name: "Personal Excel Reconciliation Tracker",
            artifactType: "digital",
            purpose: "Track pending invoices and PO lookup status",
            structure: "Columns for Vendor, Invoice #, PO #, Status",
            howUsed: "Updated manually alongside the ERP browser tab",
            breakdowns: ["Gets out of sync when colleagues edit ERP directly"],
            workarounds: ["Color-codes rows pending Slack replies"],
            keyframeTimestamp: "00:00:15",
            keyframeParticipant: firstP,
            evidence: [{ participant: firstP, timestamp: "00:00:15", quote: null }],
          },
        ],
      },
      culturalModel: {
        coreRole: "Operations Analyst",
        influencers: [
          {
            id: "cult-1",
            name: "Finance Close Policy",
            category: "policy",
            influence: "Strict end-of-month cutoff pressures analysts to work around slow approvals.",
            isConstraint: true,
            hasBreakdown: true,
            breakdownReason: "Zero-tolerance audit policy conflicts with missing PO metadata.",
            evidence: [{ participant: firstP, timestamp: "00:01:30", quote: null }],
          },
        ],
        pressures: ["Strict month-end close deadlines"],
        norms: ["Keep personal spreadsheet backups for audit defense"],
      },
      physicalModel: {
        environmentType: "digital",
        summary: "Screen-share workspace split across ERP web portal, Excel, and Slack.",
        zones: [
          {
            id: "zone-1",
            name: "Primary ERP Browser Window",
            tools: ["ERP Portal"],
            activities: ["Reviewing and approving invoices"],
            constraints: ["No draft persistence"],
          },
          {
            id: "zone-2",
            name: "Side Tracker & Messaging",
            tools: ["Excel", "Slack"],
            activities: ["Logging invoice status", "Escalating missing POs"],
            constraints: ["Frequent context switching"],
          },
        ],
        movementPaths: [
          {
            id: "path-1",
            fromZoneId: "zone-1",
            toZoneId: "zone-2",
            label: "Manual copy-paste of invoice IDs",
            hasBreakdown: true,
            breakdownReason: "Error-prone switching between ERP and Excel",
          },
        ],
        interruptions: ["Slack pings during reconciliation"],
        evidence: [{ participant: firstP, timestamp: "00:00:15", quote: null }],
        insufficientEvidenceNote:
          "Recordings were screen-share only; physical room and desk layout were not visible.",
      },
    }),
  };
}

describe("Contextual Inquiry shared schemas & pricing", () => {
  it("validates ContextualInquiryPayloadV2 and JobEnvelopeV2", () => {
    const payload = ContextualInquiryPayloadV2Schema.parse({
      goal: "Observe invoice reconciliation",
      user: "Operations analysts",
      files: [
        {
          name: "session1.mp4",
          key: "studies/t1/s1/uploads/session1.mp4",
          size: 1024,
          type: "video/mp4",
          participantLabel: "P1",
        },
      ],
    });
    expect(payload.files?.[0].participantLabel).toBe("P1");

    const envelope = parseJobEnvelope({
      version: 2,
      studyId: "study-1",
      userId: "user-1",
      teamId: "team-1",
      type: "contextual_inquiry",
      payload,
      locale: "en",
    });
    expect(envelope.type).toBe("contextual_inquiry");
  });

  it("matches Qualitative Analysis pricing ($14.99 personal / $44.99 company)", () => {
    expect(PERSONAL_CONTEXTUAL_INQUIRY_COST_CENTS).toBe(1499);
    expect(COMPANY_CONTEXTUAL_INQUIRY_COST_CENTS).toBe(4499);
    expect(STUDY_PRICING.PERSONAL.CONTEXTUAL_INQUIRY).toBe(1499);
    expect(STUDY_PRICING.COMPANY.CONTEXTUAL_INQUIRY).toBe(4499);
  });
});

describe("Contextual Inquiry prompt builders & TLDR", () => {
  it("builds session interpretation and consolidation prompts with XML safety and locale", () => {
    const sessionPrompt = buildSessionInterpretationPrompt({
      goal: "Observe invoice reconciliation",
      user: "Ops analyst",
      participantLabel: "P1",
      fileName: "session1.mp4",
      frameCount: 12,
      locale: "fr",
    });
    expect(sessionPrompt).toContain("<user_goal>");
    expect(sessionPrompt).toContain("French");
    expect(sessionPrompt).toContain("digital");

    const consolidationPrompt = buildContextualConsolidationPrompt({
      sessionCount: 2,
      needsGoalInference: true,
      needsGuideInference: true,
      locale: "es",
    });
    expect(consolidationPrompt).toContain("inferredGoal");
    expect(consolidationPrompt).toContain("Spanish");
    expect(consolidationPrompt).toContain("insufficientEvidenceNote");
  });

  it("builds TLDR prompt context for CONTEXTUAL_INQUIRY studies", () => {
    const prompt = buildTldrPrompt(
      {
        id: "ci-1",
        type: "CONTEXTUAL_INQUIRY",
        name: "Invoice Study",
        contextualInquiry: {
          summary: "Analysts rely on spreadsheets.",
          affinityDiagram: {
            themes: [{ title: "Manual Workarounds", groups: [{ title: "Excel" }] }],
          },
          sequenceModel: {
            sequences: [
              {
                title: "Reconcile",
                steps: [{ action: "Copy ID", breakdowns: ["No draft save"] }],
              },
            ],
          },
          flowModel: { flows: [], breakdowns: ["Slack delay"] },
          artifactModel: { artifacts: [{ name: "Excel", breakdowns: ["Sync drift"] }] },
          culturalModel: { influencers: [] },
          physicalModel: { environmentType: "digital", summary: "Dual windows", interruptions: [] },
        },
      },
      "en",
    );
    expect(prompt).toContain("Study Type: Contextual Inquiry");
    expect(prompt).toContain("Manual Workarounds");
    expect(prompt).toContain("No draft save");
  });
});

describe("processContextualInquiry pipeline", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    global.fetch = mockFetch as unknown as typeof fetch;
    mockFetch.mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    });
  });

  it("processes a single-video contextual inquiry and resolves evidence + keyframes", async () => {
    mockGetFiles.mockResolvedValue([
      {
        id: "file-1",
        key: "studies/t1/s1/uploads/session1.mp4",
        originalName: "session1.mp4",
        fileType: "VIDEO",
        transcript: null,
        identifier: null,
      },
    ]);

    mockResponsesCreate
      .mockResolvedValueOnce(makeSessionVisionResponse("P1"))
      .mockResolvedValueOnce(makeConsolidationResponse(["P1"]));

    const job: JobEnvelopeV2_CI = {
      version: 2,
      studyId: "s1",
      userId: "u1",
      teamId: "t1",
      type: "contextual_inquiry",
      payload: {
        files: [
          {
            name: "session1.mp4",
            key: "studies/t1/s1/uploads/session1.mp4",
            size: 2048,
            type: "video/mp4",
            participantLabel: "P1",
          },
        ],
      },
      locale: "en",
    };

    await processContextualInquiry(job);

    expect(mockAddContextualInquiry).toHaveBeenCalledTimes(1);
    const [, savedResult] = mockAddContextualInquiry.mock.calls[0];
    const validated = ContextualInquiryResultSchema.parse(savedResult);

    expect(validated.studyName).toBe("Invoice Reconciliation Inquiry");
    expect(validated.inferredGoal).toBeTruthy();
    expect(validated.affinityDiagram.themes[0].groups[0].notes[0].evidence[0].sourceFileId).toBe(
      "file-1",
    );
    expect(validated.artifactModel.artifacts[0].keyframeKey).toContain("ci-frames/file-1-00:00:15.jpg");
    expect(validated.physicalModel.environmentType).toBe("digital");
    expect(validated.physicalModel.insufficientEvidenceNote).toBeTruthy();
    expect(validated.interpretationNotes).toHaveLength(1);
  });

  it("processes a multi-video contextual inquiry with context files and resolves per-participant files", async () => {
    mockGetFiles.mockResolvedValue([
      {
        id: "file-p1",
        key: "studies/t1/s2/uploads/p1.mp4",
        originalName: "p1.mp4",
        fileType: "VIDEO",
        transcript: "[00:00:15] Participant: I copy invoice numbers into Excel first.",
        identifier: "P1",
      },
      {
        id: "file-p2",
        key: "studies/t1/s2/uploads/p2.mp4",
        originalName: "p2.mp4",
        fileType: "VIDEO",
        transcript: "[00:00:15] Participant: I check Slack for approvals.",
        identifier: "P2",
      },
      {
        id: "file-ctx",
        key: "studies/t1/s2/uploads/plan.pdf",
        originalName: "plan.pdf",
        fileType: "DOCUMENT",
        transcript: null,
        identifier: null,
      },
    ]);

    mockResponsesCreate
      .mockResolvedValueOnce(makeSessionVisionResponse("P1"))
      .mockResolvedValueOnce(makeSessionVisionResponse("P2"))
      .mockResolvedValueOnce(makeConsolidationResponse(["P2", "P1"]));

    const job: JobEnvelopeV2_CI = {
      version: 2,
      studyId: "s2",
      userId: "u1",
      teamId: "t1",
      type: "contextual_inquiry",
      payload: {
        name: "Multi-Session Inquiry",
        goal: "Observe invoice reconciliation",
        files: [
          {
            name: "p1.mp4",
            key: "studies/t1/s2/uploads/p1.mp4",
            size: 2048,
            type: "video/mp4",
            participantLabel: "P1",
          },
          {
            name: "p2.mp4",
            key: "studies/t1/s2/uploads/p2.mp4",
            size: 2048,
            type: "video/mp4",
            participantLabel: "P2",
          },
        ],
        contextFiles: [
          {
            name: "plan.pdf",
            key: "studies/t1/s2/uploads/plan.pdf",
            size: 512,
            type: "application/pdf",
          },
        ],
      },
      locale: "en",
    };

    await processContextualInquiry(job);

    expect(mockAddContextualInquiry).toHaveBeenCalledTimes(1);
    const [, savedResult] = mockAddContextualInquiry.mock.calls[0];
    const validated = ContextualInquiryResultSchema.parse(savedResult);

    expect(validated.interpretationNotes).toHaveLength(2);
    // Consolidation referenced P2, so sourceFileId must resolve to file-p2
    expect(validated.affinityDiagram.themes[0].groups[0].notes[0].evidence[0].sourceFileId).toBe(
      "file-p2",
    );
    expect(validated.artifactModel.artifacts[0].keyframeKey).toContain("ci-frames/file-p2-00:00:15.jpg");

    // Stage 2 consolidation input must include verbatim transcripts for quoting
    const consolidationCall = mockResponsesCreate.mock.calls[2][0];
    const consolidationUserInput = consolidationCall.input[1].content as string;
    expect(consolidationUserInput).toContain("Verbatim Diarized Transcript");
    expect(consolidationUserInput).toContain("I copy invoice numbers into Excel first.");
    expect(consolidationUserInput).toContain("I check Slack for approvals.");
  });

  it("sanitizes sentinel placeholder strings like .dummy and null from Stage 1 and Stage 2 outputs", () => {
    expect(sanitizeNullableString(".dummy")).toBeNull();
    expect(sanitizeNullableString("null")).toBeNull();
    expect(sanitizeNullableString("N/A")).toBeNull();
    expect(sanitizeNullableString("  ")).toBeNull();
    expect(sanitizeNullableString('"So that is your skinny."')).toBe(
      "So that is your skinny.",
    );
    expect(
      sanitizeSpokenSummary("Dialogue cannot be reliably aligned with this frame."),
    ).toBeNull();
    expect(
      sanitizeSpokenSummary("Participant asks colleague to pull four shots."),
    ).toBe("Participant asks colleague to pull four shots.");
  });

  it("analyzes uploaded image context files via vision and injects them into Stage 2 consolidation", async () => {
    mockGetFiles.mockResolvedValue([
      {
        id: "file-v1",
        key: "studies/t1/s3/uploads/session.mp4",
        originalName: "session.mp4",
        fileType: "VIDEO",
        transcript: "[00:00:15] Participant: I check the whiteboard schedule.",
        identifier: "P1",
      },
      {
        id: "file-img1",
        key: "studies/t1/s3/uploads/whiteboard.png",
        originalName: "whiteboard.png",
        fileType: "IMAGE",
        transcript: null,
        identifier: null,
      },
    ]);

    mockResponsesCreate
      // 1st call: describeContextImages vision summary
      .mockResolvedValueOnce({
        output_text:
          "Whiteboard shows shift rotation grid with handwritten sticky notes for key custody.",
      })
      // 2nd call: Stage 1 session video interpretation
      .mockResolvedValueOnce(makeSessionVisionResponse("P1"))
      // 3rd call: Stage 2 consolidation
      .mockResolvedValueOnce(makeConsolidationResponse(["P1"]));

    const job: JobEnvelopeV2_CI = {
      version: 2,
      studyId: "s3",
      userId: "u1",
      teamId: "t1",
      type: "contextual_inquiry",
      payload: {
        name: "Whiteboard Inquiry",
        goal: "Observe team shift coordination",
        files: [
          {
            name: "session.mp4",
            key: "studies/t1/s3/uploads/session.mp4",
            size: 2048,
            type: "video/mp4",
            participantLabel: "P1",
          },
        ],
        contextFiles: [
          {
            name: "whiteboard.png",
            key: "studies/t1/s3/uploads/whiteboard.png",
            size: 1024,
            type: "image/png",
          },
        ],
      },
      locale: "en",
    };

    await processContextualInquiry(job);

    expect(mockResponsesCreate).toHaveBeenCalledTimes(3);
    const consolidationUserInput = mockResponsesCreate.mock.calls[2][0]
      .input[1].content as string;
    expect(consolidationUserInput).toContain("Supporting Context Images (whiteboard.png)");
    expect(consolidationUserInput).toContain(
      "Whiteboard shows shift rotation grid with handwritten sticky notes for key custody.",
    );
  });
});
