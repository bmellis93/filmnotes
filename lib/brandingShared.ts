// Client-safe branding types and helpers -- shared by the Settings UI, the
// branding API routes, and the share pages (see lib/branding.ts for the
// server-side lookup).

export type OrgBranding = {
  studioName: string | null;
  logoLightUrl: string | null;
  logoDarkUrl: string | null;
  accentColor: string | null; // "#rrggbb"
  welcomeMessage: string | null;
  hideFilmNotes: boolean;
};

export const EMPTY_BRANDING: OrgBranding = {
  studioName: null,
  logoLightUrl: null,
  logoDarkUrl: null,
  accentColor: null,
  welcomeMessage: null,
  hideFilmNotes: false,
};

export const BRANDING_LIMITS = {
  studioName: 60,
  welcomeMessage: 500,
  logoBytes: 2 * 1024 * 1024,
} as const;

export const LOGO_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"] as const;

export type LogoVariant = "light" | "dark";

/** "#abc" / "#AABBCC" / "aabbcc" -> "#aabbcc"; anything else -> null. */
export function normalizeHexColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{3}$/.test(v)) return `#${v[0]}${v[0]}${v[1]}${v[1]}${v[2]}${v[2]}`;
  if (/^[0-9a-f]{6}$/.test(v)) return `#${v}`;
  return null;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/**
 * The three accent variables the app's buttons/highlights read, derived
 * from one brand color: readable text on top of it (dark on light colors,
 * white on dark ones) and a hover shade nudged away from the background.
 */
export function accentCssVars(hex: string): { solid: string; fg: string; hover: string } {
  const rgb = hexToRgb(hex);
  const isLight = relativeLuminance(rgb) > 0.4;
  const target = isLight ? 0 : 255;
  const hover = rgbToHex(rgb.map((c) => c + (target - c) * 0.14) as [number, number, number]);
  return { solid: hex, fg: isLight ? "#111111" : "#ffffff", hover };
}
