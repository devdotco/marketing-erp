import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import OnboardingForm from "./OnboardingForm";
import { headers } from "next/headers";
import { customOrigin, pageTitle } from "@/lib/custom-domain";
import { CustomOriginProvider } from "@/components/custom-domain/CustomOrigin";

// The tab title names no erp.io on an agency custom domain (lib/custom-domain.ts).
export async function generateMetadata(): Promise<Metadata> {
  return {
    title: pageTitle(customOrigin(await headers()), "Get started"),
    description: "Tell the agents about your business so they can match your voice.",
  };
}

export default async function OnboardingPage() {
  const session = await getServerSession();
  if (!session?.user) redirect("/login");

  // If the user already has a completed workspace, skip onboarding
  const completedProfile = await prisma.businessProfile.findFirst({
    where: {
      workspace: { members: { some: { userId: session.user.id } } },
      onboardingCompletedAt: { not: null },
    },
  });

  if (completedProfile) redirect("/agents");

  // Neutral product name on an agency custom domain (lib/custom-domain.ts).
  return (
    <CustomOriginProvider origin={customOrigin(await headers())}>
      <OnboardingForm />
    </CustomOriginProvider>
  );
}
