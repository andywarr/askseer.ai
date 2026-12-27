"use client";

import { useId, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Info,
  Layers,
  Monitor,
  Zap,
} from "lucide-react";
import type { PhysicalModel } from "@/apps/shared/contextualInquirySchema";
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

interface PhysicalModelDiagramProps {
  data: PhysicalModel;
  studyLocale?: string;
  onSeek?: (payload: EvidenceSeekPayload) => void;
  emptyLabel?: string;
}

const ENV_META = {
  digital: {
    heading: "Digital Workspace & Tool Environment",
    badge: "Digital Workspace",
    icon: Monitor,
    badgeClass:
      "bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300",
    zoneFill: "#f0f9ff",
    zoneStroke: "#0284c7",
  },
  physical: {
    heading: "Physical Workspace & Environment Layout",
    badge: "Physical Environment",
    icon: Building2,
    badgeClass:
      "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300",
    zoneFill: "#ecfdf5",
    zoneStroke: "#059669",
  },
  hybrid: {
    heading: "Hybrid Physical & Digital Environment",
    badge: "Hybrid Environment",
    icon: Layers,
    badgeClass:
      "bg-violet-100 text-violet-800 dark:bg-violet-950/60 dark:text-violet-300",
    zoneFill: "#f5f3ff",
    zoneStroke: "#7c3aed",
  },
} as const;

type PhysicalMovementPath = PhysicalModel["movementPaths"][number];

interface PathBundle {
  index: number;
  key: string;
  fromZoneId: string;
  toZoneId: string;
  paths: PhysicalMovementPath[];
  hasBreakdown: boolean;
  hasReverse: boolean;
  badgeText: string;
  badgeW: number;
  badgeH: number;
}

