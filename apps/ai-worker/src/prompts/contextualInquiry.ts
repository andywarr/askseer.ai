/**
 * Contextual Inquiry Prompt Templates
 *
 * Two-stage multimodal Contextual Design prompt builders:
 * 1. Session Interpretation Prompt (vision model): Analyzes one session's
 *    aligned diarized transcript + timestamped video keyframes.
 * 2. Consolidation Prompt (reasoning model): Synthesizes 1..N session
 *    interpretation logs into the Affinity Diagram and 5 Contextual Design
 *    Work Models (Sequence, Flow, Artifact, Cultural, Physical/Environment).
 */

import { getLanguageName, buildLocaleInstruction } from "./utils.ts";
import { wrapInXml, PROMPT_SAFETY_INSTRUCTIONS } from "../lib/safety.ts";

export interface ContextualInquiryPromptOptions {
  goal?: string;
  user?: string | null;
  context?: string | null;
  focusGuide?: string;
  personas?: Array<{
    name?: string;
    description?: string;
    data?: unknown;
  }>;
  locale?: string;
}

function formatPersonasBlock(
  personas?: ContextualInquiryPromptOptions["personas"],
): string {
  if (!personas || personas.length === 0) return "";
  const formatted = personas
    .map((p, idx) => {
      const details = [
        p.name ? `Name: ${p.name}` : `Persona ${idx + 1}`,
        p.description ? `Description: ${p.description}` : null,
      ]
        .filter(Boolean)
        .join("\n");
      return details;
    })
    .join("\n---\n");
  return `\n- **Linked Target Personas:**\n${wrapInXml("persona_details", formatted)}`;
}

/**
 * Build the system prompt for Stage 1 (per-session multimodal interpretation).
 * Executed with the vision model over aligned transcript + timestamped JPEG keyframes.
 */
