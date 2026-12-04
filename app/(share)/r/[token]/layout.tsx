import type { Metadata } from "next";
import { getShareBranding } from "@/lib/branding";
import { brandingMetadata } from "@/lib/brandingMetadata";
import { BrandAccentStyle, BrandingProvider } from "@/components/share/Branding";

export const runtime = "nodejs";

type Props = {
  children: React.ReactNode;
  params: Promise<{ token: string }>;
};

// Applies the owning agency's branding (Settings > Branding) to every page
// under this share link, the password gate included.
export async function generateMetadata({ params }: Omit<Props, "children">): Promise<Metadata> {
  const { token } = await params;
  return brandingMetadata(await getShareBranding(token));
}

export default async function ShareBrandingLayout({ children, params }: Props) {
  const { token } = await params;
  const branding = await getShareBranding(token);
  return (
    <BrandingProvider branding={branding}>
      <BrandAccentStyle color={branding.accentColor} />
      {children}
    </BrandingProvider>
  );
}
