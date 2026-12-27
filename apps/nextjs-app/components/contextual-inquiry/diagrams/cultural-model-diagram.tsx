"use client";

import { useId, useState } from "react";
import { AlertTriangle, ShieldAlert } from "lucide-react";
import type {
  CulturalInfluencer,
  CulturalModel,
} from "@/apps/shared/contextualInquirySchema";
import { TranslationWrapper } from "@/apps/nextjs-app/components/i18n/translation-wrapper";
import {
  cleanDisplayString,
  EvidenceChipList,
  type EvidenceSeekPayload,
} from "../evidence-chip";
import { rectBorderPoint, wrapSvgLines } from "./svg-utils";

interface CulturalModelDiagramProps {
  data: CulturalModel;
  studyLocale?: string;
  onSeek?: (payload: EvidenceSeekPayload) => void;
  emptyLabel?: string;
}

const CATEGORY_STYLES: Record<
  CulturalInfluencer["category"],
  { fill: string; stroke: string; badge: string }
> = {
  policy: {
    fill: "#fef2f2",
    stroke: "#ef4444",
    badge: "bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300",
  },
  organization: {
    fill: "#eef2ff",
    stroke: "#6366f1",
    badge:
      "bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300",
  },
  peer: {
    fill: "#ecfdf5",
    stroke: "#10b981",
    badge:
      "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300",
  },
  customer: {
    fill: "#fffbeb",
    stroke: "#f59e0b",
    badge:
      "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
  },
  norm: {
    fill: "#f5f3ff",
    stroke: "#8b5cf6",
    badge:
      "bg-violet-100 text-violet-800 dark:bg-violet-950/60 dark:text-violet-300",
  },
};

