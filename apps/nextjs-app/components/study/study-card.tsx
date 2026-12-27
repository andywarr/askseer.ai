"use client";

// React imports
import { useState, useEffect, useRef, memo } from "react";

// Next imports
import Image from "next/image";
import { useRouter } from "next/navigation";

// UI component imports
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
} from "@/apps/nextjs-app/components/ui/card";
import { Skeleton } from "@/apps/nextjs-app/components/ui/skeleton";
import { Badge } from "@/apps/nextjs-app/components/ui/badge";
import { Button } from "@/apps/nextjs-app/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/apps/nextjs-app/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/apps/nextjs-app/components/ui/tooltip";

// next-intl imports
import { useTranslations, useLocale } from "next-intl";

// Lib imports
import { cn } from "@/apps/nextjs-app/lib/utils/utils";
import { retryStudy } from "@/apps/nextjs-app/lib/actions/study-lifecycle-actions";
import { deleteStudy, getStudyStatus } from "@/apps/nextjs-app/lib/db/data";
import { deleteS3Objects } from "@/apps/nextjs-app/lib/actions/s3-actions";
import {
  type StudySummary,
  getStudyHref,
  formatDate,
} from "@/apps/nextjs-app/lib/utils/study-helpers";

// Prisma imports
import { StudyStatus, StudyType } from "@prisma/client";

// Other imports
import {
  MoreVertical,
  ExternalLink,
  Trash2,
  RotateCcw,
  Loader2,
  Share,
} from "lucide-react";

// Star study component
import { BookmarkStudyButton } from "@/apps/nextjs-app/components/study/bookmark-study-button";
import { ShareStudyButton } from "@/apps/nextjs-app/components/study/share-study-button";

type StudyCardProps = {
  study: StudySummary;
  currentUserId: string;
  previewUrl?: string | null;
  canManage?: boolean;
  canView?: boolean;
  className?: string;
  imageClassName?: string;
  imagePriority?: boolean;
  personaVersion?: number;
  isBookmarked?: boolean;
  hasAssociatedStudies?: boolean;
};

