import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { TooltipProvider } from "@/apps/nextjs-app/components/ui/tooltip";

vi.mock("@/apps/nextjs-app/components/i18n/translation-wrapper", () => ({
  TranslationWrapper: ({ text }: { text: string }) => <>{text}</>,
}));

import { AffinityDiagramBoard } from "./diagrams/affinity-diagram-board";
import { SequenceModelDiagram } from "./diagrams/sequence-model-diagram";
import { FlowModelDiagram } from "./diagrams/flow-model-diagram";
import { ArtifactModelDiagram } from "./diagrams/artifact-model-diagram";
import { CulturalModelDiagram } from "./diagrams/cultural-model-diagram";
import { PhysicalModelDiagram } from "./diagrams/physical-model-diagram";
import {
  quadBezierPoint,
  rectBorderPoint,
  wrapSvgLines,
} from "./diagrams/svg-utils";
import { ContextualInquiryReport } from "./contextual-inquiry-report";

function renderWithProviders(ui: React.ReactElement) {
  return render(<TooltipProvider>{ui}</TooltipProvider>);
}

describe("Contextual Inquiry Visual Diagrams", () => {
  it("renders AffinityDiagramBoard with themes, groups, observations, and triggers timestamp seek", () => {
    const onSeek = vi.fn();
    renderWithProviders(
      <AffinityDiagramBoard
        onSeek={onSeek}
        data={{
          themes: [
            {
              id: "theme-1",
              title: "Manual Workarounds",
              description: "Spreadsheets fill ERP tracking gaps.",
              groups: [
                {
                  id: "group-1",
                  title: "Side Tracking",
                  notes: [
                    {
                      id: "note-1",
                      observation: "Analyst copies invoice IDs to Excel.",
                      category: "workaround",
                      evidence: [
                        {
                          sourceFileId: "file-1",
                          participant: "P1",
                          timestamp: "00:01:15",
                          quote: "I always paste it into Excel.",
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("Manual Workarounds")).toBeInTheDocument();
    expect(screen.getByText("Side Tracking")).toBeInTheDocument();
    expect(screen.getByText("Analyst copies invoice IDs to Excel.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /P1 · 00:01:15/i }));
    expect(onSeek).toHaveBeenCalledWith({
      sourceFileId: "file-1",
      participant: "P1",
      timestampSeconds: 75,
    });
  });

  it("renders SequenceModelDiagram with trigger, intent, workaround badge, and breakdown callout", () => {
    renderWithProviders(
      <SequenceModelDiagram
        data={{
          sequences: [
            {
              id: "seq-1",
              title: "Invoice Verification",
              trigger: "Vendor email arrives",
              intent: "Approve valid invoice",
              steps: [
                {
                  id: "step-1",
                  action: "Paste ID into Excel sheet",
                  intent: "Prevent losing track on refresh",
                  isWorkaround: true,
                  breakdowns: ["ERP clears draft filter on timeout"],
                  evidence: [{ participant: "P1", timestamp: "00:00:45" }],
                },
              ],
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("Invoice Verification")).toBeInTheDocument();
    expect(screen.getByText("Vendor email arrives")).toBeInTheDocument();
    expect(screen.getByText("Workaround")).toBeInTheDocument();
    expect(screen.getByText("ERP clears draft filter on timeout")).toBeInTheDocument();
  });

  it("renders FlowModelDiagram SVG with actors and breakdown edges", () => {
    renderWithProviders(
      <FlowModelDiagram
        data={{
          primaryActor: "Analyst",
          actors: [
            { id: "a1", name: "Analyst", role: "Primary user", type: "person" },
            { id: "a2", name: "ERP Portal", role: "Billing system", type: "system" },
            { id: "a3", name: "Slack", role: "Chat tool", type: "tool" },
          ],
          flows: [
            {
              id: "f1",
              fromId: "a1",
              toId: "a3",
              label: "Escalates missing PO",
              artifact: "Invoice PDF",
              hasBreakdown: true,
              breakdownReason: "Slow approval responses",
              evidence: [{ participant: "P1", timestamp: "00:02:00" }],
            },
          ],
          breakdowns: ["Slow approval responses"],
        }}
      />,
    );

    expect(
      screen.getByRole("img", { name: /Flow Model Diagram/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("Slow approval responses")).toBeInTheDocument();
    expect(screen.getByText("Invoice PDF")).toBeInTheDocument();
  });

  it("renders ArtifactModelDiagram with extracted keyframe still and digital/physical badges", () => {
    renderWithProviders(
      <ArtifactModelDiagram
        keyframeUrlMap={{
          "studies/t1/s1/ci-frames/f1.jpg": "https://example.com/frame1.jpg",
        }}
        data={{
          artifacts: [
            {
              id: "art-1",
              name: "Excel Reconciliation Sheet",
              artifactType: "digital",
              purpose: "Track invoice status",
              structure: "4 columns",
              howUsed: "Side-by-side with ERP",
              breakdowns: ["Gets stale"],
              workarounds: ["Color-coding rows"],
              keyframeKey: "studies/t1/s1/ci-frames/f1.jpg",
              evidence: [{ participant: "P1", timestamp: "00:00:30" }],
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("Excel Reconciliation Sheet")).toBeInTheDocument();
    expect(screen.getByAltText(/Excel Reconciliation Sheet/i)).toHaveAttribute(
      "src",
      "https://example.com/frame1.jpg",
    );
    expect(screen.getByText("Gets stale")).toBeInTheDocument();
    expect(screen.getByText("Color-coding rows")).toBeInTheDocument();
  });

  it("renders CulturalModelDiagram concentric SVG with influencers, pressures, and norms", () => {
    renderWithProviders(
      <CulturalModelDiagram
        data={{
          coreRole: "Operations Analyst",
          influencers: [
            {
              id: "c1",
              name: "Audit Policy",
              category: "policy",
              influence: "Requires dual sign-off before close.",
              isConstraint: true,
              hasBreakdown: true,
              breakdownReason: "Delays urgent payments",
              evidence: [{ participant: "P1", timestamp: "00:03:00" }],
            },
          ],
          pressures: ["End-of-month close deadline"],
          norms: ["Always keep local backup copies"],
        }}
      />,
    );

    expect(
      screen.getByRole("img", { name: /Cultural Model Diagram/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("End-of-month close deadline")).toBeInTheDocument();
    expect(screen.getByText("Always keep local backup copies")).toBeInTheDocument();
  });

  it("renders PhysicalModelDiagram in screen-share-only digital mode with insufficientEvidenceNote", () => {
    renderWithProviders(
      <PhysicalModelDiagram
        data={{
          environmentType: "digital",
          summary: "Dual-window digital workspace.",
          zones: [
            {
              id: "z1",
              name: "ERP Browser",
              tools: ["Chrome"],
              activities: ["Invoice review"],
              constraints: ["Session timeouts"],
            },
            {
              id: "z2",
              name: "Excel + Slack",
              tools: ["Excel", "Slack"],
              activities: ["Tracking"],
              constraints: [],
            },
          ],
          movementPaths: [
            {
              id: "p1",
              fromZoneId: "z1",
              toZoneId: "z2",
              label: "Copy-paste ID",
              hasBreakdown: true,
              breakdownReason: "Frequent context switching",
            },
          ],
          interruptions: ["Slack pings"],
          evidence: [],
          insufficientEvidenceNote:
            "Screen-share only; physical room layout was not visible.",
        }}
      />,
    );

    expect(
      screen.getByText("Digital Workspace & Tool Environment"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Screen-share only; physical room layout was not visible.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Slack pings")).toBeInTheDocument();
  });

  it("renders full ContextualInquiryReport with partial/empty models gracefully", () => {
    renderWithProviders(
      <ContextualInquiryReport
        summary="Executive summary text."
        affinityDiagram={{ themes: [] }}
        sequenceModel={{ sequences: [] }}
        flowModel={{ primaryActor: "", actors: [], flows: [], breakdowns: [] }}
        artifactModel={{ artifacts: [] }}
        culturalModel={{ coreRole: "", influencers: [], pressures: [], norms: [] }}
        physicalModel={{
          environmentType: "physical",
          summary: "",
          zones: [],
          movementPaths: [],
          interruptions: [],
          evidence: [],
        }}
        interpretationNotes={[]}
        sourceFiles={[]}
        keyframeUrlMap={{}}
      />,
    );

    expect(screen.getByText("Executive summary text.")).toBeInTheDocument();
    expect(screen.getByText("Affinity Diagram")).toBeInTheDocument();
    expect(screen.getByText("Sequence Model")).toBeInTheDocument();
    expect(screen.getByText("Flow Model")).toBeInTheDocument();
    expect(screen.getByText("Artifact Model")).toBeInTheDocument();
    expect(screen.getByText("Cultural Model")).toBeInTheDocument();
    expect(
      screen.getByText("Physical & Environment Model"),
    ).toBeInTheDocument();
  });

  it("filters out sentinel placeholder strings like .dummy and null in evidence chips and notes", () => {
    renderWithProviders(
      <AffinityDiagramBoard
        data={{
          themes: [
            {
              id: "theme-1",
              title: "Drink Coordination",
              groups: [
                {
                  id: "group-1",
                  title: "Milk Distinction",
                  notes: [
                    {
                      id: "note-1",
                      observation: "Barista uses blue-handled pitcher for oat milk.",
                      category: "observation",
                      evidence: [
                        {
                          participant: "P1",
                          timestamp: ".dummy",
                          quote: ".dummy",
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        }}
      />,
    );

    expect(screen.getByText("P1")).toBeInTheDocument();
    expect(screen.queryByText(/\.dummy/)).not.toBeInTheDocument();
  });

  it("bundles parallel same-direction Flow edges cleanly without stacking overlapping pills", () => {
    renderWithProviders(
      <FlowModelDiagram
        data={{
          primaryActor: "a1",
          actors: [
            { id: "a1", name: "Barista", role: "Prepares drinks", type: "person" },
            { id: "a2", name: "Colleague", role: "Assists on bar", type: "person" },
          ],
          flows: [
            {
              id: "f1",
              fromId: "a1",
              toId: "a2",
              label: "Request whole milk",
              hasBreakdown: false,
              evidence: [],
            },
            {
              id: "f2",
              fromId: "a1",
              toId: "a2",
              label: "Assign shot pulls",
              hasBreakdown: false,
              evidence: [],
            },
            {
              id: "f3",
              fromId: "a1",
              toId: "a2",
              label: "Identify flat white table",
              hasBreakdown: true,
              breakdownReason: "Recipient uncertain",
              evidence: [],
            },
          ],
          breakdowns: ["Recipient uncertain"],
        }}
      />,
    );

    // SVG bundles the 3 same-direction edges into a compact numbered badge
    expect(screen.getByText("1 · 3×")).toBeInTheDocument();
    // Detailed list below still renders every individual flow card
    expect(screen.getByText("Request whole milk")).toBeInTheDocument();
    expect(screen.getByText("Assign shot pulls")).toBeInTheDocument();
    expect(screen.getByText("Identify flat white table")).toBeInTheDocument();
  });

  it("wraps multi-word SVG labels cleanly and computes accurate Bézier midpoints and rect borders", () => {
    expect(wrapSvgLines("Colleague network for access questions", 23, 2)).toEqual([
      "Colleague network for",
      "access questions",
    ]);

    const mid = quadBezierPoint({ x: 0, y: 0 }, { x: 50, y: 100 }, { x: 100, y: 0 }, 0.5);
    expect(mid).toEqual({ x: 50, y: 50 });

    const border = rectBorderPoint(100, 100, 100, 50, 200, 100, 4);
    expect(border).toEqual({ x: 154, y: 100 });
  });

  it("highlights tall Sequence and Sessions nav tabs when scrolled to or passed", () => {
    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb) => {
        cb(0);
        return 1;
      });

    renderWithProviders(
      <ContextualInquiryReport
        summary="Executive summary text."
        affinityDiagram={{ themes: [] }}
        sequenceModel={{ sequences: [] }}
        flowModel={{ primaryActor: "", actors: [], flows: [], breakdowns: [] }}
        artifactModel={{ artifacts: [] }}
        culturalModel={{ coreRole: "", influencers: [], pressures: [], norms: [] }}
        physicalModel={{
          environmentType: "physical",
          summary: "",
          zones: [],
          movementPaths: [],
          interruptions: [],
          evidence: [],
        }}
        interpretationNotes={[]}
        sourceFiles={[]}
        keyframeUrlMap={{}}
      />,
    );

    const mockRects = (tops: Record<string, number>) => {
      for (const [id, top] of Object.entries(tops)) {
        const el = document.getElementById(id);
        if (el) {
          vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
            top,
            bottom: top + 5000,
            left: 0,
            right: 800,
            width: 800,
            height: 5000,
            x: 0,
            y: top,
            toJSON: () => ({}),
          } as DOMRect);
        }
      }
    };

    // Scroll into a very tall Sequence section (5000px tall)
    mockRects({
      summary: -1500,
      affinity: -800,
      sequence: -200,
      flow: 4800,
      artifacts: 5600,
      culture: 6400,
      environment: 7200,
      sessions: 8000,
    });
    fireEvent.scroll(window);

    const sequenceBtn = screen.getByRole("button", { name: "Sequence" });
    expect(sequenceBtn.className).toContain("bg-zinc-900");

    // Scroll into a very tall Sessions section (5000px tall)
    mockRects({
      summary: -9500,
      affinity: -8800,
      sequence: -8200,
      flow: -3200,
      artifacts: -2400,
      culture: -1600,
      environment: -800,
      sessions: 40,
    });
    fireEvent.scroll(window);

    const sessionsBtn = screen.getByRole("button", { name: "Sessions" });
    expect(sessionsBtn.className).toContain("bg-zinc-900");

    rafSpy.mockRestore();
  });
});
