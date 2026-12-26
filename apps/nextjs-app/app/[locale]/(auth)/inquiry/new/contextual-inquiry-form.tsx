"use client";

import { useState, useCallback, useMemo } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useTranslations, useLocale } from "next-intl";
import { toast } from "sonner";
import { Loader2, ChevronDown, ChevronUp, X, Upload, Video } from "lucide-react";

import {
  initStudy,
  getStudyUploadUrls,
  finalizeAndQueueStudy,
  cleanupOrphanedStudy,
} from "@/apps/nextjs-app/lib/actions/study-lifecycle-actions";
import {
  isOffline,
  uploadFileWithRetry,
  uploadFilesWithConcurrencyLimit,
  getUploadErrorMessage,
} from "@/apps/nextjs-app/utils/upload";
import {
  createContextualInquirySchema,
  type ContextualInquiryFormValues,
} from "@/apps/nextjs-app/lib/db/schema";
import type { UploadPolicy } from "@/apps/nextjs-app/lib/db/study";
import { useSessionCheck } from "@/apps/nextjs-app/hooks/use-session-check";
import { clientLogger } from "@/apps/nextjs-app/lib/utils/client-logger";

import { StickyFormFooter } from "@/apps/nextjs-app/components/study/sticky-form-footer";
import { InsufficientFundsMessage } from "@/apps/nextjs-app/components/funds/insufficient-funds-message";
import { Button } from "@/apps/nextjs-app/components/ui/button";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/apps/nextjs-app/components/ui/form";
import { Input } from "@/apps/nextjs-app/components/ui/input";
import { Textarea } from "@/apps/nextjs-app/components/ui/textarea";
import { PersonaSelectionSection } from "@/apps/nextjs-app/app/[locale]/(auth)/analysis/new/form-sections/persona-selection-section";
import type { PersonaStudy } from "@/apps/nextjs-app/components/persona/persona-select";

type PresignedUploadUrl = {
  key: string;
  uploadURL: string;
};

const CONTEXT_FILE_ACCEPT =
  "text/plain,application/pdf,image/*,.txt,.md,.doc,.docx,.csv,.png,.jpg,.jpeg,.webp";

interface VideoEntry {
  id: string;
  file: File;
  participantLabel: string;
}

interface ContextualInquiryFormProps {
  balanceCents: number;
  studyCostCents: number;
  uploadPolicy: UploadPolicy;
  canPurchaseCredits?: boolean;
  teamName?: string | null;
}

