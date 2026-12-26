"use client";

import { useId, useMemo, useState } from "react";
import { AlertTriangle, ArrowRight, Cpu, User, Wrench } from "lucide-react";
import type {
  FlowActor,
  FlowEdge,
  FlowModel,
} from "@/apps/shared/contextualInquirySchema";
import { TranslationWrapper } from "@/apps/nextjs-app/components/i18n/translation-wrapper";
import {
  cleanDisplayString,
  EvidenceChipList,
  type EvidenceSeekPayload,
} from "../evidence-chip";
import {
  pointToSegmentDistance,
  rectBorderPoint,
  resolveCurveBadgePosition,
  wrapSvgLines,
  type RectBox,
} from "./svg-utils";

interface FlowModelDiagramProps {
  data: FlowModel;
  studyLocale?: string;
  onSeek?: (payload: EvidenceSeekPayload) => void;
  emptyLabel?: string;
}

const ACTOR_COLORS: Record<
  FlowActor["type"],
  { fill: string; stroke: string; badge: string }
> = {
  person: {
    fill: "#ecfdf5",
    stroke: "#10b981",
    badge:
      "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300",
  },
  system: {
    fill: "#f0f9ff",
    stroke: "#0284c7",
    badge: "bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300",
  },
  tool: {
    fill: "#f5f3ff",
    stroke: "#7c3aed",
    badge:
      "bg-violet-100 text-violet-800 dark:bg-violet-950/60 dark:text-violet-300",
  },
};

function ActorTypeIcon({ type }: { type: FlowActor["type"] }) {
  if (type === "person") return <User className="h-3.5 w-3.5" />;
  if (type === "system") return <Cpu className="h-3.5 w-3.5" />;
  return <Wrench className="h-3.5 w-3.5" />;
}

interface EdgeBundle {
  index: number;
  key: string;
  fromId: string;
  toId: string;
  edges: FlowEdge[];
  hasBreakdown: boolean;
  breakdownCount: number;
  hasReverse: boolean;
  badgeText: string;
  badgeW: number;
  badgeH: number;
}

