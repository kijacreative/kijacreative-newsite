import { randomBytes } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { sha256 } from "../core/ids";
import { sessions, users, type Role } from "../db/schema";
import { eng } from "../db/util";
import { STUDIO_SESSION_HOURS } from "./constants";

/**
 * Server-side sessions. The browser holds a random token in an HttpOnly cookie; the database holds only its hash,
 * so a copy of the database cannot be used to sign in. Signing out, disabling the user or changing a password
 * revokes sessions at once, which a self-contained signed cookie could not do.
 */

export const SESSION_TTL_MS = STUDIO_SESSION_HOURS * 3_600_000;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type StaffUser = { id: string; organizationId: string; email: string; name: string; role: Role };

const sessionId = (token: string) => sha256(`kgi-session:${token}`);

export async function createSession(db: Db, args: { userId: string; organizationId: string; ipHash?: string | null; userAgent?: string | null; now: Date }): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(args.now.getTime() + SESSION_TTL_MS);
  await eng(db)
    .insert(sessions)
    .values({ id: sessionId(token), userId: args.userId, organizationId: args.organizationId, expiresAt, ipHash: args.ipHash ?? null, userAgent: args.userAgent?.slice(0, 300) ?? null, createdAt: args.now });
  return { token, expiresAt };
}

/**
 * The person behind a token, or null. Null for anything wrong (malformed, unknown, expired, user disabled or removed)
 * so a caller cannot tell the cases apart, and neither can an attacker.
 */
export async function resolveSession(db: Db, token: string | null | undefined, now: Date): Promise<{ user: StaffUser; expiresAt: Date } | null> {
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return null;
  const [row] = await eng(db)
    .select({ expiresAt: sessions.expiresAt, id: users.id, organizationId: users.organizationId, email: users.email, name: users.name, role: users.role, disabled: users.disabled })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.id, sessionId(token)))
    .limit(1);
  if (!row || row.disabled || row.expiresAt.getTime() <= now.getTime()) return null;
  return { user: { id: row.id, organizationId: row.organizationId, email: row.email, name: row.name, role: row.role }, expiresAt: row.expiresAt };
}

export async function revokeSession(db: Db, token: string | null | undefined): Promise<void> {
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return;
  await eng(db).delete(sessions).where(eq(sessions.id, sessionId(token)));
}

/** Signs a person out everywhere: used when a password changes or an account is disabled. */
export async function revokeUserSessions(db: Db, userId: string): Promise<number> {
  const res = await eng(db).delete(sessions).where(eq(sessions.userId, userId)).returning({ id: sessions.id });
  return res.length;
}

export async function purgeExpiredSessions(db: Db, now: Date): Promise<number> {
  const res = await eng(db).delete(sessions).where(and(lt(sessions.expiresAt, now))).returning({ id: sessions.id });
  return res.length;
}