export function ContextualInquiryForm(props: ContextualInquiryFormProps) {
  const { checkSession } = useSessionCheck();
  const tc = useTranslations("StudyWizardForms.common");
  const ti = useTranslations("StudyWizardForms.inquiry");
  const tv = useTranslations("StudyWizardForms.validation");
  const locale = useLocale();

  const [loading, setLoading] = useState(false);
  const [connectivityError, setConnectivityError] = useState<string | null>(
    null,
  );
  const [showOptionalFields, setShowOptionalFields] = useState(false);
  const [selectedPersonas, setSelectedPersonas] = useState<PersonaStudy[]>([]);

  const [videoEntries, setVideoEntries] = useState<VideoEntry[]>([]);
  const [contextFiles, setContextFiles] = useState<File[]>([]);

  const schema = useMemo(
    () => createContextualInquirySchema(props.uploadPolicy, tv),
    [props.uploadPolicy, tv],
  );

  const form = useForm<ContextualInquiryFormValues>({
    resolver: zodResolver(schema),
    mode: "onChange",
    reValidateMode: "onChange",
    defaultValues: {
      name: "",
      goal: "",
      user: "",
      focusGuide: "",
      context: "",
      files: [],
      contextFiles: [],
    },
  });

  const hasInsufficientFunds = props.balanceCents < props.studyCostCents;
  const isSubmitDisabled =
    loading || hasInsufficientFunds || videoEntries.length === 0;

  const syncVideos = useCallback(
    (entries: VideoEntry[]) => {
      setVideoEntries(entries);
      form.setValue(
        "files",
        entries.map((e) => e.file),
        { shouldValidate: true, shouldDirty: true },
      );
    },
    [form],
  );

  const appendVideoFiles = useCallback(
    (incoming: File[]) => {
      if (incoming.length === 0) return;
      const newEntries: VideoEntry[] = incoming.map((file, idx) => ({
        id: `${file.name}-${file.size}-${Date.now()}-${idx}`,
        file,
        participantLabel: "",
      }));
      const combined = [...videoEntries, ...newEntries].slice(
        0,
        props.uploadPolicy.maxFiles,
      );
      syncVideos(combined);
    },
    [videoEntries, props.uploadPolicy.maxFiles, syncVideos],
  );

  const handleVideoFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files ? Array.from(e.target.files) : [];
      appendVideoFiles(files);
      e.target.value = "";
    },
    [appendVideoFiles],
  );

  const handleRemoveVideo = useCallback(
    (id: string) => {
      syncVideos(videoEntries.filter((entry) => entry.id !== id));
    },
    [videoEntries, syncVideos],
  );

  const handleParticipantLabelChange = useCallback(
    (id: string, label: string) => {
      setVideoEntries((prev) =>
        prev.map((entry) =>
          entry.id === id ? { ...entry, participantLabel: label } : entry,
        ),
      );
    },
    [],
  );

  const handleContextFileChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const newFiles = e.target.files ? Array.from(e.target.files) : [];
      if (newFiles.length === 0) return;
      const combined = [...contextFiles, ...newFiles].slice(0, 10);
      setContextFiles(combined);
      form.setValue("contextFiles", combined, {
        shouldValidate: true,
        shouldDirty: true,
      });
      e.target.value = "";
    },
    [contextFiles, form],
  );

  const handleRemoveContextFile = useCallback(
    (index: number) => {
      const updated = contextFiles.filter((_, i) => i !== index);
      setContextFiles(updated);
      form.setValue("contextFiles", updated, {
        shouldValidate: true,
        shouldDirty: true,
      });
    },
    [contextFiles, form],
  );

  const handleDrag = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleVideoDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      if (loading) return;
      const dropped = Array.from(e.dataTransfer.files);
      appendVideoFiles(dropped);
    },
    [loading, appendVideoFiles],
  );

  const handleContextDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      if (loading) return;
      const dropped = Array.from(e.dataTransfer.files);
      if (dropped.length === 0) return;
      const combined = [...contextFiles, ...dropped].slice(0, 10);
      setContextFiles(combined);
      form.setValue("contextFiles", combined, {
        shouldValidate: true,
        shouldDirty: true,
      });
    },
    [loading, contextFiles, form],
  );

  const uploadFiles = async (filesToUpload: File[], studyId: string) => {
    const fileMetadata = filesToUpload.map((file: File) => ({
      name: file.name,
      size: file.size,
      type: file.type || "video/mp4",
    }));
    const presigned = await getStudyUploadUrls(studyId, fileMetadata);

    await uploadFilesWithConcurrencyLimit(
      presigned,
      async (urlData: PresignedUploadUrl, index: number) => {
        const file: File = filesToUpload[index];
        await uploadFileWithRetry(file, urlData.uploadURL, {
          maxRetries: 3,
          contentType: fileMetadata[index].type,
          onRetry: (attempt, error) => {
            clientLogger.warn(`Retrying upload for ${file.name}`, {
              attempt,
              error: error.message,
            });
          },
        });
      },
    );

    return presigned.map((p: PresignedUploadUrl, i: number) => ({
      name: filesToUpload[i].name,
      key: p.key,
      size: filesToUpload[i].size,
      type: fileMetadata[i].type,
    }));
  };

  const handleSubmit = async (data: ContextualInquiryFormValues) => {
    let studyId: string | undefined;
    try {
      form.clearErrors("files");
      setConnectivityError(null);
      setLoading(true);

      if (isOffline()) {
        setConnectivityError(tc("offlineError"));
        toast.error(tc("offlineTitle"), {
          description: tc("offlineDesc"),
        });
        setLoading(false);
        return;
      }

      const isSessionValid = await checkSession();
      if (!isSessionValid) {
        setLoading(false);
        return;
      }

      if (videoEntries.length === 0) {
        form.setError("files", {
          type: "manual",
          message: tv("filesMinVideos"),
        });
        setLoading(false);
        return;
      }

      const study = await initStudy(
        data.name || null,
        "contextual_inquiry",
        null,
        locale,
      );
      studyId = study.id;

      // Upload video recordings
      const uploadedVideosRaw = await uploadFiles(
        videoEntries.map((e) => e.file),
        study.id,
      );
      const uploadedVideos = uploadedVideosRaw.map((fileMeta, idx) => ({
        ...fileMeta,
        participantLabel:
          videoEntries[idx]?.participantLabel.trim() || undefined,
      }));

      // Upload optional context/artifact files
      let uploadedContextFiles: Array<{
        name: string;
        key: string;
        size: number;
        type: string;
      }> = [];
      if (contextFiles.length > 0) {
        uploadedContextFiles = await uploadFiles(contextFiles, study.id);
      }

      await finalizeAndQueueStudy("contextual_inquiry", study.id, {
        name: data.name || undefined,
        goal: data.goal || undefined,
        user: data.user || undefined,
        focusGuide: data.focusGuide || undefined,
        context: data.context || undefined,
        files: uploadedVideos,
        contextFiles:
          uploadedContextFiles.length > 0 ? uploadedContextFiles : undefined,
        personas:
          selectedPersonas.length > 0
            ? selectedPersonas.map((p) => ({
                studyId: p.id,
                name: p.persona?.name || p.name || undefined,
                description: p.persona?.description || undefined,
                data: p.persona?.data || undefined,
              }))
            : undefined,
      });
    } catch (error) {
      const isNextRedirect =
        (error as any)?.digest?.toString?.().startsWith?.("NEXT_REDIRECT") ||
        (error as any)?.message?.includes?.("NEXT_REDIRECT");
      if (isNextRedirect) {
        throw error;
      }

      if (studyId) {
        await cleanupOrphanedStudy(studyId);
      }

      clientLogger.error("Error submitting contextual inquiry", {
        error:
          error instanceof Error
            ? { message: error.message }
            : (error ?? "unknown"),
        isOffline: isOffline(),
      });

      const message = getUploadErrorMessage(error);
      const isConnectivityIssue =
        isOffline() ||
        message.toLowerCase().includes("offline") ||
        message.toLowerCase().includes("network") ||
        message.toLowerCase().includes("connection");

      if (isConnectivityIssue) {
        setConnectivityError(message);
      } else {
        form.setError("files", {
          type: "manual",
          message,
        });
      }

      const toastTitle = isOffline()
        ? tc("offlineTitle")
        : tc("failedSubmitTitle");
      toast.error(toastTitle, {
        description: message,
      });

      setLoading(false);
    }
  };

  const formatFileSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) {
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  };

  return (
    <div>
      <Form {...form}>
        <form
          onSubmit={form.handleSubmit(handleSubmit)}
          autoComplete="off"
          className="flex flex-col gap-6 pb-20"
        >
          {/* Video Recordings Upload (Required) */}
          <FormField
            control={form.control}
            name="files"
            render={() => (
              <FormItem className="flex flex-1 flex-col">
                <FormLabel>{ti("videosLabel")}</FormLabel>
                <FormDescription>{ti("videosDesc")}</FormDescription>
                <FormControl className="flex flex-1 flex-col">
                  <div className="flex min-h-[calc(100dvh-21rem)] min-h-[300px] flex-col">
                    <Input
                      accept={props.uploadPolicy.allowedTypes}
                      className="hidden"
                      id="ci-video-file-input"
                      multiple={true}
                      onChange={handleVideoFileChange}
                      type="file"
                      disabled={loading}
                    />
                    <div
                      role="button"
                      tabIndex={loading ? -1 : 0}
                      onDragOver={handleDrag}
                      onDragEnter={handleDrag}
                      onDragLeave={handleDrag}
                      onDrop={handleVideoDrop}
                      onClick={() => {
                        if (!loading) {
                          document
                            .getElementById("ci-video-file-input")
                            ?.click();
                        }
                      }}
                      onKeyDown={(e) => {
                        if (
                          !loading &&
                          (e.key === "Enter" || e.key === " ")
                        ) {
                          e.preventDefault();
                          document
                            .getElementById("ci-video-file-input")
                            ?.click();
                        }
                      }}
                      className={`border-blue-gray-300 flex min-h-[160px] w-full max-w-full flex-1 flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed p-6 transition-colors hover:border-zinc-400 ${loading ? "pointer-events-none opacity-50" : "cursor-pointer"}`}
                    >
                      <Upload className="text-muted-foreground h-6 w-6" />
                      <div className="flex flex-col items-center gap-1 text-center">
                        <span className="text-sm font-medium">
                          {ti("videosDropText")}
                        </span>
                        <span className="text-muted-foreground text-xs">
                          {ti("videosFormats", {
                            max:
                              props.uploadPolicy.maxSizeMb >= 1024
                                ? `${Number((props.uploadPolicy.maxSizeMb / 1024).toFixed(1))}GB`
                                : `${props.uploadPolicy.maxSizeMb}MB`,
                          })}
                        </span>
                      </div>
                    </div>

                    {/* Video file cards with optional participant label */}
                    {videoEntries.length > 0 && (
                      <div className="mt-3 flex flex-col gap-2">
                        {videoEntries.map((entry, idx) => (
                          <div
                            key={entry.id}
                            className="flex flex-col gap-2 rounded-md border px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <Video className="text-muted-foreground h-4 w-4 shrink-0" />
                              <div className="flex min-w-0 flex-col">
                                <span className="max-w-xs truncate text-sm font-medium">
                                  {entry.file.name}
                                </span>
                                <span className="text-muted-foreground text-xs">
                                  {formatFileSize(entry.file.size)}
                                </span>
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <Input
                                value={entry.participantLabel}
                                onChange={(e) =>
                                  handleParticipantLabelChange(
                                    entry.id,
                                    e.target.value,
                                  )
                                }
                                placeholder={ti("participantLabelPlaceholder", {
                                  num: idx + 1,
                                })}
                                aria-label={ti("participantLabelAria", {
                                  name: entry.file.name,
                                })}
                                className="h-8 w-44 text-xs"
                                disabled={loading}
                              />
                              <Button
                                variant="ghost"
                                size="sm"
                                type="button"
                                onClick={() => handleRemoveVideo(entry.id)}
                                disabled={loading}
                                aria-label={`Remove ${entry.file.name}`}
                              >
                                <X className="h-4 w-4" />
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                    <FormMessage className="mt-2" />
                  </div>
                </FormControl>
              </FormItem>
            )}
          />

          {/* Collapsible Optional Details */}
          <Button
            type="button"
            variant="ghost"
            className="flex w-fit items-center gap-2 text-sm"
            onClick={() => setShowOptionalFields(!showOptionalFields)}
          >
            {showOptionalFields ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
            {showOptionalFields ? tc("lessIsMore") : tc("knowSomething")}
          </Button>

          {showOptionalFields && (
            <div className="flex flex-col gap-6 rounded-lg border p-4">
              {/* Study Name */}
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{tc("nameLabel")}</FormLabel>
                    <FormControl>
                      <Input
                        placeholder={ti("namePlaceholder")}
                        disabled={loading}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Research Focus / Goal (optional; AI infers if blank) */}
              <FormField
                control={form.control}
                name="goal"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{ti("focusGoalLabel")}</FormLabel>
                    <FormDescription>{ti("focusGoalDesc")}</FormDescription>
                    <FormControl>
                      <Input
                        placeholder={ti("focusGoalPlaceholder")}
                        disabled={loading}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Target User: Persona Selection + Optional Free-Text Description */}
              <PersonaSelectionSection
                loading={loading}
                selectedPersonas={selectedPersonas}
                onChange={setSelectedPersonas}
              />

              <FormField
                control={form.control}
                name="user"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{ti("targetUserFreeTextLabel")}</FormLabel>
                    <FormControl>
                      <Input
                        placeholder={ti("targetUserFreeTextPlaceholder")}
                        disabled={loading}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Focus / Discussion Guide */}
              <FormField
                control={form.control}
                name="focusGuide"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{ti("focusGuideLabel")}</FormLabel>
                    <FormControl>
                      <Textarea
                        placeholder={ti("focusGuidePlaceholder")}
                        className="min-h-[110px]"
                        disabled={loading}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Additional Context */}
              <FormField
                control={form.control}
                name="context"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{tc("contextLabel")}</FormLabel>
                    <FormControl>
                      <Textarea
                        placeholder={ti("contextPlaceholder")}
                        className="min-h-20"
                        disabled={loading}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Optional Context & Artifact Files */}
              <div className="flex flex-col gap-2">
                <FormLabel className="mb-1 block">
                  {ti("supportingDocsLabel")}
                </FormLabel>
                <Input
                  accept={CONTEXT_FILE_ACCEPT}
                  className="hidden"
                  id="ci-context-file-input"
                  multiple={true}
                  onChange={handleContextFileChange}
                  type="file"
                  disabled={loading}
                />
                <div
                  role="button"
                  tabIndex={loading ? -1 : 0}
                  onDragOver={handleDrag}
                  onDragEnter={handleDrag}
                  onDragLeave={handleDrag}
                  onDrop={handleContextDrop}
                  onClick={() => {
                    if (!loading) {
                      document.getElementById("ci-context-file-input")?.click();
                    }
                  }}
                  onKeyDown={(e) => {
                    if (!loading && (e.key === "Enter" || e.key === " ")) {
                      e.preventDefault();
                      document.getElementById("ci-context-file-input")?.click();
                    }
                  }}
                  className={`border-blue-gray-300 flex w-full max-w-full flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed p-6 transition-colors hover:border-zinc-400 ${loading ? "pointer-events-none opacity-50" : "cursor-pointer"}`}
                >
                  <Upload className="text-muted-foreground h-5 w-5" />
                  <div className="flex flex-col items-center gap-1 text-center">
                    <span className="text-sm font-medium">
                      {tc("supportingDocsDropText")}
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {ti("supportingDocsFormats")}
                    </span>
                  </div>
                </div>

                {contextFiles.length > 0 && (
                  <div className="mt-2 flex flex-col gap-2">
                    {contextFiles.map((file, index) => (
                      <div
                        key={`ctx-${file.name}-${index}`}
                        className="flex items-center justify-between rounded-md border px-3 py-2"
                      >
                        <div className="flex flex-col">
                          <span className="max-w-xs truncate text-sm font-medium">
                            {file.name}
                          </span>
                          <span className="text-muted-foreground text-xs">
                            {formatFileSize(file.size)}
                          </span>
                        </div>
                        <Button
                          variant="ghost"
                          size="sm"
                          type="button"
                          onClick={() => handleRemoveContextFile(index)}
                          disabled={loading}
                        >
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          <StickyFormFooter>
            <div className="flex items-center gap-4">
              <Button
                type="submit"
                className="w-40 shrink-0"
                disabled={isSubmitDisabled}
              >
                {loading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {ti("submit")}
              </Button>
              {hasInsufficientFunds && (
                <InsufficientFundsMessage
                  balanceCents={props.balanceCents}
                  costCents={props.studyCostCents}
                  canPurchaseCredits={props.canPurchaseCredits}
                  teamName={props.teamName}
                />
              )}
            </div>
            {connectivityError && (
              <p className="mt-2 text-sm text-red-500 dark:text-red-900">
                {connectivityError}
              </p>
            )}
          </StickyFormFooter>
        </form>
      </Form>
    </div>
  );
}