export function FlowModelDiagram({
  data,
  studyLocale = "en",
  onSeek,
  emptyLabel = "No actor flows or handoffs were observed.",
}: FlowModelDiagramProps) {
  const uid = useId().replace(/:/g, "");
  const [hoveredActorId, setHoveredActorId] = useState<string | null>(null);
  const [hoveredBundleKey, setHoveredBundleKey] = useState<string | null>(null);

  const actors = data?.actors || [];
  const flows = data?.flows || [];

  // Bundle parallel same-direction edges into numbered arcs that cross-reference the cards below
  const bundles = useMemo<EdgeBundle[]>(() => {
    const map = new Map<string, FlowEdge[]>();
    for (const edge of flows) {
      if (!edge.fromId || !edge.toId || edge.fromId === edge.toId) continue;
      const key = `${edge.fromId}->${edge.toId}`;
      const existing = map.get(key);
      if (existing) {
        existing.push(edge);
      } else {
        map.set(key, [edge]);
      }
    }

    const result: EdgeBundle[] = [];
    let counter = 1;
    for (const [key, edges] of map.entries()) {
      const { fromId, toId } = edges[0];
      const breakdownCount = edges.filter((e) => e.hasBreakdown).length;
      const hasBreakdown = breakdownCount > 0;
      const hasReverse = map.has(`${toId}->${fromId}`);

      const index = counter++;
      const badgeText =
        edges.length > 1 ? `${index} · ${edges.length}×` : `${index}`;
      const badgeW = edges.length > 1 ? Math.max(44, badgeText.length * 6.5 + 14) : 24;
      const badgeH = 24;

      result.push({
        index,
        key,
        fromId,
        toId,
        edges,
        hasBreakdown,
        breakdownCount,
        hasReverse,
        badgeText,
        badgeW,
        badgeH,
      });
    }
    return result;
  }, [flows]);

  const bundleByKey = useMemo(
    () => new Map(bundles.map((b) => [b.key, b])),
    [bundles],
  );

  if (actors.length === 0 && flows.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-zinc-300 p-8 text-center text-sm text-zinc-500 dark:border-zinc-700">
        {emptyLabel}
      </div>
    );
  }

  // Pick primary actor to center
  const primaryLower = (data.primaryActor || "").toLowerCase();
  const primaryIdx = Math.max(
    0,
    actors.findIndex(
      (a) =>
        a.id.toLowerCase() === primaryLower ||
        a.name.toLowerCase() === primaryLower ||
        a.name.toLowerCase().includes(primaryLower),
    ),
  );
  const primary = actors[primaryIdx];
  const satellites = actors.filter((_, i) => i !== primaryIdx);

  // Airy SVG layout coordinates so 2-line nodes & curved chords stay unobstructed
  const width = 880;
  const height = 520;
  const cx = width / 2;
  const cy = height / 2;
  const rx = 315;
  const ry = 188;

  const nodePos = new Map<
    string,
    {
      x: number;
      y: number;
      w: number;
      h: number;
      actor: FlowActor;
      isPrimary: boolean;
    }
  >();

  if (primary) {
    nodePos.set(primary.id, {
      x: cx,
      y: cy,
      w: 168,
      h: 64,
      actor: primary,
      isPrimary: true,
    });
  }
  satellites.forEach((actor, idx) => {
    const angle =
      (2 * Math.PI * idx) / Math.max(1, satellites.length) - Math.PI / 2;
    nodePos.set(actor.id, {
      x: cx + Math.cos(angle) * rx,
      y: cy + Math.sin(angle) * ry,
      w: 158,
      h: 58,
      actor,
      isPrimary: false,
    });
  });

  const actorNameById = new Map(actors.map((a) => [a.id, a.name]));
  const arrowId = `ci-flow-arrow-${uid}`;
  const breakdownArrowId = `ci-flow-arrow-bd-${uid}`;

  // Precompute obstacle boxes and collision-free badge positions for every bundle
  const nodeObstacles: RectBox[] = Array.from(nodePos.values()).map((n) => ({
    x: n.x - n.w / 2,
    y: n.y - n.h / 2,
    w: n.w,
    h: n.h,
  }));

  const placedBadges: RectBox[] = [];
  const bundleLayouts = bundles
    .map((bundle) => {
      const from = nodePos.get(bundle.fromId);
      const to = nodePos.get(bundle.toId);
      if (!from || !to) return null;

      const p0 = rectBorderPoint(from.x, from.y, from.w, from.h, to.x, to.y, 4);
      const p1 = rectBorderPoint(to.x, to.y, to.w, to.h, from.x, from.y, 8);

      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const dist = Math.hypot(dx, dy) || 1;
      const nx = -dy / dist;
      const ny = dx / dist;

      const midX = (p0.x + p1.x) / 2;
      const midY = (p0.y + p1.y) / 2;

      // Route chords that would cross the primary center node outward around it
      let ctrlX: number;
      let ctrlY: number;
      const passesCenter =
        !from.isPrimary &&
        !to.isPrimary &&
        primary &&
        pointToSegmentDistance({ x: cx, y: cy }, p0, p1) < 92;

      if (passesCenter) {
        const outDx = midX - cx;
        const outDy = midY - cy;
        const outDist = Math.hypot(outDx, outDy);
        const outUx = outDist > 1 ? outDx / outDist : nx;
        const outUy = outDist > 1 ? outDy / outDist : ny;
        const push = bundle.hasReverse
          ? bundle.fromId < bundle.toId
            ? 140
            : 84
          : 115;
        ctrlX = midX + outUx * push;
        ctrlY = midY + outUy * push;
      } else {
        const offset = bundle.hasReverse ? 38 : 16;
        ctrlX = midX + nx * offset;
        ctrlY = midY + ny * offset;
      }

      const badgePt = resolveCurveBadgePosition({
        p0,
        ctrl: { x: ctrlX, y: ctrlY },
        p1,
        badgeW: bundle.badgeW,
        badgeH: bundle.badgeH,
        obstacles: nodeObstacles,
        placedBadges,
        viewBoxW: width,
        viewBoxH: height,
      });

      placedBadges.push({
        x: badgePt.x - bundle.badgeW / 2,
        y: badgePt.y - bundle.badgeH / 2,
        w: bundle.badgeW,
        h: bundle.badgeH,
      });

      return { bundle, p0, p1, ctrlX, ctrlY, badgePt };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const isHovering = Boolean(hoveredActorId || hoveredBundleKey);

  const isBundleHighlighted = (bundle: EdgeBundle) => {
    if (!isHovering) return true;
    if (hoveredBundleKey) return bundle.key === hoveredBundleKey;
    if (hoveredActorId) {
      return (
        bundle.fromId === hoveredActorId || bundle.toId === hoveredActorId
      );
    }
    return true;
  };

  const isActorHighlighted = (actorId: string) => {
    if (!isHovering) return true;
    if (hoveredActorId) {
      if (actorId === hoveredActorId) return true;
      return bundles.some(
        (b) =>
          (b.fromId === hoveredActorId && b.toId === actorId) ||
          (b.toId === hoveredActorId && b.fromId === actorId),
      );
    }
    if (hoveredBundleKey) {
      const b = bundleByKey.get(hoveredBundleKey);
      return b ? b.fromId === actorId || b.toId === actorId : true;
    }
    return true;
  };

  const hoveredBundle = hoveredBundleKey
    ? bundleByKey.get(hoveredBundleKey)
    : undefined;

  return (
    <div className="flex flex-col gap-5 rounded-xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
      {/* Legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-600 dark:text-zinc-400">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5 font-medium text-indigo-700 dark:text-indigo-300">
            <span className="h-2.5 w-2.5 rounded-full bg-indigo-600" />
            Primary User
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" />
            Person
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-sky-500" />
            System
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-violet-500" />
            Tool
          </span>
          <span className="inline-flex items-center gap-1.5 text-red-600 dark:text-red-400">
            <span className="h-0.5 w-4 border-t-2 border-dashed border-red-500" />
            Breakdown Flow
          </span>
        </div>
        <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
          Numbers match the handoff cards below
        </span>
      </div>

      {/* SVG Node-and-Arrow Graph */}
      <div className="w-full overflow-x-auto rounded-lg border border-zinc-200 bg-zinc-50/60 p-2 dark:border-zinc-800 dark:bg-zinc-950/50">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Contextual Design Flow Model Diagram"
          className="mx-auto h-auto w-full max-w-[880px] select-none"
        >
          <defs>
            <marker
              id={arrowId}
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b" />
            </marker>
            <marker
              id={breakdownArrowId}
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1 L 10 5 L 0 9 z" fill="#dc2626" />
            </marker>
          </defs>

          {/* Bundled Edges with Collision-Free Numbered Badges */}
          {bundleLayouts.map(({ bundle, p0, p1, ctrlX, ctrlY, badgePt }) => {
            const highlighted = isBundleHighlighted(bundle);
            const tooltipText = bundle.edges
              .map(
                (e) =>
                  `${actorNameById.get(e.fromId) || e.fromId} → ${actorNameById.get(e.toId) || e.toId}: ${e.label}`,
              )
              .join("\n");

            return (
              <g
                key={bundle.key}
                className="cursor-pointer transition-opacity duration-150"
                style={{ opacity: highlighted ? 1 : 0.16 }}
                onMouseEnter={() => setHoveredBundleKey(bundle.key)}
                onMouseLeave={() => setHoveredBundleKey(null)}
              >
                <title>{tooltipText}</title>
                <path
                  d={`M ${p0.x} ${p0.y} Q ${ctrlX} ${ctrlY} ${p1.x} ${p1.y}`}
                  fill="none"
                  stroke={bundle.hasBreakdown ? "#dc2626" : "#64748b"}
                  strokeWidth={
                    bundle.hasBreakdown
                      ? 2.25
                      : bundle.edges.length > 1
                        ? 2.2
                        : 1.65
                  }
                  strokeDasharray={bundle.hasBreakdown ? "6 4" : undefined}
                  markerEnd={
                    bundle.hasBreakdown
                      ? `url(#${breakdownArrowId})`
                      : `url(#${arrowId})`
                  }
                />
                <rect
                  x={badgePt.x - bundle.badgeW / 2}
                  y={badgePt.y - bundle.badgeH / 2}
                  width={bundle.badgeW}
                  height={bundle.badgeH}
                  rx={12}
                  fill={bundle.hasBreakdown ? "#fef2f2" : "#ffffff"}
                  stroke={bundle.hasBreakdown ? "#dc2626" : "#64748b"}
                  strokeWidth={bundle.hasBreakdown ? 1.5 : 1.25}
                />
                <text
                  x={badgePt.x}
                  y={badgePt.y + 3.5}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight="700"
                  fill={bundle.hasBreakdown ? "#b91c1c" : "#1e293b"}
                >
                  {bundle.badgeText}
                </text>
              </g>
            );
          })}

          {/* Actor Nodes */}
          {Array.from(nodePos.values()).map(
            ({ x, y, w, h, actor, isPrimary }) => {
              const style = isPrimary
                ? { fill: "#eef2ff", stroke: "#4f46e5" }
                : ACTOR_COLORS[actor.type] || ACTOR_COLORS.tool;
              const titleLines = wrapSvgLines(
                actor.name,
                isPrimary ? 20 : 19,
                2,
              );
              const singleLineSub =
                titleLines.length === 1
                  ? wrapSvgLines(actor.role, 22, 1)[0]
                  : null;
              const highlighted = isActorHighlighted(actor.id);

              return (
                <g
                  key={actor.id}
                  transform={`translate(${x - w / 2}, ${y - h / 2})`}
                  className="cursor-pointer transition-opacity duration-150"
                  style={{ opacity: highlighted ? 1 : 0.28 }}
                  onMouseEnter={() => setHoveredActorId(actor.id)}
                  onMouseLeave={() => setHoveredActorId(null)}
                >
                  <title>{`${actor.name} (${actor.type}): ${actor.role}`}</title>
                  <rect
                    width={w}
                    height={h}
                    rx={isPrimary ? 30 : 14}
                    fill={style.fill}
                    stroke={style.stroke}
                    strokeWidth={isPrimary ? 2.5 : 1.75}
                  />
                  {titleLines.length === 1 ? (
                    <>
                      <text
                        x={w / 2}
                        y={singleLineSub ? h / 2 - 4 : h / 2 + 4}
                        textAnchor="middle"
                        fontSize={isPrimary ? "12" : "11.5"}
                        fontWeight="700"
                        fill="#0f172a"
                      >
                        {titleLines[0]}
                      </text>
                      {singleLineSub && (
                        <text
                          x={w / 2}
                          y={h / 2 + 13}
                          textAnchor="middle"
                          fontSize="9.5"
                          fill="#475569"
                        >
                          {singleLineSub}
                        </text>
                      )}
                    </>
                  ) : (
                    <>
                      <text
                        x={w / 2}
                        y={h / 2 - 7}
                        textAnchor="middle"
                        fontSize={isPrimary ? "11.5" : "11"}
                        fontWeight="700"
                        fill="#0f172a"
                      >
                        {titleLines[0]}
                      </text>
                      <text
                        x={w / 2}
                        y={h / 2 + 7}
                        textAnchor="middle"
                        fontSize={isPrimary ? "11.5" : "11"}
                        fontWeight="700"
                        fill="#0f172a"
                      >
                        {titleLines[1]}
                      </text>
                      <text
                        x={w / 2}
                        y={h - 7}
                        textAnchor="middle"
                        fontSize="8.5"
                        fontWeight="600"
                        fill="#64748b"
                      >
                        {isPrimary ? "PRIMARY USER" : actor.type.toUpperCase()}
                      </text>
                    </>
                  )}
                </g>
              );
            },
          )}
        </svg>

        {/* Live hover readout strip (zero layout shift) */}
        <div className="mt-1 flex min-h-7 items-center gap-2 border-t border-zinc-200 px-2 pt-2 text-xs text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">
          {hoveredBundle ? (
            <>
              <span
                className={`inline-flex shrink-0 items-center justify-center rounded-full px-2 py-0.5 text-[11px] font-bold ${
                  hoveredBundle.hasBreakdown
                    ? "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300"
                    : "bg-zinc-200 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200"
                }`}
              >
                #{hoveredBundle.index}
              </span>
              <span className="truncate font-medium text-zinc-800 dark:text-zinc-200">
                {actorNameById.get(hoveredBundle.fromId) || hoveredBundle.fromId}
                {" → "}
                {actorNameById.get(hoveredBundle.toId) || hoveredBundle.toId}:{" "}
                <span className="font-normal text-zinc-600 dark:text-zinc-400">
                  {hoveredBundle.edges.map((e) => e.label).join(" · ")}
                </span>
              </span>
            </>
          ) : (
            <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
              Hover any numbered flow badge or actor node to inspect handoffs.
            </span>
          )}
        </div>
      </div>

      {/* Detailed Handoffs & Evidence List */}
      {flows.length > 0 && (
        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {flows.map((edge, idx) => {
            const fromActor = actors.find((a) => a.id === edge.fromId);
            const toActor = actors.find((a) => a.id === edge.toId);
            const cleanArtifact = cleanDisplayString(edge.artifact);
            const cleanBreakdownReason = cleanDisplayString(
              edge.breakdownReason,
            );
            const edgeBundleKey = `${edge.fromId}->${edge.toId}`;
            const bundle = bundleByKey.get(edgeBundleKey);
            const isCardHighlighted =
              (hoveredBundleKey && hoveredBundleKey === edgeBundleKey) ||
              (hoveredActorId &&
                (edge.fromId === hoveredActorId ||
                  edge.toId === hoveredActorId));

            return (
              <div
                key={edge.id || `flow-card-${idx}`}
                className={`rounded-lg border p-3 text-xs transition-all ${
                  edge.hasBreakdown
                    ? "border-red-200 bg-red-50/40 dark:border-red-900/60 dark:bg-red-950/20"
                    : "border-zinc-200 bg-zinc-50/60 dark:border-zinc-800 dark:bg-zinc-950/50"
                } ${
                  isCardHighlighted
                    ? "ring-2 ring-indigo-400/70 dark:ring-indigo-500/70"
                    : ""
                }`}
                onMouseEnter={() => setHoveredBundleKey(edgeBundleKey)}
                onMouseLeave={() => setHoveredBundleKey(null)}
              >
                <div className="flex flex-wrap items-center gap-1.5 font-semibold text-zinc-900 dark:text-zinc-100">
                  {bundle && (
                    <span
                      className={`inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-bold ${
                        edge.hasBreakdown
                          ? "bg-red-600 text-white"
                          : "bg-zinc-800 text-white dark:bg-zinc-200 dark:text-zinc-900"
                      }`}
                    >
                      {bundle.index}
                    </span>
                  )}
                  {fromActor && (
                    <span
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] ${ACTOR_COLORS[fromActor.type]?.badge || ""}`}
                    >
                      <ActorTypeIcon type={fromActor.type} />
                      {actorNameById.get(edge.fromId) || edge.fromId}
                    </span>
                  )}
                  <ArrowRight className="h-3.5 w-3.5 text-zinc-400" />
                  {toActor && (
                    <span
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] ${ACTOR_COLORS[toActor.type]?.badge || ""}`}
                    >
                      <ActorTypeIcon type={toActor.type} />
                      {actorNameById.get(edge.toId) || edge.toId}
                    </span>
                  )}
                  {cleanArtifact && (
                    <span className="ml-auto rounded bg-zinc-200/80 px-1.5 py-0.5 text-[10px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                      {cleanArtifact}
                    </span>
                  )}
                </div>
                <p className="mt-1.5 text-zinc-700 dark:text-zinc-300">
                  <TranslationWrapper
                    text={edge.label}
                    sourceLocale={studyLocale}
                    inline
                  />
                </p>
                {edge.hasBreakdown && cleanBreakdownReason && (
                  <p className="mt-1.5 flex items-start gap-1.5 font-medium text-red-700 dark:text-red-300">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      <TranslationWrapper
                        text={cleanBreakdownReason}
                        sourceLocale={studyLocale}
                        inline
                      />
                    </span>
                  </p>
                )}
                <EvidenceChipList
                  evidence={edge.evidence}
                  onSeek={onSeek}
                  className="mt-2"
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
