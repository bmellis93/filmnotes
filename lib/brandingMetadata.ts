import "server-only";
import type { Metadata } from "next";
import type { OrgBranding } from "@/lib/brandingShared";

// A blank tab icon, so a white-labeled page doesn't fall back to the
// FilmNotes favicon from the root layout.
const BLANK_ICON = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'/%3E";

/** Tab title + icon for a client-facing share page. */
export function brandingMetadata(branding: OrgBranding): Metadata {
  const metadata: Metadata = {};
  if (branding.studioName) metadata.title = branding.studioName;
  if (branding.hideFilmNotes) {
    if (!branding.studioName) metadata.title = "Video review";
    metadata.icons = { icon: BLANK_ICON };
    metadata.manifest = null;
    metadata.description = null;
  }
  return metadata;
}
