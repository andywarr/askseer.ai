/**
 * Shared SVG geometry and text-wrapping utilities for Contextual Inquiry
 * work model diagrams (Flow, Cultural, Physical/Environment).
 */

export interface Point {
  x: number;
  y: number;
}

/**
 * Wrap a label onto at most `maxLines` lines of `maxCharsPerLine` characters,
 * breaking on word boundaries and adding an ellipsis only if text still overflows.
 */
export function wrapSvgLines(
  text: string,
  maxCharsPerLine: number,
  maxLines = 2,
): string[] {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxCharsPerLine || maxLines <= 1) {
    return [
      cleaned.length > maxCharsPerLine
        ? `${cleaned.slice(0, Math.max(1, maxCharsPerLine - 1)).trimEnd()}…`
        : cleaned,
    ];
  }

  const words = cleaned.split(" ");
  const lines: string[] = [];
  let current = "";

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;

    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
      continue;
    }

    if (lines.length === maxLines - 1) {
      // Final line: fit as much of the remaining text as possible with ellipsis
      const remaining = [current, ...words.slice(i)].filter(Boolean).join(" ");
      lines.push(
        remaining.length > maxCharsPerLine
          ? `${remaining.slice(0, Math.max(1, maxCharsPerLine - 1)).trimEnd()}…`
          : remaining,
      );
      return lines;
    }

    if (current) {
      lines.push(current);
      current =
        word.length > maxCharsPerLine
          ? `${word.slice(0, Math.max(1, maxCharsPerLine - 1))}…`
          : word;
    } else {
      lines.push(`${word.slice(0, Math.max(1, maxCharsPerLine - 1))}…`);
      current = "";
    }
  }

  if (current) {
    lines.push(current);
  }

  return lines.slice(0, maxLines);
}

/**
 * Evaluate a quadratic Bézier curve at parameter `t` in [0, 1].
 * Using `t = 0.5` yields the true curve midpoint so edge label pills sit
 * squarely on the curve rather than floating at the control point.
 */
export function quadBezierPoint(
  p0: Point,
  ctrl: Point,
  p1: Point,
  t = 0.5,
): Point {
  const mt = 1 - t;
  return {
    x: mt * mt * p0.x + 2 * mt * t * ctrl.x + t * t * p1.x,
    y: mt * mt * p0.y + 2 * mt * t * ctrl.y + t * t * p1.y,
  };
}

/**
 * Compute the intersection point where the ray from rectangle center `(cx, cy)`
 * toward `(targetX, targetY)` exits the rectangle border (plus optional padding).
 */
export function rectBorderPoint(
  cx: number,
  cy: number,
  width: number,
  height: number,
  targetX: number,
  targetY: number,
  pad = 4,
): Point {
  const dx = targetX - cx;
  const dy = targetY - cy;
  if (dx === 0 && dy === 0) return { x: cx, y: cy };

  const halfW = width / 2 + pad;
  const halfH = height / 2 + pad;
  const tx = dx !== 0 ? halfW / Math.abs(dx) : Infinity;
  const ty = dy !== 0 ? halfH / Math.abs(dy) : Infinity;
  const t = Math.min(tx, ty);

  return {
    x: cx + dx * t,
    y: cy + dy * t,
  };
}

/**
 * Shortest distance from point `p` to line segment `a -> b`.
 * Used to detect chords that would slice across central or intermediate nodes.
 */
export function pointToSegmentDistance(p: Point, a: Point, b: Point): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(
    0,
    Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / lenSq),
  );
  const projX = a.x + t * vx;
  const projY = a.y + t * vy;
  return Math.hypot(p.x - projX, p.y - projY);
}

/**
 * Estimate a tight pill width for an SVG label based on character length.
 */
export function estimatePillWidth(
  text: string,
  fontSize = 10,
  padX = 16,
  maxWidth = 176,
): number {
  return Math.min(maxWidth, Math.max(44, Math.ceil(text.length * fontSize * 0.58 + padX)));
}

export interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Axis-aligned bounding-box intersection check with optional padding margin.
 */
export function boxesOverlap(a: RectBox, b: RectBox, pad = 2): boolean {
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

/**
 * Pick a collision-free placement for an edge badge along a quadratic Bézier curve.
 * Starts at the true midpoint (`t = 0.5`) and slides along `t` (with optional slight
 * perpendicular nudges) until it avoids all node boxes and already-placed badges.
 */
export function resolveCurveBadgePosition(params: {
  p0: Point;
  ctrl: Point;
  p1: Point;
  badgeW: number;
  badgeH: number;
  obstacles: RectBox[];
  placedBadges: RectBox[];
  viewBoxW: number;
  viewBoxH: number;
}): Point {
  const {
    p0,
    ctrl,
    p1,
    badgeW,
    badgeH,
    obstacles,
    placedBadges,
    viewBoxW,
    viewBoxH,
  } = params;

  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const dist = Math.hypot(dx, dy) || 1;
  const nx = -dy / dist;
  const ny = dx / dist;

  const tCandidates = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74];
  const nCandidates = [0, 14, -14, 24, -24];

  let bestPt = quadBezierPoint(p0, ctrl, p1, 0.5);
  let bestScore = Infinity;

  for (const nOff of nCandidates) {
    for (const t of tCandidates) {
      const base = quadBezierPoint(p0, ctrl, p1, t);
      const cx = base.x + nx * nOff;
      const cy = base.y + ny * nOff;
      const box: RectBox = {
        x: cx - badgeW / 2,
        y: cy - badgeH / 2,
        w: badgeW,
        h: badgeH,
      };

      const oob =
        box.x < 4 ||
        box.y < 4 ||
        box.x + box.w > viewBoxW - 4 ||
        box.y + box.h > viewBoxH - 4;
      if (oob) continue;

      let collisions = 0;
      for (const obs of obstacles) {
        if (boxesOverlap(box, obs, 3)) collisions += 2;
      }
      for (const pb of placedBadges) {
        if (boxesOverlap(box, pb, 4)) collisions += 3;
      }

      if (collisions === 0) {
        return { x: cx, y: cy };
      }

      const penalty =
        collisions * 100 + Math.abs(t - 0.5) * 20 + Math.abs(nOff);
      if (penalty < bestScore) {
        bestScore = penalty;
        bestPt = { x: cx, y: cy };
      }
    }
  }

  return bestPt;
}