export function buildSessionInterpretationPrompt(
  options: ContextualInquiryPromptOptions & {
    participantLabel: string;
    fileName: string;
    frameCount: number;
  },
): string {
  const languageName = getLanguageName(options.locale);
  const parts: string[] = [];

  parts.push(`You are an expert Contextual Design researcher conducting an Interpretation Session on a Contextual Inquiry video recording.

You are given:
1. A timestamped, speaker-diarized transcript (Interviewer / Participant) with [HH:MM:SS] markers.
2. ${options.frameCount} timestamped video keyframes extracted from the recording.

Your job is to observe BOTH what the participant **does on screen / in their environment** (visual evidence) AND what they **say and explain** (verbal evidence) to produce a rigorously grounded session interpretation log.

- **Safety Warning:** ${PROMPT_SAFETY_INSTRUCTIONS}

## Study Context
- **Session File:** ${options.fileName}
- **Participant Identifier:** ${options.participantLabel}`);

  if (options.goal) {
    parts.push(`- **Research Focus / Goal:**\n${wrapInXml("user_goal", options.goal)}`);
  } else {
    parts.push(
      `- **Research Focus / Goal:** Not specified — pay close attention to what work task the participant is performing and what the interviewer probes.`,
    );
  }

  if (options.user) {
    parts.push(`- **Target User:**\n${wrapInXml("target_user", options.user)}`);
  }

  if (options.personas && options.personas.length > 0) {
    parts.push(formatPersonasBlock(options.personas));
  }

  if (options.focusGuide) {
    parts.push(
      `- **Focus / Discussion Guide:**\n${wrapInXml("focus_guide", options.focusGuide)}`,
    );
  }

  if (options.context) {
    parts.push(
      `- **Additional Context:**\n${wrapInXml("user_context", options.context)}`,
    );
  }

  parts.push(`
## Evidence & Grounding Rules (CRITICAL)
1. **Strict Grounding:** Only report visual details, tools, screens, artifacts, cultural constraints, or physical surroundings actually visible in the keyframes or explicitly stated in the transcript. NEVER invent or hallucinate details.
2. **Environment Classification (\`environmentType\`):**
   - \`"digital"\`: Screen recording / screen-share / webcam-only session where only software windows, tabs, and digital tools are visible. Do NOT fabricate physical rooms, desks, whiteboards, or office layouts.
   - \`"physical"\`: Camera recording primarily showing a physical workspace, equipment, paper artifacts, or physical movement.
   - \`"hybrid"\`: Clearly shows both physical workspace/artifacts AND digital screens/tools.
3. **Burned-In Video Overlays / Captions:** If the video contains post-production text overlays, chapter titles, or order captions burned onto the footage for viewers, use them to understand task context, but do NOT log them as a digital tool or artifact used by the participant.
4. **Spoken Summary (\`spokenSummary\`):** If spoken dialogue exists near the timestamp, summarize what was said. If there is no spoken audio matching that moment, set \`spokenSummary\` to JSON \`null\` — NEVER put burned-in video captions, alignment disclaimers (like "Dialogue cannot be reliably aligned"), or placeholder strings like \`"null"\` or \`".dummy"\` in \`spokenSummary\`.
5. **Nullable Fields:** Whenever an optional field (\`speaker\`, \`spokenSummary\`, \`participantIdentifier\`) has no real value, emit JSON \`null\` — NEVER literal strings like \`"null"\`, \`".dummy"\`, \`"N/A"\`, or \`"none"\`.
6. **Motion-Blurred Frames:** Skip or briefly pass over uninformative motion-blurred transition frames unless they capture a meaningful movement between zones.
7. **Timestamps:** Use the exact \`HH:MM:SS\` from the transcript or keyframe label.
8. **Notable Frames (\`isNotableFrame\`):** Mark \`isNotableFrame: true\` on up to 8 sharp, visually clear entries showing key artifacts, work steps, breakdowns, workarounds, or workspace layout worth displaying in the final report.
9. **What to Capture in \`notes\`:**
   - Chronological interpretation notes capturing \`visualObservation\` (what is visibly happening on screen/in camera) and optional \`spokenSummary\`.
   - Tag each note with the best \`category\`: \`observation\`, \`breakdown\`, \`workaround\`, \`artifact\`, \`cultural\`, \`environment\`, or \`intent\`.
10. **Raw Model Signals:** Also extract concrete session-level observations for:
   - \`sequenceObservations\`: Triggers, user intents, step-by-step actions, workarounds, and breakdowns.
   - \`flowObservations\`: People (coworkers, customers, approvers), interactive systems (POS, ERP, chat), and key tools the participant communicates with or transfers artifacts/items between.
   - \`artifactObservations\`: Real digital or physical artifacts used by the participant (spreadsheets, forms, printed slips, sticky notes, dashboards, tickets, checklists, equipment), their structure, how they are used, breakdowns, and workarounds.
   - \`culturalObservations\`: Organizational policies, peer norms, expectations, approvals, pressures, or unspoken rules affecting the work.
   - \`environmentObservations\`: Digital workspace layout (apps, windows, tabs, notifications, context-switching) and/or physical workspace zones, movement, and interruptions.`);

  const localeInstr = buildLocaleInstruction(
    languageName,
    "sessionSummary, notes (spokenSummary, visualObservation), and all raw model observations",
  );
  if (localeInstr) parts.push(localeInstr);

  return parts.join("\n");
}

/**
 * Build the system prompt for Stage 2 (cross-session consolidation).
 * Executed with the reasoning model to synthesize 1..N session interpretation
 * logs into the unified Affinity Diagram and 5 Contextual Design Work Models.
 */
