"use client";

import type { AffinityDiagram } from "@/apps/shared/contextualInquirySchema";
import { TranslationWrapper } from "@/apps/nextjs-app/components/i18n/translation-wrapper";
import {
  cleanDisplayString,
  EvidenceChipList,
  type EvidenceSeekPayload,
} from "../evidence-chip";

const THEME_ACCENTS = [
  "border-t-indigo-500 bg-indigo-50/40 dark:bg-indigo-950/20",
  "border-t-emerald-500 bg-emerald-50/40 dark:bg-emerald-950/20",
  "border-t-amber-500 bg-amber-50/40 dark:bg-amber-950/20",
  "border-t-sky-500 bg-sky-50/40 dark:bg-sky-950/20",
  "border-t-rose-500 bg-rose-50/40 dark:bg-rose-950/20",
  "border-t-violet-500 bg-violet-50/40 dark:bg-violet-950/20",
];

const CATEGORY_STYLES: Record<string, string> = {
  breakdown:
    "bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300",
  workaround:
    "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
  need: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
  behavior: "bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300",
};

interface AffinityDiagramBoardProps {
  data: AffinityDiagram;
  studyLocale?: string;
  onSeek?: (payload: EvidenceSeekPayload) => void;
  emptyLabel?: string;
}

export function AffinityDiagramBoard({
  data,
  studyLocale = "en",
  onSeek,
  emptyLabel = "No affinity themes were identified for this study.",
}: AffinityDiagramBoardProps) {
  const themes = data?.themes || [];

  if (themes.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-zinc-300 p-8 text-center text-sm text-zinc-500 dark:border-zinc-700">
        {emptyLabel}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
      {themes.map((theme, tIdx) => {
        const accent = THEME_ACCENTS[tIdx % THEME_ACCENTS.length];
        const cleanThemeDesc = cleanDisplayString(theme.description);
        return (
          <div
            key={theme.id || `theme-${tIdx}`}
            className={`flex break-inside-avoid flex-col rounded-lg border border-t-4 border-zinc-200 p-4 dark:border-zinc-800 ${accent}`}
          >
            <div className="mb-3">
              <h3 className="text-base font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                <TranslationWrapper
                  text={theme.title}
                  sourceLocale={studyLocale}
                  inline
                />
              </h3>
              {cleanThemeDesc && (
                <p className="mt-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                  <TranslationWrapper
                    text={cleanThemeDesc}
                    sourceLocale={studyLocale}
                    inline
                  />
                </p>
              )}
            </div>

            <div className="flex flex-1 flex-col gap-3">
              {(theme.groups || []).map((group, gIdx) => (
                <div
                  key={group.id || `group-${tIdx}-${gIdx}`}
                  className="rounded-md border border-zinc-200/80 bg-white/90 p-3 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/90"
                >
                  <h4 className="mb-2 text-xs font-semibold tracking-wide text-zinc-600 uppercase dark:text-zinc-400">
                    <TranslationWrapper
                      text={group.title}
                      sourceLocale={studyLocale}
                      inline
                    />
                  </h4>
                  <ul className="flex flex-col gap-2.5">
                    {(group.notes || []).map((note, nIdx) => {
                      const catKey = (note.category || "").toLowerCase();
                      const catClass =
                        CATEGORY_STYLES[catKey] ||
                        "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300";
                      const firstQuote = (note.evidence || [])
                        .map((ev) => cleanDisplayString(ev.quote))
                        .find((q): q is string => q !== null);
                      return (
                        <li
                          key={note.id || `note-${tIdx}-${gIdx}-${nIdx}`}
                          className="rounded border border-zinc-100 bg-zinc-50/70 p-2.5 text-sm dark:border-zinc-800 dark:bg-zinc-950/60"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <p className="leading-snug text-zinc-800 dark:text-zinc-200">
                              <TranslationWrapper
                                text={note.observation}
                                sourceLocale={studyLocale}
                                inline
                              />
                            </p>
                            {note.category && (
                              <span
                                className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${catClass}`}
                              >
                                {note.category}
                              </span>
                            )}
                          </div>
                          {firstQuote && (
                            <p className="mt-1.5 border-l-2 border-zinc-300 pl-2 text-xs italic text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
                              &ldquo;{firstQuote}&rdquo;
                            </p>
                          )}
                          <EvidenceChipList
                            evidence={note.evidence}
                            onSeek={onSeek}
                            className="mt-2"
                          />
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