export const StudyCard = memo(function StudyCard({
  study,
  currentUserId,
  previewUrl,
  canManage,
  canView,
  className,
  imageClassName,
  imagePriority,
  personaVersion,
  isBookmarked = false,
  hasAssociatedStudies = false,
}: StudyCardProps) {
  const router = useRouter();
  const t = useTranslations("StudyCard");
  const tBreadcrumbs = useTranslations("StudyBreadcrumbs");
  const locale = useLocale();

  const [currentStatus, setCurrentStatus] = useState<StudyStatus>(study.status);
  const [isRetrying, setIsRetrying] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const intervalRef = useRef<NodeJS.Timeout | null>(null);

  const managePermission =
    typeof canManage === "boolean"
      ? canManage
      : study.createdByUserId === currentUserId;

  const viewPermission = canView ?? true;

  const isPending = currentStatus === StudyStatus.PENDING;
  const isFailed = currentStatus === StudyStatus.FAILED;
  const isCompleted = currentStatus === StudyStatus.COMPLETED;
  const supportsShare =
    isCompleted &&
    study.type !== StudyType.LIVE_SESSION &&
    study.type !== StudyType.INTERVIEW;

  const getLocalizedHref = (href: string) => {
    if (locale === "en") return href;
    return `/${locale}${href === "/" ? "" : href}`;
  };

  const href = getStudyHref(study.type, study.id);
  const localizedHref = href ? getLocalizedHref(href) : null;

  // Determine which user to display - prefer lastModifiedByUser if available, otherwise createdByUser
  const displayUser = study.lastModifiedByUser || study.createdByUser;
  const displayDate = study.updatedAt || study.createdAt;

  const getTranslatedStudyTypeLabel = (type: StudyType): string => {
    switch (type) {
      case StudyType.COGNITIVE_WALKTHROUGH:
        return tBreadcrumbs("walkthrough");
      case StudyType.HEURISTIC_EVALUATION:
        return tBreadcrumbs("evaluation");
      case StudyType.PERSONA:
        return tBreadcrumbs("persona");
      case StudyType.QUAL_ANALYSIS:
        return tBreadcrumbs("analysis");
      case StudyType.CONTEXTUAL_INQUIRY:
        return tBreadcrumbs("inquiry");
      case StudyType.LIVE_SESSION:
        return tBreadcrumbs("live");
      case StudyType.INTERVIEW:
        return tBreadcrumbs("interview");
      default:
        return "Study";
    }
  };

  // Polling effect for pending studies
  useEffect(() => {
    if (isPending && managePermission) {
      const pollStatus = async () => {
        try {
          const { status } = await getStudyStatus(study.id, currentUserId);
          setCurrentStatus(status);

          // When the study completes, stop polling and refresh the current route
          if (
            status === StudyStatus.COMPLETED ||
            status === StudyStatus.FAILED
          ) {
            if (intervalRef.current) {
              clearInterval(intervalRef.current);
              intervalRef.current = null;
            }
            router.refresh();
          }
        } catch (error) {
          console.error("Failed to poll study status:", error);
        }
      };

      // Start polling every 15 seconds
      // Run an immediate poll first to pick up fresh state
      pollStatus();
      intervalRef.current = setInterval(pollStatus, 15000);

      return () => {
        if (intervalRef.current) {
          clearInterval(intervalRef.current);
          intervalRef.current = null;
        }
      };
    }
  }, [managePermission, isPending, study.id, currentUserId, router]);

  async function handleRetry(e: React.MouseEvent) {
    e.stopPropagation();
    if (!managePermission || isRetrying) return;

    setIsRetrying(true);
    try {
      const res = await retryStudy(study.id);
      if (res?.success) {
        setCurrentStatus(StudyStatus.PENDING);
      } else {
        setCurrentStatus(StudyStatus.FAILED);
      }
    } catch (error) {
      console.error("Retry failed", error);
      setCurrentStatus(StudyStatus.FAILED);
    } finally {
      setIsRetrying(false);
    }
  }

  async function handleDelete() {
    if (!managePermission || isDeleting) return;

    setIsDeleting(true);
    try {
      await deleteStudy(study.id, currentUserId);

      // Delete S3 files if any
      const fileKeys =
        study.files
          ?.map((file) => file?.key)
          .filter((key): key is string => !!key) || [];
      if (fileKeys.length > 0) {
        await deleteS3Objects(fileKeys);
      }

      router.refresh();
    } catch (error) {
      console.error("Failed to delete study:", error);
    } finally {
      setIsDeleting(false);
    }
  }

  const isNavigable = isCompleted && viewPermission && !!localizedHref;

  function handleOpen() {
    if (isNavigable) {
      router.push(localizedHref!);
    }
  }

  function handleCardClick() {
    if (isNavigable) {
      router.push(localizedHref!);
    }
  }

  const isClickable = isNavigable;

  return (
    <Card
      className={cn(
        "relative w-full gap-3 overflow-hidden pt-0 pb-4",
        isClickable &&
          "cursor-pointer hover:border-zinc-400 dark:hover:border-zinc-600",
        className,
      )}
      onClick={handleCardClick}
    >
      {/* Star and More Menu - Top Right */}
      <div className="absolute top-2 right-2 z-10 flex items-center gap-1">
        <BookmarkStudyButton
          studyId={study.id}
          userId={currentUserId}
          isBookmarked={isBookmarked}
          className="hover:bg-white/70 dark:hover:bg-zinc-900/70"
        />
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 cursor-pointer hover:bg-white/70 dark:hover:bg-zinc-900/70"
              onClick={(e) => e.stopPropagation()}
            >
              <MoreVertical className="h-4 w-4 text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300" />
              <span className="sr-only">Open menu</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
            <BookmarkStudyButton
              studyId={study.id}
              userId={currentUserId}
              isBookmarked={isBookmarked}
              variant="menuItem"
            />
            {supportsShare && managePermission && (
              <div onClick={(e) => e.stopPropagation()}>
                <ShareStudyButton
                  studyId={study.id}
                  visibility={study.visibility || "TEAM"}
                  shareToken={study.shareToken || null}
                  hasCompany={!!study.team?.company}
                  isPersonalTeam={study.team?.isPersonal}
                  variant="menuItem"
                  onClose={() => setMenuOpen(false)}
                />
              </div>
            )}
            {supportsShare && !managePermission && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="w-full">
                    <DropdownMenuItem disabled={true}>
                      <Share className="mr-2 h-4 w-4 text-zinc-400" />
                      <span className="text-zinc-400">{t("share")}</span>
                    </DropdownMenuItem>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="left">
                  <p>{t("shareOnlyOwner")}</p>
                </TooltipContent>
              </Tooltip>
            )}
            {isCompleted && viewPermission && (
              <DropdownMenuItem onClick={handleOpen}>
                <ExternalLink className="mr-2 h-4 w-4" />
                {t("open")}
              </DropdownMenuItem>
            )}
            {isFailed && managePermission && (
              <DropdownMenuItem onClick={handleRetry} disabled={isRetrying}>
                <RotateCcw className="mr-2 h-4 w-4" />
                {t("retry")}
              </DropdownMenuItem>
            )}
            {managePermission && !hasAssociatedStudies && (
              <DropdownMenuItem
                variant="destructive"
                onClick={handleDelete}
                disabled={isDeleting}
              >
                <Trash2 className="mr-2 h-4 w-4" />
                {t("delete")}
              </DropdownMenuItem>
            )}
            {managePermission && hasAssociatedStudies && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="w-full">
                    <DropdownMenuItem disabled={true}>
                      <Trash2 className="mr-2 h-4 w-4 text-zinc-400" />
                      <span className="text-zinc-400">{t("delete")}</span>
                    </DropdownMenuItem>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="left">
                  <p>{t("cannotDeletePersona")}</p>
                </TooltipContent>
              </Tooltip>
            )}
            {!managePermission && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="w-full">
                    <DropdownMenuItem disabled={true}>
                      <Trash2 className="mr-2 h-4 w-4 text-zinc-400" />
                      <span className="text-zinc-400">{t("delete")}</span>
                    </DropdownMenuItem>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="left">
                  <p>{t("deleteOnlyOwner")}</p>
                </TooltipContent>
              </Tooltip>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <CardHeader className={cn("relative h-56", imageClassName)}>
        {previewUrl &&
        typeof previewUrl === "string" &&
        previewUrl.trim() !== "" ? (
          <Image
            className="object-cover"
            src={previewUrl}
            fill
            sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
            alt={`Preview of ${study.name || "study"}`}
            priority={imagePriority}
          />
        ) : (
          <Skeleton className="absolute inset-0" />
        )}
      </CardHeader>
      <CardContent>
        <div className="mt-4 flex flex-col gap-2">
          <div>
            <div className="flex items-center justify-between gap-2">
              <small className="text-sm leading-none font-bold text-zinc-500 uppercase">
                {getTranslatedStudyTypeLabel(study.type)}
              </small>
              {personaVersion !== undefined && (
                <Badge variant="secondary" className="text-xs">
                  {t("version", { version: personaVersion })}
                </Badge>
              )}
            </div>
            <h3 className="line-clamp-2 scroll-m-20 text-xl font-semibold tracking-tight">
              {study.name || t("untitled")}
            </h3>
          </div>
        </div>
      </CardContent>
      <CardFooter className="h-10 items-end pt-0">
        {isPending ? (
          // Processing indicator
          <div className="flex w-full items-center gap-2 text-zinc-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span className="text-sm">
              {study.type === StudyType.PERSONA ||
              study.type === StudyType.LIVE_SESSION ||
              study.type === StudyType.INTERVIEW
                ? t("creating")
                : t("analyzing")}
            </span>
          </div>
        ) : isFailed ? (
          // Failed state with retry button and error message
          <div className="flex w-full items-center gap-3">
            {managePermission && (
              <Button
                variant="outline"
                size="sm"
                className="cursor-pointer"
                onClick={handleRetry}
                disabled={isRetrying}
              >
                {isRetrying ? (
                  <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                ) : (
                  <RotateCcw className="mr-1 h-3 w-3" />
                )}
                {t("retry")}
              </Button>
            )}
            <span className="text-xs text-red-500">
              {t("failedMessage")}
            </span>
          </div>
        ) : (
          // Completed state - show user and date
          <div className="flex w-full items-center justify-between text-xs text-zinc-500">
            <span className="truncate">
              {displayUser?.name || displayUser?.email || t("unknown")}
            </span>
            <span className="shrink-0">{formatDate(displayDate, locale)}</span>
          </div>
        )}
      </CardFooter>
    </Card>
  );
});