export function PhysicalModelDiagram({
  data,
  studyLocale = "en",
  onSeek,
  emptyLabel = "No environment or workspace layout details were captured.",
}: PhysicalModelDiagramProps) {
  const uid = useId().replace(/:/g, "");
  const [hoveredZoneId, setHoveredZoneId] = useState<string | null>(null);
  const [hoveredPathKey, setHoveredPathKey] = useState<string | null>(null);

  const zones = data?.zones || [];
  const movementPaths = data?.movementPaths || [];
  const interruptions = data?.interruptions || [];
  const envType = data?.environmentType || "digital";
  const meta = ENV_META[envType] || ENV_META.digital;
  const EnvIcon = meta.icon;
  const cleanInsufficientNote = cleanDisplayString(
    data?.insufficientEvidenceNote,
  );

  // Bundle same-direction movement paths into compact numbered badges matching cards below
  const pathBundles = useMemo<PathBundle[]>(() => {
    const map = new Map<string, PhysicalMovementPath[]>();
    for (const path of movementPaths) {
      if (
        !path.fromZoneId ||
        !path.toZoneId ||
        path.fromZoneId === path.toZoneId
      ) {
        continue;
      }
      const key = `${path.fromZoneId}->${path.toZoneId}`;
      const existing = map.get(key);
      if (existing) {
        existing.push(path);
      } else {
        map.set(key, [path]);
      }
    }

    const result: PathBundle[] = [];
    let counter = 1;
    for (const [key, paths] of map.entries()) {
      const { fromZoneId, toZoneId } = paths[0];
      const hasBreakdown = paths.some((p) => p.hasBreakdown);
      const hasReverse = map.has(`${toZoneId}->${fromZoneId}`);
      const index = counter++;
      const badgeText =
        paths.length > 1 ? `${index} · ${paths.length}×` : `${index}`;
      const badgeW =
        paths.length > 1 ? Math.max(42, badgeText.length * 6.5 + 14) : 24;
      const badgeH = 24;

      result.push({
        index,
        key,
        fromZoneId,
        toZoneId,
        paths,
        hasBreakdown,
        hasReverse,
        badgeText,
        badgeW,
        badgeH,
      });
    }
    return result;
  }, [movementPaths]);

  const bundleByKey = useMemo(
    () => new Map(pathBundles.map((b) => [b.key, b])),
    [pathBundles],
  );

  if (!data?.summary && zones.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-zinc-300 p-8 text-center text-sm text-zinc-500 dark:border-zinc-700">
        {emptyLabel}
      </div>
    );
  }

  // Spacious grid layout for SVG workspace zones with clean gutters for badges
  const cols =
    zones.length <= 2
      ? Math.max(1, zones.length)
      : zones.length <= 4
        ? 2
        : 3;
  const rows = Math.max(1, Math.ceil(zones.length / cols));
  const boxW = 248;
  const boxH = 138;
  const gapX = 78;
  const gapY = 82;
  const padX = 36;
  const padY = 38;
  const svgWidth = Math.max(
    580,
    cols * boxW + (cols - 1) * gapX + padX * 2,
  );
  const svgHeight = rows * boxH + (rows - 1) * gapY + padY * 2;

  const zoneCoords = new Map<
    string,
    { x: number; y: number; cx: number; cy: number; row: number; col: number }
  >();
  zones.forEach((zone, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = padX + col * (boxW + gapX);
    const y = padY + row * (boxH + gapY);
    zoneCoords.set(zone.id, {
      x,
      y,
      cx: x + boxW / 2,
      cy: y + boxH / 2,
      row,
      col,
    });
  });

  const zoneNameById = new Map(zones.map((z) => [z.id, z.name]));
  const arrowId = `ci-phys-arrow-${uid}`;
  const redArrowId = `ci-phys-arrow-red-${uid}`;

  // Compute collision-free badge placements against all zone boxes and other badges
  const zoneObstacles: RectBox[] = Array.from(zoneCoords.values()).map((z) => ({
    x: z.x,
    y: z.y,
    w: boxW,
    h: boxH,
  }));

  const placedBadges: RectBox[] = [];
  const pathLayouts = pathBundles
    .map((bundle) => {
      const from = zoneCoords.get(bundle.fromZoneId);
      const to = zoneCoords.get(bundle.toZoneId);
      if (!from || !to) return null;

      const p0 = rectBorderPoint(
        from.cx,
        from.cy,
        boxW,
        boxH,
        to.cx,
        to.cy,
        4,
      );
      const p1 = rectBorderPoint(
        to.cx,
        to.cy,
        boxW,
        boxH,
        from.cx,
        from.cy,
        8,
      );

      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const dist = Math.hypot(dx, dy) || 1;
      const nx = -dy / dist;
      const ny = dx / dist;
      const midX = (p0.x + p1.x) / 2;
      const midY = (p0.y + p1.y) / 2;

      // Detect if this path cuts across any intermediate zone box
      let blocker: { cx: number; cy: number } | null = null;
      for (const [zId, zPos] of zoneCoords.entries()) {
        if (zId === bundle.fromZoneId || zId === bundle.toZoneId) {
          continue;
        }
        if (
          pointToSegmentDistance({ x: zPos.cx, y: zPos.cy }, p0, p1) < 105
        ) {
          blocker = zPos;
          break;
        }
      }

      let ctrlX: number;
      let ctrlY: number;
      if (blocker) {
        const sign =
          (midX - blocker.cx) * nx + (midY - blocker.cy) * ny >= 0 ? 1 : -1;
        const push = bundle.hasReverse
          ? bundle.fromZoneId < bundle.toZoneId
            ? 98
            : 54
          : 84;
        ctrlX = midX + nx * sign * push;
        ctrlY = midY + ny * sign * push;
      } else {
        const offset = bundle.hasReverse ? 28 : 14;
        ctrlX = midX + nx * offset;
        ctrlY = midY + ny * offset;
      }

      const badgePt = resolveCurveBadgePosition({
        p0,
        ctrl: { x: ctrlX, y: ctrlY },
        p1,
        badgeW: bundle.badgeW,
        badgeH: bundle.badgeH,
        obstacles: zoneObstacles,
        placedBadges,
        viewBoxW: svgWidth,
        viewBoxH: svgHeight,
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

  const isHovering = Boolean(hoveredZoneId || hoveredPathKey);

  const isBundleActive = (bundle: PathBundle) => {
    if (!isHovering) return true;
    if (hoveredPathKey) return bundle.key === hoveredPathKey;
    if (hoveredZoneId) {
      return (
        bundle.fromZoneId === hoveredZoneId ||
        bundle.toZoneId === hoveredZoneId
      );
    }
    return true;
  };

  const hoveredBundle = hoveredPathKey
    ? bundleByKey.get(hoveredPathKey)
    : undefined;

  return (
    <div className="flex flex-col gap-5 rounded-xl border border-zinc-200 bg-white p-5 shadow-xs dark:border-zinc-800 dark:bg-zinc-900">
      {/* Environment Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <EnvIcon className="h-4 w-4 text-zinc-600 dark:text-zinc-300" />
          <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            {meta.heading}
          </h3>
        </div>
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${meta.badgeClass}`}
        >
          {meta.badge}
        </span>
      </div>

      {/* Screen-share / insufficient physical evidence note */}
      {cleanInsufficientNote && (
        <div className="flex items-start gap-2.5 rounded-lg border border-sky-200 bg-sky-50/70 px-3.5 py-2.5 text-xs text-sky-900 dark:border-sky-900/60 dark:bg-sky-950/30 dark:text-sky-200">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400" />
          <p className="leading-relaxed">
            <TranslationWrapper
              text={cleanInsufficientNote}
              sourceLocale={studyLocale}
              inline
            />
          </p>
        </div>
      )}

      {data.summary && (
        <p className="text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
          <TranslationWrapper
            text={data.summary}
            sourceLocale={studyLocale}
            inline
          />
        </p>
      )}

      {/* SVG Zone Map */}
      {zones.length > 0 && (
        <div className="w-full overflow-x-auto rounded-lg border border-zinc-200 bg-zinc-50/60 p-2 dark:border-zinc-800 dark:bg-zinc-950/50">
          <svg
            viewBox={`0 0 ${svgWidth} ${svgHeight}`}
            role="img"
            aria-label={`${meta.heading} Map`}
            className="mx-auto h-auto w-full max-w-[920px] select-none"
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
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#475569" />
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

            {/* Zone Rectangles */}
            {zones.map((zone) => {
              const pos = zoneCoords.get(zone.id);
              if (!pos) return null;
              const titleLines = wrapSvgLines(zone.name, 26, 2);
              const toolsPreview = (zone.tools || []).slice(0, 3).join(", ");
              const shortTools = wrapSvgLines(toolsPreview, 34, 1)[0] || "";
              const firstActivity = (zone.activities || [])[0] || "";
              const shortActivity =
                wrapSvgLines(firstActivity, 36, 1)[0] || "";
              const hasConstraints = (zone.constraints || []).length > 0;
              const isZoneHighlighted =
                !isHovering ||
                hoveredZoneId === zone.id ||
                pathBundles.some(
                  (b) =>
                    (hoveredPathKey === b.key ||
                      (hoveredZoneId &&
                        (b.fromZoneId === hoveredZoneId ||
                          b.toZoneId === hoveredZoneId))) &&
                    (b.fromZoneId === zone.id || b.toZoneId === zone.id),
                );
              const bodyOffset = titleLines.length === 2 ? 15 : 0;

              return (
                <g
                  key={zone.id}
                  transform={`translate(${pos.x}, ${pos.y})`}
                  className="cursor-pointer transition-opacity duration-150"
                  style={{ opacity: isZoneHighlighted ? 1 : 0.35 }}
                  onMouseEnter={() => setHoveredZoneId(zone.id)}
                  onMouseLeave={() => setHoveredZoneId(null)}
                >
                  <title>{zone.name}</title>
                  <rect
                    width={boxW}
                    height={boxH}
                    rx={12}
                    fill={meta.zoneFill}
                    stroke={hasConstraints ? "#f59e0b" : meta.zoneStroke}
                    strokeWidth={hoveredZoneId === zone.id ? 2.5 : 1.75}
                  />
                  <text
                    x={14}
                    y={24}
                    fontSize="12"
                    fontWeight="700"
                    fill="#0f172a"
                  >
                    {titleLines[0]}
                  </text>
                  {titleLines[1] && (
                    <text
                      x={14}
                      y={39}
                      fontSize="12"
                      fontWeight="700"
                      fill="#0f172a"
                    >
                      {titleLines[1]}
                    </text>
                  )}
                  {shortTools && (
                    <text
                      x={14}
                      y={49 + bodyOffset}
                      fontSize="10"
                      fill="#334155"
                    >
                      Tools: {shortTools}
                    </text>
                  )}
                  {shortActivity && (
                    <text
                      x={14}
                      y={67 + bodyOffset}
                      fontSize="10"
                      fill="#475569"
                    >
                      {shortActivity}
                    </text>
                  )}
                  {hasConstraints && (
                    <text
                      x={14}
                      y={boxH - 13}
                      fontSize="9.5"
                      fontWeight="600"
                      fill="#b45309"
                    >
                      {zone.constraints.length} constraint
                      {zone.constraints.length === 1 ? "" : "s"}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Movement / Context-Switch Paths with Collision-Free Numbered Badges */}
            {pathLayouts.map(({ bundle, p0, p1, ctrlX, ctrlY, badgePt }) => {
              const active = isBundleActive(bundle);

              return (
                <g
                  key={bundle.key}
                  className="cursor-pointer transition-opacity duration-150"
                  style={{ opacity: active ? 1 : 0.16 }}
                  onMouseEnter={() => setHoveredPathKey(bundle.key)}
                  onMouseLeave={() => setHoveredPathKey(null)}
                >
                  <title>
                    {`${zoneNameById.get(bundle.fromZoneId) || bundle.fromZoneId} → ${zoneNameById.get(bundle.toZoneId) || bundle.toZoneId}: ${bundle.paths.map((p) => p.label).join(" / ")}`}
                  </title>
                  <path
                    d={`M ${p0.x} ${p0.y} Q ${ctrlX} ${ctrlY} ${p1.x} ${p1.y}`}
                    fill="none"
                    stroke={bundle.hasBreakdown ? "#dc2626" : "#475569"}
                    strokeWidth={bundle.hasBreakdown ? 2.25 : 1.75}
                    strokeDasharray={bundle.hasBreakdown ? "5 4" : undefined}
                    markerEnd={
                      bundle.hasBreakdown
                        ? `url(#${redArrowId})`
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
                    stroke={bundle.hasBreakdown ? "#dc2626" : "#475569"}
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
          </svg>

          {/* Live hover readout strip (zero layout shift) */}
          {pathBundles.length > 0 && (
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
                    {zoneNameById.get(hoveredBundle.fromZoneId) ||
                      hoveredBundle.fromZoneId}
                    {" → "}
                    {zoneNameById.get(hoveredBundle.toZoneId) ||
                      hoveredBundle.toZoneId}
                    :{" "}
                    <span className="font-normal text-zinc-600 dark:text-zinc-400">
                      {hoveredBundle.paths.map((p) => p.label).join(" · ")}
                    </span>
                  </span>
                </>
              ) : (
                <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                  Numbers match the Movement &amp; Attention Paths below. Hover any badge or zone to inspect.
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Detailed Zone Breakdown Cards */}
      {zones.length > 0 && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {zones.map((zone) => (
            <div
              key={`detail-${zone.id}`}
              className={`rounded-lg border border-zinc-200 bg-zinc-50/60 p-3.5 text-xs transition-all dark:border-zinc-800 dark:bg-zinc-950/50 ${
                hoveredZoneId === zone.id
                  ? "ring-2 ring-indigo-400/70 dark:ring-indigo-500/70"
                  : ""
              }`}
              onMouseEnter={() => setHoveredZoneId(zone.id)}
              onMouseLeave={() => setHoveredZoneId(null)}
            >
              <h4 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                <TranslationWrapper
                  text={zone.name}
                  sourceLocale={studyLocale}
                  inline
                />
              </h4>
              {zone.tools.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {zone.tools.map((tool, tIdx) => (
                    <span
                      key={tIdx}
                      className="rounded bg-white px-2 py-0.5 text-[11px] font-medium text-zinc-700 ring-1 ring-zinc-200 dark:bg-zinc-900 dark:text-zinc-300 dark:ring-zinc-700"
                    >
                      {tool}
                    </span>
                  ))}
                </div>
              )}
              {zone.activities.length > 0 && (
                <ul className="mt-2 list-disc space-y-0.5 pl-4 text-zinc-600 dark:text-zinc-400">
                  {zone.activities.map((act, aIdx) => (
                    <li key={aIdx}>
                      <TranslationWrapper
                        text={act}
                        sourceLocale={studyLocale}
                        inline
                      />
                    </li>
                  ))}
                </ul>
              )}
              {zone.constraints.length > 0 && (
                <div className="mt-2 rounded bg-amber-50/80 p-2 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                  <p className="font-semibold">Constraints:</p>
                  <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
                    {zone.constraints.map((c, cIdx) => (
                      <li key={cIdx}>
                        <TranslationWrapper
                          text={c}
                          sourceLocale={studyLocale}
                          inline
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Movement & Attention Paths List (full readable labels with matching numbers) */}
      {movementPaths.length > 0 && (
        <div className="flex flex-col gap-2">
          <h4 className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">
            Movement &amp; Attention Paths
          </h4>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {movementPaths.map((path, idx) => {
              const fromName =
                zoneNameById.get(path.fromZoneId) || path.fromZoneId;
              const toName = zoneNameById.get(path.toZoneId) || path.toZoneId;
              const cleanBreakdownReason = cleanDisplayString(
                path.breakdownReason,
              );
              const pathKey = `${path.fromZoneId}->${path.toZoneId}`;
              const bundle = bundleByKey.get(pathKey);
              return (
                <div
                  key={path.id || `path-detail-${idx}`}
                  className={`rounded-lg border p-3 text-xs transition-all ${
                    path.hasBreakdown
                      ? "border-red-200 bg-red-50/40 dark:border-red-900/60 dark:bg-red-950/20"
                      : "border-zinc-200 bg-zinc-50/60 dark:border-zinc-800 dark:bg-zinc-950/50"
                  } ${
                    hoveredPathKey === pathKey
                      ? "ring-2 ring-indigo-400/70 dark:ring-indigo-500/70"
                      : ""
                  }`}
                  onMouseEnter={() => setHoveredPathKey(pathKey)}
                  onMouseLeave={() => setHoveredPathKey(null)}
                >
                  <div className="flex flex-wrap items-center gap-1.5 font-semibold text-zinc-900 dark:text-zinc-100">
                    {bundle && (
                      <span
                        className={`inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1 text-[10px] font-bold ${
                          path.hasBreakdown
                            ? "bg-red-600 text-white"
                            : "bg-zinc-800 text-white dark:bg-zinc-200 dark:text-zinc-900"
                        }`}
                      >
                        {bundle.index}
                      </span>
                    )}
                    <span>{fromName}</span>
                    <ArrowRight className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    <span>{toName}</span>
                  </div>
                  <p className="mt-1 leading-relaxed text-zinc-700 dark:text-zinc-300">
                    <TranslationWrapper
                      text={path.label}
                      sourceLocale={studyLocale}
                      inline
                    />
                  </p>
                  {path.hasBreakdown && cleanBreakdownReason && (
                    <p className="mt-1 flex items-start gap-1 font-medium text-red-700 dark:text-red-300">
                      <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                      <span>
                        <TranslationWrapper
                          text={cleanBreakdownReason}
                          sourceLocale={studyLocale}
                          inline
                        />
                      </span>
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Interruptions & Breakdowns */}
      {(interruptions.length > 0 ||
        movementPaths.some(
          (p) => p.hasBreakdown && cleanDisplayString(p.breakdownReason),
        )) && (
        <div className="rounded-lg border border-red-200 bg-red-50/50 p-3.5 text-xs text-red-900 dark:border-red-900/60 dark:bg-red-950/20 dark:text-red-200">
          <p className="mb-1.5 flex items-center gap-1.5 font-semibold">
            <Zap className="h-3.5 w-3.5" />
            Interruptions &amp; Context-Switching Friction
          </p>
          <ul className="list-disc space-y-1 pl-4">
            {interruptions.map((item, idx) => (
              <li key={`int-${idx}`}>
                <TranslationWrapper
                  text={item}
                  sourceLocale={studyLocale}
                  inline
                />
              </li>
            ))}
            {movementPaths
              .filter(
                (p) => p.hasBreakdown && cleanDisplayString(p.breakdownReason),
              )
              .map((p, idx) => (
                <li key={`mp-${idx}`} className="flex items-start gap-1">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>
                    <TranslationWrapper
                      text={`${p.label}: ${cleanDisplayString(p.breakdownReason)}`}
                      sourceLocale={studyLocale}
                      inline
                    />
                  </span>
                </li>
              ))}
          </ul>
        </div>
      )}

      <EvidenceChipList evidence={data.evidence} onSeek={onSeek} />
    </div>
  );
}
