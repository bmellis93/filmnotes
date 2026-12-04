import "server-only";
import crypto from "crypto";
import type { LogoVariant } from "@/lib/brandingShared";

export function parseLogoVariant(raw: unknown): LogoVariant | null {
  return raw === "light" || raw === "dark" ? raw : null;
}

export function logoKeyPrefix(orgId: string, variant: LogoVariant) {
  return `branding/${orgId}/${variant}/`;
}

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/svg+xml": "svg",
};

/** branding/<orgId>/<variant>/<rand>.<ext> -- random so a replaced logo is never served stale from cache. */
export function makeLogoKey(orgId: string, variant: LogoVariant, contentType: string) {
  return `${logoKeyPrefix(orgId, variant)}${crypto.randomBytes(8).toString("hex")}.${EXT_BY_MIME[contentType] ?? "img"}`;
}

export function logoColumns(variant: LogoVariant) {
  return variant === "light"
    ? ({ key: "brandLogoLightKey", url: "brandLogoLightUrl" } as const)
    : ({ key: "brandLogoDarkKey", url: "brandLogoDarkUrl" } as const);
}
