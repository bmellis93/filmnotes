import { NextRequest, NextResponse } from "next/server";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { r2, getR2PublicBucket } from "@/lib/r2";
import { requireOwnerContext, requireRole } from "@/lib/auth/ownerSession";
import { BRANDING_LIMITS, LOGO_MIME_TYPES } from "@/lib/brandingShared";
import { makeLogoKey, parseLogoVariant } from "@/lib/brandingLogo";

export const runtime = "nodejs";

/**
 * Presigns a direct browser upload of a logo to the public R2 bucket. The
 * signature covers the exact content type and length, so the 2 MB limit and
 * allowed formats are enforced by R2 itself, not just checked here.
 * Confirmed afterwards by POST ../ (see ../route.ts).
 */
export async function POST(req: NextRequest) {
  try {
    const ctx = await requireOwnerContext();
    requireRole(ctx, "ADMIN");
    const body = await req.json().catch(() => ({}));

    const variant = parseLogoVariant(body.variant);
    if (!variant) return NextResponse.json({ error: "Invalid logo variant" }, { status: 400 });

    const contentType = String(body.contentType ?? "");
    if (!(LOGO_MIME_TYPES as readonly string[]).includes(contentType)) {
      return NextResponse.json({ error: "Use a PNG, JPG, WebP or SVG image" }, { status: 400 });
    }

    const size = Number(body.size);
    if (!Number.isInteger(size) || size <= 0) {
      return NextResponse.json({ error: "Missing file size" }, { status: 400 });
    }
    if (size > BRANDING_LIMITS.logoBytes) {
      return NextResponse.json({ error: "Logo must be 2 MB or smaller" }, { status: 400 });
    }

    const key = makeLogoKey(ctx.orgId, variant, contentType);
    const uploadUrl = await getSignedUrl(
      r2,
      new PutObjectCommand({
        Bucket: getR2PublicBucket(),
        Key: key,
        ContentType: contentType,
        ContentLength: size,
      }),
      { expiresIn: 600 }
    );

    return NextResponse.json({ ok: true, key, uploadUrl, headers: { "content-type": contentType } });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Server error";
    return NextResponse.json({ error: message }, { status: message === "Forbidden" ? 403 : 500 });
  }
}
