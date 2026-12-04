import "server-only";
import { Prisma } from "@prisma/client";

/**
 * Validates the browser-generated id a comment create request may carry
 * (see Comment.clientId in prisma/schema.prisma). Anything malformed is
 * treated as absent -- the comment still posts, just without retry dedupe.
 */
export function parseClientId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  return /^[A-Za-z0-9_-]{8,64}$/.test(id) ? id : null;
}

/**
 * A unique-constraint failure on create. With a clientId set, the caller
 * re-reads by clientId to tell a lost race with an identical retry (return
 * that row) from anything else (rethrow). Not keyed on err.meta, whose
 * shape differs under the pg driver adapter.
 */
export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}
