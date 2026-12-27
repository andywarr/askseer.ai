export type StudyBadgeType = "new" | "preview";

export interface StudyConfig {
  href: string;
  key:
    | "analysis"
    | "inquiry"
    | "evaluation"
    | "live"
    | "interview"
    | "persona"
    | "walkthrough";
  /** ISO date (YYYY-MM-DD) when the study type was introduced. Shows a "New" badge for 30 days. */
  addedAt?: string;
  /** Optional explicit badge override (e.g., "preview"). */
  badge?: StudyBadgeType;
}

export const NEW_BADGE_DURATION_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const STUDY_CONFIGS: StudyConfig[] = [
  {
    href: "/analysis/new",
    key: "analysis",
    addedAt: "2026-02-23",
  },
  {
    href: "/inquiry/new",
    key: "inquiry",
    addedAt: "2026-12-26",
  },
  {
    href: "/evaluation/new",
    key: "evaluation",
  },
  {
    href: "/live/new",
    key: "live",
    addedAt: "2026-03-03",
  },
  {
    href: "/interview/new",
    key: "interview",
    addedAt: "2026-04-30",
  },
  {
    href: "/persona/new",
    key: "persona",
    addedAt: "2025-08-12",
  },
  {
    href: "/walkthrough/new",
    key: "walkthrough",
  },
];

export function isWithinNewBadgeWindow(
  addedAt: string | undefined,
  now: Date = new Date(),
): boolean {
  if (!addedAt) return false;
  const addedTime = Date.parse(addedAt);
  if (Number.isNaN(addedTime)) return false;

  const elapsedMs = now.getTime() - addedTime;
  return elapsedMs >= 0 && elapsedMs < NEW_BADGE_DURATION_DAYS * MS_PER_DAY;
}

export function resolveStudyBadge(
  config: Pick<StudyConfig, "addedAt" | "badge">,
  now: Date = new Date(),
): StudyBadgeType | undefined {
  if (config.badge) return config.badge;
  if (isWithinNewBadgeWindow(config.addedAt, now)) return "new";
  return undefined;
}
