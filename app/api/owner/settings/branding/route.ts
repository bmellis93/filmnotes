import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireOwnerContext, requireRole } from "@/lib/auth/ownerSession";
import { getOrgBranding } from "@/lib/branding";
import { BRANDING_LIMITS, normalizeHexColor } from "@/lib/brandingShared";

export const runtime = "nodejs";

function errorResponse(err: unknown) {
  const message = err instanceof Error ? err.message : "Server error";
  return NextResponse.json({ error: message }, { status: message === "Forbidden" ? 403 : 500 });
}

export async function GET() {
  try {
    const ctx = await requireOwnerContext();
    requireRole(ctx, "ADMIN");
    return NextResponse.json({ ok: true, branding: await getOrgBranding(ctx.orgId) });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * Saves the text settings (logos have their own routes under ./logo).
 * Each field has its own Save control in Settings, so only fields present
 * in the request are touched.
 */
export async function POST(req: NextRequest) {
  try {
    const ctx = await requireOwnerContext();
    requireRole(ctx, "ADMIN");
    const body = await req.json().catch(() => ({}));

    const data: {
      brandStudioName?: string | null;
      brandAccentColor?: string | null;
      brandWelcomeMessage?: string | null;
      brandHideFilmNotes?: boolean;
    } = {};

    if ("studioName" in body) {
      const raw = String(body.studioName ?? "").trim();
      if (raw.length > BRANDING_LIMITS.studioName) {
        return NextResponse.json(
          { error: `Studio name must be ${BRANDING_LIMITS.studioName} characters or fewer` },
          { status: 400 }
        );
      }
      data.brandStudioName = raw || null;
    }

    if ("accentColor" in body) {
      const raw = String(body.accentColor ?? "").trim();
      const hex = raw ? normalizeHexColor(raw) : null;
      if (raw && !hex) {
        return NextResponse.json({ error: "Use a hex color like #F59E0B" }, { status: 400 });
      }
      data.brandAccentColor = hex;
    }

    if ("welcomeMessage" in body) {
      const raw = String(body.welcomeMessage ?? "").trim();
      if (raw.length > BRANDING_LIMITS.welcomeMessage) {
        return NextResponse.json(
          { error: `Welcome message must be ${BRANDING_LIMITS.welcomeMessage} characters or fewer` },
          { status: 400 }
        );
      }
      data.brandWelcomeMessage = raw || null;
    }

    if ("hideFilmNotes" in body) {
      data.brandHideFilmNotes = Boolean(body.hideFilmNotes);
    }

    await prisma.org.update({ where: { id: ctx.orgId }, data });
    return NextResponse.json({ ok: true, branding: await getOrgBranding(ctx.orgId) });
  } catch (err) {
    return errorResponse(err);
  }
}
