import { describe, it, expect, vi } from "vitest";

vi.mock("@/apps/shared/logger.ts", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

import { buildTldrPrompt } from "./generateTldr.ts";

describe("buildTldrPrompt localization", () => {
  const baseStudy = {
    id: "study-123",
    type: "HEURISTIC_EVALUATION",
    name: "Checkout Usability Study",
    heuristicEvaluation: {
      results: [
        {
          violated: true,
          severity: 2,
          reason: "Buttons are too small",
          heuristic: { heuristic: "Aesthetic and minimalist design" },
          recommendations: [{ recommendation: "Increase button sizes" }],
        },
      ],
    },
  };

  const nonEnglishCases = [
    { locale: "es", expectedLanguage: "Spanish" },
    { locale: "de", expectedLanguage: "German" },
    { locale: "fr", expectedLanguage: "French" },
    { locale: "it", expectedLanguage: "Italian" }, // Now supported in expanded language map
  ];

  nonEnglishCases.forEach(({ locale, expectedLanguage }) => {
    it(`should append instructions to write key takeaways in ${expectedLanguage} when locale is ${locale}`, () => {
      const prompt = buildTldrPrompt(baseStudy, locale);
      expect(prompt).toContain(
        `IMPORTANT: The entire key takeaways document (including the title, description, and recommendations of each takeaway) MUST be written in ${expectedLanguage}.`
      );
    });
  });

  const englishCases = [
    { locale: undefined },
    { locale: "en" },
  ];

  englishCases.forEach(({ locale }) => {
    it(`should NOT append language instruction when locale is ${locale}`, () => {
      const prompt = buildTldrPrompt(baseStudy, locale);
      expect(prompt).not.toContain("IMPORTANT: The entire key takeaways document");
    });
  });

  describe("buildTldrPrompt no violations behavior", () => {
    it("should include instructions for handling empty violations when there are none", () => {
      const emptyStudy = {
        id: "study-empty",
        type: "HEURISTIC_EVALUATION",
        name: "Clean Checkout Study",
        heuristicEvaluation: {
          results: [
            {
              violated: false,
              severity: 0,
              reason: "Heuristic is followed perfectly",
              heuristic: { heuristic: "Aesthetic and minimalist design" },
              recommendations: [],
            },
          ],
        },
      };
      const prompt = buildTldrPrompt(emptyStudy);
      expect(prompt).toContain("No Issues / No Violations Policy");
    });
  });

  describe("buildTldrPrompt severity constraint", () => {
    it("should include instructions to not mention severity ratings in takeaways", () => {
      const prompt = buildTldrPrompt(baseStudy);
      expect(prompt).toContain("include or mention any severity ratings");
    });
  });

  describe("buildTldrPrompt contextual inquiry behavior", () => {
    it("should include affinity observations and workarounds without the No Issues / No Violations audit policy", () => {
      const ciStudy = {
        id: "study-ci-1",
        type: "CONTEXTUAL_INQUIRY",
        name: "Invoice Workflow Inquiry",
        contextualInquiry: {
          summary: "Analysts copy invoice IDs into local spreadsheets.",
          affinityDiagram: {
            themes: [
              {
                title: "Spreadsheet Shadow Systems",
                groups: [
                  {
                    title: "Manual Copy-Paste",
                    notes: [{ observation: "Copies IDs into Excel before saving" }],
                  },
                ],
              },
            ],
          },
          sequenceModel: {
            sequences: [
              {
                title: "Reconcile Invoice",
                steps: [{ action: "Paste into Excel", isWorkaround: true, breakdowns: [] }],
              },
            ],
          },
          flowModel: { flows: [], breakdowns: [] },
          artifactModel: { artifacts: [{ name: "Excel Tracker", breakdowns: [], workarounds: ["Color-codes rows"] }] },
          culturalModel: { influencers: [] },
          physicalModel: { environmentType: "digital", summary: "Dual windows", interruptions: [] },
        },
      };

      const prompt = buildTldrPrompt(ciStudy);
      expect(prompt).toContain("Copies IDs into Excel before saving");
      expect(prompt).toContain("Workaround: Paste into Excel");
      expect(prompt).toContain("Color-codes rows");
      expect(prompt).toContain("Always return 1 to 3 substantive takeaways");
      expect(prompt).not.toContain("No Issues / No Violations Policy");
    });
  });
});