export function CulturalModelDiagram({
  data,
  studyLocale = "en",
  onSeek,
  emptyLabel = "No cultural influences or organizational constraints were observed.",
}: CulturalModelDiagramProps) {
  const uid = useId().replace(/:/g, "");
  const [hoveredInfId, setHoveredInfId] = useState<string | null>(null);

  const influencers = data?.influencers || [];
  const pressures = data?.pressures || [];
  const norms = data?.norms || [];

  if (influencers.length === 0 && pressures.length === 0 && norms.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-zinc-300 p-8 text-center text-sm text-zinc-500 dark:border-zinc-700">
        {emptyLabel}
      </div>
    );
  }

  const width = 880;
  const height = 490;
  const cx = width / 2;
  const cy = height / 2;
  const rx = 312;
  const ry = 176;

  const coreW = 166;
  const coreH = 74;
  const nodeW = 192;
  const nodeH = 66;

  const coreTitle = (data.coreRole || "Primary User").trim();
  const isVerboseCoreRole = coreTitle.length > 34;
  const coreLines = isVerboseCoreRole
    ? ["Primary Role"]
    : wrapSvgLines(coreTitle, 18, 2);

  const arrowId = `ci-cult-arrow-${uid}`;
  const redArrowId = `ci-cult-arrow-red-${uid}`;

  return (
    <div className="flex flex-col gap-5 rounded-xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
      {/* If a long role description was provided, show it cleanly above the diagram */}
      {isVerboseCoreRole && (
        <p className="rounded-lg border border-indigo-100 bg-indigo-50/50 px-3.5 py-2.5 text-xs leading-relaxed text-zinc-700 dark:border-indigo-900/50 dark:bg-indigo-950/20 dark:text-zinc-300">
          <span className="font-semibold text-indigo-800 dark:text-indigo-300">
            Core Role:{" "}
          </span>
          <TranslationWrapper
            text={coreTitle}
            sourceLocale={studyLocale}
            inline
          />
        </p>
      )}

      {/* Legend */}
      <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-600 dark:text-zinc-400">
        {(
          ["policy", "organization", "peer", "customer", "norm"] as const
        ).map((cat) => (
          <span key={cat} className="inline-flex items-center gap-1.5 capitalize">
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: CATEGORY_STYLES[cat].stroke }}
            />
            {cat}
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5 text-red-600 dark:text-red-400">
          <span className="h-0.5 w-4 border-t-2 border-dashed border-red-500" />
          Tension / Breakdown
        </span>
      </div>

      {/* Concentric SVG Influence Field */}
      <div className="w-full overflow-x-auto rounded-lg border border-zinc-200 bg-zinc-50/60 p-2 dark:border-zinc-800 dark:bg-zinc-950/50">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Contextual Design Cultural Model Diagram"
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
              id={redArrowId}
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

          {/* Concentric Field Rings */}
          <ellipse
            cx={cx}
            cy={cy}
            rx={rx + 28}
            ry={ry + 22}
            fill="none"
            stroke="#e2e8f0"
            strokeWidth={1.25}
            strokeDasharray="6 6"
          />
          <ellipse
            cx={cx}
            cy={cy}
            rx={176}
            ry={102}
            fill="#f8fafc"
            stroke="#cbd5e1"
            strokeWidth={1}
            strokeDasharray="4 4"
          />

          {/* Inward Influence Arrows */}
          {influencers.map((inf, idx) => {
            const infKey = inf.id || `inf-${idx}`;
            const angle =
              (2 * Math.PI * idx) / Math.max(1, influencers.length) -
              Math.PI / 2;
            const ix = cx + Math.cos(angle) * rx;
            const iy = cy + Math.sin(angle) * ry;

            const startPt = rectBorderPoint(ix, iy, nodeW, nodeH, cx, cy, 4);
            const endPt = rectBorderPoint(cx, cy, coreW, coreH, ix, iy, 8);
            const highlighted = !hoveredInfId || hoveredInfId === infKey;

            return (
              <line
                key={`arrow-${infKey}`}
                x1={startPt.x}
                y1={startPt.y}
                x2={endPt.x}
                y2={endPt.y}
                stroke={inf.hasBreakdown ? "#dc2626" : "#64748b"}
                strokeWidth={inf.hasBreakdown || inf.isConstraint ? 2.1 : 1.5}
                strokeDasharray={inf.hasBreakdown ? "5 4" : undefined}
                markerEnd={
                  inf.hasBreakdown ? `url(#${redArrowId})` : `url(#${arrowId})`
                }
                style={{ opacity: highlighted ? 1 : 0.2 }}
                className="transition-opacity duration-150"
              />
            );
          })}

          {/* Core User Role Center Node */}
          <g transform={`translate(${cx - coreW / 2}, ${cy - coreH / 2})`}>
            <rect
              width={coreW}
              height={coreH}
              rx={36}
              fill="#eef2ff"
              stroke="#4f46e5"
              strokeWidth={2.5}
            />
            <text
              x={coreW / 2}
              y={coreLines.length === 1 ? 28 : 22}
              textAnchor="middle"
              fontSize="9"
              fontWeight="700"
              letterSpacing="0.06em"
              fill="#4338ca"
            >
              CORE ROLE
            </text>
            {coreLines.length === 1 ? (
              <text
                x={coreW / 2}
                y={48}
                textAnchor="middle"
                fontSize="12.5"
                fontWeight="700"
                fill="#0f172a"
              >
                {coreLines[0]}
              </text>
            ) : (
              <>
                <text
                  x={coreW / 2}
                  y={40}
                  textAnchor="middle"
                  fontSize="11.5"
                  fontWeight="700"
                  fill="#0f172a"
                >
                  {coreLines[0]}
                </text>
                <text
                  x={coreW / 2}
                  y={55}
                  textAnchor="middle"
                  fontSize="11.5"
                  fontWeight="700"
                  fill="#0f172a"
                >
                  {coreLines[1]}
                </text>
              </>
            )}
          </g>

          {/* Influencer Nodes (2-line wrapped titles, zero truncation on standard names) */}
          {influencers.map((inf, idx) => {
            const infKey = inf.id || `inf-${idx}`;
            const angle =
              (2 * Math.PI * idx) / Math.max(1, influencers.length) -
              Math.PI / 2;
            const ix = cx + Math.cos(angle) * rx;
            const iy = cy + Math.sin(angle) * ry;
            const style =
              CATEGORY_STYLES[inf.category] || CATEGORY_STYLES.norm;
            const titleLines = wrapSvgLines(inf.name, 23, 2);
            const metaParts = [
              inf.category.toUpperCase(),
              inf.isConstraint ? "CONSTRAINT" : null,
              inf.hasBreakdown ? "BREAKDOWN" : null,
            ].filter(Boolean);
            const highlighted = !hoveredInfId || hoveredInfId === infKey;

            return (
              <g
                key={`node-${infKey}`}
                transform={`translate(${ix - nodeW / 2}, ${iy - nodeH / 2})`}
                className="cursor-pointer transition-opacity duration-150"
                style={{ opacity: highlighted ? 1 : 0.3 }}
                onMouseEnter={() => setHoveredInfId(infKey)}
                onMouseLeave={() => setHoveredInfId(null)}
              >
                <title>{`${inf.name}: ${inf.influence}`}</title>
                <rect
                  width={nodeW}
                  height={nodeH}
                  rx={14}
                  fill={style.fill}
                  stroke={inf.hasBreakdown ? "#dc2626" : style.stroke}
                  strokeWidth={inf.hasBreakdown ? 2.25 : 1.75}
                />
                {titleLines.length === 1 ? (
                  <text
                    x={nodeW / 2}
                    y={28}
                    textAnchor="middle"
                    fontSize="11.5"
                    fontWeight="700"
                    fill="#0f172a"
                  >
                    {titleLines[0]}
                  </text>
                ) : (
                  <>
                    <text
                      x={nodeW / 2}
                      y={22}
                      textAnchor="middle"
                      fontSize="11"
                      fontWeight="700"
                      fill="#0f172a"
                    >
                      {titleLines[0]}
                    </text>
                    <text
                      x={nodeW / 2}
                      y={37}
                      textAnchor="middle"
                      fontSize="11"
                      fontWeight="700"
                      fill="#0f172a"
                    >
                      {titleLines[1]}
                    </text>
                  </>
                )}
                <text
                  x={nodeW / 2}
                  y={nodeH - 10}
                  textAnchor="middle"
                  fontSize="8.5"
                  fontWeight="700"
                  fill={inf.hasBreakdown ? "#b91c1c" : "#475569"}
                >
                  {metaParts.join(" · ")}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Influencer Detail Cards */}
      {influencers.length > 0 && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {influencers.map((inf, idx) => {
            const infKey = inf.id || `inf-${idx}`;
            const style =
              CATEGORY_STYLES[inf.category] || CATEGORY_STYLES.norm;
            const cleanBreakdownReason = cleanDisplayString(
              inf.breakdownReason,
            );
            return (
              <div
                key={`card-${infKey}`}
                className={`rounded-lg border p-3.5 text-xs transition-all ${
                  inf.hasBreakdown
                    ? "border-red-200 bg-red-50/40 dark:border-red-900/60 dark:bg-red-950/20"
                    : "border-zinc-200 bg-zinc-50/60 dark:border-zinc-800 dark:bg-zinc-950/50"
                } ${
                  hoveredInfId === infKey
                    ? "ring-2 ring-indigo-400/70 dark:ring-indigo-500/70"
                    : ""
                }`}
                onMouseEnter={() => setHoveredInfId(infKey)}
                onMouseLeave={() => setHoveredInfId(null)}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    <TranslationWrapper
                      text={inf.name}
                      sourceLocale={studyLocale}
                      inline
                    />
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${style.badge}`}
                    >
                      {inf.category}
                    </span>
                    {inf.isConstraint && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                        <ShieldAlert className="h-3 w-3" />
                        Constraint
                      </span>
                    )}
                  </div>
                </div>
                <p className="mt-1.5 leading-relaxed text-zinc-700 dark:text-zinc-300">
                  <TranslationWrapper
                    text={inf.influence}
                    sourceLocale={studyLocale}
                    inline
                  />
                </p>
                {inf.hasBreakdown && cleanBreakdownReason && (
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
                  evidence={inf.evidence}
                  onSeek={onSeek}
                  className="mt-2"
                />
              </div>
            );
          })}
        </div>
      )}

      {/* Pressures & Norms Summary */}
      {(pressures.length > 0 || norms.length > 0) && (
        <div className="grid grid-cols-1 gap-4 border-t border-zinc-200 pt-4 sm:grid-cols-2 dark:border-zinc-800">
          {pressures.length > 0 && (
            <div>
              <h4 className="mb-2 text-xs font-semibold tracking-wide text-zinc-500 uppercase">
                Observed Pressures &amp; Expectations
              </h4>
              <ul className="list-disc space-y-1 pl-4 text-xs text-zinc-700 dark:text-zinc-300">
                {pressures.map((p, idx) => (
                  <li key={idx}>
                    <TranslationWrapper
                      text={p}
                      sourceLocale={studyLocale}
                      inline
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}
          {norms.length > 0 && (
            <div>
              <h4 className="mb-2 text-xs font-semibold tracking-wide text-zinc-500 uppercase">
                Shared Norms &amp; Unspoken Rules
              </h4>
              <ul className="list-disc space-y-1 pl-4 text-xs text-zinc-700 dark:text-zinc-300">
                {norms.map((n, idx) => (
                  <li key={idx}>
                    <TranslationWrapper
                      text={n}
                      sourceLocale={studyLocale}
                      inline
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
