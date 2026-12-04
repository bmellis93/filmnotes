"use client";

import { createContext, useContext } from "react";
import { accentCssVars, normalizeHexColor, type OrgBranding } from "@/lib/brandingShared";

// Set only on client-facing share pages (app/(share)/r/[token]/layout.tsx and
// app/(share)/share/[shareId]/layout.tsx), so shared components like TopBar
// can tell they're being shown to a client -- null everywhere else.
const BrandingContext = createContext<OrgBranding | null>(null);

export function BrandingProvider({ branding, children }: { branding: OrgBranding; children: React.ReactNode }) {
  return <BrandingContext.Provider value={branding}>{children}</BrandingContext.Provider>;
}

export function useBranding(): OrgBranding | null {
  return useContext(BrandingContext);
}

/**
 * Re-points the app's accent variables at the agency's brand color for the
 * whole page. A <style> rather than inline vars on a wrapper so portaled
 * UI (modals, menus) picks it up too; the doubled selectors outrank both
 * globals.css's :root and html.dark rules.
 */
export function BrandAccentStyle({ color }: { color: string | null }) {
  const hex = normalizeHexColor(color);
  if (!hex) return null;
  const { solid, fg, hover } = accentCssVars(hex);
  const css = `html:root:root, html.dark:root { --accent-solid: ${solid}; --accent-solid-fg: ${fg}; --accent-solid-hover: ${hover}; }`;
  return <style dangerouslySetInnerHTML={{ __html: css }} />;
}

/**
 * The agency's logo, picking the right variant for the current theme. With
 * only one variant uploaded, the other theme shows it on a contrasting
 * badge so it stays legible. Renders nothing if no logo is set.
 */
export function BrandLogo({ className = "h-8 max-w-[160px]" }: { className?: string }) {
  const branding = useBranding();
  if (!branding) return null;

  const { logoLightUrl, logoDarkUrl, studioName } = branding;
  if (!logoLightUrl && !logoDarkUrl) return null;

  const alt = studioName ?? "Logo";
  const img = (src: string) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt={alt} className={`${className} w-auto object-contain`} />
  );

  return (
    <>
      <span className="inline-flex shrink-0 dark:hidden">
        {logoLightUrl ? img(logoLightUrl) : <span className="rounded-md bg-[#111111] px-2 py-1">{img(logoDarkUrl!)}</span>}
      </span>
      <span className="hidden shrink-0 dark:inline-flex">
        {logoDarkUrl ? img(logoDarkUrl) : <span className="rounded-md bg-white px-2 py-1">{img(logoLightUrl!)}</span>}
      </span>
    </>
  );
}
