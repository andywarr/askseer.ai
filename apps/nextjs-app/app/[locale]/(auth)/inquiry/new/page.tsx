// Next imports
import Link from "next/link";

// Lib functions imports
import {
  getCurrentUser,
  canManageTeamFunds,
} from "@/apps/nextjs-app/lib/db/user";
import { logger } from "@/apps/shared/logger";
import { getTeam } from "@/apps/nextjs-app/lib/db/data";
import { getContextualInquiryUploadPolicyForTeam } from "@/apps/nextjs-app/lib/db/study";
import {
  PERSONAL_CONTEXTUAL_INQUIRY_COST_CENTS,
  COMPANY_CONTEXTUAL_INQUIRY_COST_CENTS,
  getEffectiveCostCents,
} from "@/apps/shared/pricing";

// Component imports
import { ContextualInquiryForm } from "@/apps/nextjs-app/app/[locale]/(auth)/inquiry/new/contextual-inquiry-form";
import { StudyFormErrorBoundary } from "@/apps/nextjs-app/components/study/study-form-error-boundary";

// UI component imports
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/apps/nextjs-app/components/ui/breadcrumb";

import { getTranslations } from "next-intl/server";

interface PageProps {
  params: Promise<{
    locale: string;
  }>;
}

export default async function Page({ params }: PageProps) {
  const { locale } = await params;
  const tb = await getTranslations("StudyBreadcrumbs");
  const getLocalizedHref = (href: string) =>
    locale === "en" ? href : `/${locale}${href === "/" ? "" : href}`;

  // Get user data (authentication and user existence already verified)
  const { user } = await getCurrentUser();

  const [team, canPurchaseCredits] = await Promise.all([
    user.selectedTeamId ? getTeam(user.selectedTeamId) : Promise.resolve(null),
    user.selectedTeamId
      ? canManageTeamFunds(user.id, user.selectedTeamId)
      : Promise.resolve(false),
  ]);

  const uploadPolicy = getContextualInquiryUploadPolicyForTeam(team);
  const studyCostCents = getEffectiveCostCents(
    team?.companyId
      ? COMPANY_CONTEXTUAL_INQUIRY_COST_CENTS
      : PERSONAL_CONTEXTUAL_INQUIRY_COST_CENTS,
  );

  logger.info("New contextual inquiry page rendered successfully", {
    userId: user.id,
  });

  return (
    <div>
      <Breadcrumb className="mb-6">
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink asChild>
              <Link href={getLocalizedHref("/new")}>{tb("new")}</Link>
            </BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{tb("inquiry")}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <StudyFormErrorBoundary>
        <ContextualInquiryForm
          balanceCents={team?.balanceCents ?? 0}
          studyCostCents={studyCostCents}
          uploadPolicy={uploadPolicy}
          canPurchaseCredits={canPurchaseCredits}
          teamName={team?.name}
        />
      </StudyFormErrorBoundary>
    </div>
  );
}