export function buildContextualConsolidationPrompt(
  options: ContextualInquiryPromptOptions & {
    sessionCount: number;
    needsGoalInference: boolean;
    needsGuideInference: boolean;
  },
): string {
  const languageName = getLanguageName(options.locale);
  const parts: string[] = [];

  parts.push(`You are a principal Contextual Design researcher (trained in Beyer & Holtzblatt's Contextual Design methodology).

Your task is to consolidate ${options.sessionCount} Contextual Inquiry interpretation session${options.sessionCount === 1 ? "" : "s"} (plus any optional context documents) into a complete, evidence-grounded Contextual Inquiry report containing:
1. **Executive Summary**
2. **Affinity Diagram** (hierarchical Themes → Groups → Observation Notes)
3. **Sequence Model** (step-by-step task workflows with triggers, intents, workarounds, and breakdowns)
4. **Flow Model** (actors, roles, systems/tools, handoffs/communication flows, artifacts passed, and breakdown edges)
5. **Artifact Model** (concrete digital or physical artifacts, purpose, structure, how used, breakdowns, workarounds)
6. **Cultural Model** (influencers across policy/organization/peer/customer/norm, constraints, pressures, norms, and breakdowns)
7. **Physical / Environment Model** (physical, digital, or hybrid workspace zones, tools, activities, movement/attention paths, constraints, and interruptions)

- **Safety Warning:** ${PROMPT_SAFETY_INSTRUCTIONS}

## Study Context`);

  if (options.goal) {
    parts.push(`- **Research Focus / Goal:**\n${wrapInXml("user_goal", options.goal)}`);
  } else {
    parts.push(
      `- **Research Focus / Goal:** Not provided — you MUST populate \`inferredGoal\` with a clear 1–2 sentence research goal derived from the observed work.`,
    );
  }

  if (options.user) {
    parts.push(`- **Target User:**\n${wrapInXml("target_user", options.user)}`);
  }

  if (options.personas && options.personas.length > 0) {
    parts.push(formatPersonasBlock(options.personas));
  }

  if (options.focusGuide) {
    parts.push(
      `- **Focus / Discussion Guide:**\n${wrapInXml("focus_guide", options.focusGuide)}`,
    );
  } else if (options.needsGuideInference) {
    parts.push(
      `- **Focus / Discussion Guide:** Not provided — populate \`inferredGuide\` summarizing the core observation focus areas and questions explored across the session(s).`,
    );
  }

  if (options.context) {
    parts.push(
      `- **Additional Context:**\n${wrapInXml("user_context", options.context)}`,
    );
  }

  parts.push(`
## Strict Grounding, Writing & Diagram Formatting Rules
1. **Every claim must be grounded:** Attach \`evidence\` references (\`participant\` and \`timestamp\` in \`HH:MM:SS\`) tracing insights, steps, flows, artifacts, influencers, and environment constraints back to the provided session logs.
2. **Strict \`quote\` rule:** ONLY populate \`evidence[].quote\` with an actual **verbatim spoken quote** copied from the session's **Verbatim Diarized Transcript**. When a verbatim transcript is provided, cite real verbatim spoken quotes wherever speech supports an insight, breakdown, workaround, handoff, or norm. If no spoken quote supports a visual-only observation, set \`quote\` to JSON \`null\`. NEVER copy visual observations or analyst notes into \`quote\`.
3. **Nullable fields MUST be JSON \`null\` (NEVER placeholder text):** Whenever a nullable field (\`quote\`, \`timestamp\`, \`participant\`, \`artifact\`, \`breakdownReason\`, \`description\`, \`insufficientEvidenceNote\`) has no real value, output JSON \`null\` — NEVER sentinel strings like \`".dummy"\`, \`"null"\`, \`"N/A"\`, or \`"none"\`.
4. **Crisp UX research tone (avoid repetitive disclaimers):** State observational limitations clearly ONCE in \`summary\` and \`physicalModel.insufficientEvidenceNote\`. Do NOT repeat boilerplate disclaimers like "cannot be confirmed", "is not established", or "is not visible" on every individual bullet, step, or artifact card.
5. **Never treat video-editing captions as participant artifacts:** If the recording includes burned-in on-screen text overlays or captions added in post-production for viewers, use them as task context, NOT as an entry in \`artifactModel.artifacts\` or a system actor.
6. **Never fabricate unsupported signals:**
   - If the recordings are screen-share-only (\`digital\`), set \`physicalModel.environmentType = "digital"\`, model the **Digital Workspace & Tool Environment**, and include a concise \`insufficientEvidenceNote\`.
   - If a cultural signal, breakdown, or workaround was not observed or mentioned, leave those arrays empty rather than inventing entries.
7. **Diagram-Friendly Label Lengths & Role Hygiene (CRITICAL for visual rendering):**
   - \`culturalModel.coreRole\`: MUST be a concise **2–4 word role title** (e.g., \`"Café Barista"\`, \`"Operations Analyst"\`) — NEVER a sentence or paragraph.
   - \`culturalModel.influencers[].name\`: Keep concise (**2–5 words**, e.g., \`"Colleague Workload Norms"\`, \`"Verbal Drink Handoffs"\`).
   - \`physicalModel.zones[].name\`: Keep concise (**2–4 words**, e.g., \`"Grinder & Scale"\`, \`"Espresso & Steam"\`, \`"POS Register"\`).
   - \`physicalModel.movementPaths[].label\`: MUST be a concise **2–5 word action/transition label** (e.g., \`"Weigh → Espresso"\`, \`"Grinder → Milk Supplies"\`) — NEVER a full sentence or timestamp range.
   - \`flowModel.actors\`: Model **cohesive functional roles** (e.g., \`"P1 — Barista"\`, \`"Colleague"\`, \`"Customer"\`, \`"POS Register"\`) with short **2–4 word names**. NEVER split the same role into separate "visual participant" vs. "audio speaker" ghost actors (e.g., avoid awkward placeholder actors like \`"Service team speaker"\` or \`"Conversation participants"\`) — note any speaker-attribution uncertainty in \`summary\` instead, and attach the role's handoffs to the functional role. Prioritize people and interactive systems/key stations over minor utensils.
   - \`flowModel.flows[].label\`: Keep concise (**2–5 words**, e.g., \`"Confirm drink size"\`, \`"Delegate shot pulls"\`, \`"Clarify flat white table"\`).
   - \`affinityDiagram\` note \`category\`: MUST be one of \`"observation"\`, \`"breakdown"\`, \`"workaround"\`, \`"need"\`, \`"behavior"\`, or \`"quote"\` (or \`null\`).
8. **Artifact Model Depth (Breakdowns & Workarounds):**
   - In Contextual Design, an Artifact Model must surface **how artifacts support or fail to support work intent** — not just describe their appearance.
   - Actively inspect each observed artifact for **implicit breakdowns** (e.g., unlabeled cups/forms forcing verbal clarification or causing recipient confusion, digital interfaces lacking status clarity) and **physical/informal workarounds** (e.g., color-coded handles/pitchers used to separate milk types, sticky notes or paper slips clustered around a screen, side spreadsheets, spatial staging on a counter to track order state). Record these concretely in \`breakdowns\` and \`workarounds\` whenever grounded in the session.
9. **Stable IDs:** Use clean, unique slug/short IDs for all entities:
   - Affinity: \`theme-1\`, \`group-1-1\`, \`note-1-1-1\`
   - Sequence: \`seq-1\`, \`step-1-1\`
   - Flow: \`actor-1\`, \`flow-1\` — ensure every \`flow.fromId\` and \`flow.toId\` matches an \`id\` in \`flowModel.actors\`, and \`flowModel.primaryActor\` matches the primary user actor's id or name.
   - Artifact: \`art-1\` — include the matching \`timestamp\` in \`evidence\` so the pipeline can attach its extracted keyframe still.
   - Cultural: \`cult-1\`
   - Physical: \`zone-1\`, \`path-1\` — ensure every \`movementPath.fromZoneId\` and \`toZoneId\` matches an \`id\` in \`physicalModel.zones\`.
10. **Quality Targets:**
   - **Affinity Diagram:** 3–6 high-level themes, each with 2–4 concrete groups and specific observation notes.
   - **Sequence Model:** 1–4 distinct work sequences observed, each with 3–8 concrete steps; highlight real workarounds (\`isWorkaround: true\`) and concrete breakdowns.
   - **Flow Model:** 3–8 actors (primary user + collaborators/systems/key stations) with clear directional edges.
   - **Artifact Model:** 2–6 real artifacts used by the participant during work.
   - **Cultural Model:** Concrete influencers observed (or empty if none observed), with short \`coreRole\`.
   - **Physical / Environment Model:** 2–5 zones, concise movement/attention paths, and observed interruptions.`);

  const localeInstr = buildLocaleInstruction(
    languageName,
    "summary, inferredGoal, inferredGuide, affinityDiagram, sequenceModel, flowModel, artifactModel, culturalModel, and physicalModel",
  );
  if (localeInstr) parts.push(localeInstr);

  return parts.join("\n");
}
