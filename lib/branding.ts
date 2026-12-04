import "server-only";
import { cache } from "react";
import { prisma } from "@/lib/prisma";
import { EMPTY_BRANDING, type OrgBranding } from "@/lib/brandingShared";

const brandingSelect = {
  brandStudioName: true,
  brandLogoLightUrl: true,
  brandLogoDarkUrl: true,
  brandAccentColor: true,
  brandWelcomeMessage: true,
  brandHideFilmNotes: true,
} as const;

function toBranding(org: {
  brandStudioName: string | null;
  brandLogoLightUrl: string | null;
  brandLogoDarkUrl: string | null;
  brandAccentColor: string | null;
  brandWelcomeMessage: string | null;
  brandHideFilmNotes: boolean;
} | null): OrgBranding {
  if (!org) return EMPTY_BRANDING;
  return {
    studioName: org.brandStudioName,
    logoLightUrl: org.brandLogoLightUrl,
    logoDarkUrl: org.brandLogoDarkUrl,
    accentColor: org.brandAccentColor,
    welcomeMessage: org.brandWelcomeMessage,
    hideFilmNotes: org.brandHideFilmNotes,
  };
}

export async function getOrgBranding(orgId: string): Promise<OrgBranding> {
  const org = await prisma.org.findUnique({ where: { id: orgId }, select: brandingSelect });
  return toBranding(org);
}

/**
 * Branding for whichever agency owns a share link. Looked up by token alone
 * (no password/expiry check) on purpose: the password gate itself should
 * carry the agency's branding, and branding isn't sensitive. Cached per
 * request since both a share layout's metadata and its body need it.
 */
export const getShareBranding = cache(async (token: string): Promise<OrgBranding> => {
  const t = String(token || "").trim();
  if (!t) return EMPTY_BRANDING;
  const share = await prisma.shareLink.findUnique({ where: { token: t }, select: { orgId: true } });
  return share ? getOrgBranding(share.orgId) : EMPTY_BRANDING;
});
