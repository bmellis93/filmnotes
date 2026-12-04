import { NextRequest, NextResponse } from "next/server";
import { HeadObjectCommand } from "@aws-sdk/client-s3";
import { prisma } from "@/lib/prisma";
import { r2, getR2PublicBucket, getR2PublicBaseUrl } from "@/lib/r2";
import { deleteFromR2Public } from "@/lib/r2Delete";
import { requireOwnerContext, requireRole } from "@/lib/auth/ownerSession";
import { getOrgBranding } from "@/lib/branding";
import { logoColumns, logoKeyPrefix, parseLogoVariant } from "@/lib/brandingLogo";

export const runtime = "nodejs";

function errorResponse(err: unknown) {
  const message = err instanceof Error ? err.message : "Server error";
  return NextResponse.json({ error: message }, { status: message === "Forbidden" ? 403 : 500 });
}

async function deleteOldLogo(key: string | null, keep?: string) {
  if (!key || key === keep) return;
  try {
    await deleteFromR2Public(key);
  } catch (err) {
    console.error("Failed to delete replaced logo", key, err);
  }
}

/** Confirms an upload from ./init: points the org at the new logo and deletes the one it replaced. */
export async function POST(req: NextRequest) {
  try {
    const ctx = await requireOwnerContext();
    requireRole(ctx, "ADMIN");
    const body = await req.json().catch(() => ({}));

    const variant = parseLogoVariant(body.variant);
    if (!variant) return NextResponse.json({ error: "Invalid logo variant" }, { status: 400 });

    // Only keys this org's own init route could have issued.
    const key = String(body.key ?? "");
    if (!key.startsWith(logoKeyPrefix(ctx.orgId, variant)) || key.includes("..")) {
      return NextResponse.json({ error: "Invalid logo key" }, { status: 400 });
    }

    try {
      await r2.send(new HeadObjectCommand({ Bucket: getR2PublicBucket(), Key: key }));
    } catch {
      return NextResponse.json({ error: "Upload not found -- try again" }, { status: 400 });
    }

    const cols = logoColumns(variant);
    const org = await prisma.org.findUnique({ where: { id: ctx.orgId }, select: { [cols.key]: true } });
    const previousKey = (org as Record<string, string | null> | null)?.[cols.key] ?? null;

    await prisma.org.update({
      where: { id: ctx.orgId },
      data: { [cols.key]: key, [cols.url]: `${getR2PublicBaseUrl()}/${key}` },
    });
    await deleteOldLogo(previousKey, key);

    return NextResponse.json({ ok: true, branding: await getOrgBranding(ctx.orgId) });
  } catch (err) {
    return errorResponse(err);
  }
}

/** Removes a logo: DELETE ?variant=light|dark */
export async function DELETE(req: NextRequest) {
  try {
    const ctx = await requireOwnerContext();
    requireRole(ctx, "ADMIN");

    const variant = parseLogoVariant(req.nextUrl.searchParams.get("variant"));
    if (!variant) return NextResponse.json({ error: "Invalid logo variant" }, { status: 400 });

    const cols = logoColumns(variant);
    const org = await prisma.org.findUnique({ where: { id: ctx.orgId }, select: { [cols.key]: true } });
    const previousKey = (org as Record<string, string | null> | null)?.[cols.key] ?? null;

    await prisma.org.update({ where: { id: ctx.orgId }, data: { [cols.key]: null, [cols.url]: null } });
    await deleteOldLogo(previousKey);

    return NextResponse.json({ ok: true, branding: await getOrgBranding(ctx.orgId) });
  } catch (err) {
    return errorResponse(err);
  }
}
