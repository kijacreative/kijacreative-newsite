import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { sha256 } from "../core/ids";
import { appendAudit, touchAuditChain } from "../db/audit-log";
import { organizations, users } from "../db/schema";
import { eng } from "../db/util";
import { takeSlot } from "../scan/rate-limit";
import { STAFF_ORG_SLUG } from "./constants";
import { dummyHash, hashPassword, needsRehash, verifyPassword, type ScryptParams } from "./password";
import { createSession, type StaffUser } from "./sessions";

/**
 * Staff sign-in.
 *
 *  - Attempts are counted before the password is checked, per network address and per account, in the database,
 *    so the limit holds across servers and restarts and parallel guesses cannot slip past it.
 *  - A wrong email, a wrong password, a disabled account and an account with no password all give one answer
 *    and take the same time (the dummy hash).
 *  - Successful and refused sign-ins on a real account are written to the audit log. Passwords never are.
 */

export const LOGIN_WINDOW_MS = 15 * 60_000;
export const LOGIN_LIMIT_PER_ADDRESS = 10;
export const LOGIN_LIMIT_PER_ACCOUNT = 8;
export const LOGIN_REFUSED_MESSAGE = "That email and password do not match.";

export type LoginResult =
  | { ok: true; user: StaffUser; token: string; expiresAt: Date }
  | { ok: false; reason: "invalid" | "rate_limited"; message: string; retryAfterSec?: number };

const normaliseEmail = (email: unknown) => (typeof email === "string" ? email.trim().toLowerCase().slice(0, 254) : "");

export async function authenticate(
  db: Db,
  args: { email: unknown; password: unknown; addressHash: string; userAgent?: string | null; now: Date; params?: ScryptParams },
): Promise<LoginResult> {
  const email = normaliseEmail(args.email);
  const password = typeof args.password === "string" ? args.password : "";
  const accountKey = sha256(`login-account:${email}`);

  const byAddress = await takeSlot(db, { key: `login:ip:${args.addressHash}`, limit: LOGIN_LIMIT_PER_ADDRESS, windowMs: LOGIN_WINDOW_MS, now: args.now });
  // The account is only counted while the address is still within its limit. Otherwise one client could mint a new
  // counter row per made-up email for as long as it likes, and every refused request would still write to the database.
  // It also means a blocked address cannot push a real account toward its own lockout.
  const byAccount = byAddress.allowed ? await takeSlot(db, { key: `login:acct:${accountKey}`, limit: LOGIN_LIMIT_PER_ACCOUNT, windowMs: LOGIN_WINDOW_MS, now: args.now }) : null;
  const [org] = await eng(db).select({ id: organizations.id }).from(organizations).where(eq(organizations.slug, STAFF_ORG_SLUG)).limit(1);

  if (!byAddress.allowed || (byAccount && !byAccount.allowed)) {
    const retryAfterSec = Math.max(byAddress.allowed ? 0 : byAddress.retryAfterSec, byAccount && !byAccount.allowed ? byAccount.retryAfterSec : 0);
    // One audit line when a limit is first crossed, not one per refused attempt, so guessing cannot flood the log.
    const firstTrip = byAddress.count === LOGIN_LIMIT_PER_ADDRESS + 1 || byAccount?.count === LOGIN_LIMIT_PER_ACCOUNT + 1;
    if (org && firstTrip) await appendAudit(db, { organizationId: org.id, actor: "anonymous", action: "auth.rate_limited", data: { accountRef: accountKey.slice(0, 12) } }, args.now);
    return { ok: false, reason: "rate_limited", message: "Too many sign-in attempts. Wait a few minutes and try again.", retryAfterSec };
  }

  const [user] = org && email
    ? await eng(db).select().from(users).where(and(eq(users.organizationId, org.id), eq(users.email, email))).limit(1)
    : [];
  const passwordOk = await verifyPassword(user?.passwordHash ?? (await dummyHash(args.params)), password);

  if (!user || !org || !passwordOk || user.disabled || !user.passwordHash) {
    if (user && org) await appendAudit(db, { organizationId: org.id, actor: "anonymous", action: "auth.login_failed", targetType: "user", targetId: user.id, data: { reason: user.disabled ? "disabled" : "bad_password" } }, args.now);
    // An unknown email gets no audit line (that would let anyone fill the log), but it does the same locked read, so the
    // two answers do not differ by the cost of the audit write.
    else if (org) await touchAuditChain(db, org.id);
    return { ok: false, reason: "invalid", message: LOGIN_REFUSED_MESSAGE };
  }

  // Quietly strengthen an older hash now that the password is known to be right.
  if (needsRehash(user.passwordHash, args.params)) {
    await eng(db).update(users).set({ passwordHash: await hashPassword(password, args.params), updatedAt: args.now }).where(eq(users.id, user.id));
  }
  await eng(db).update(users).set({ lastLoginAt: args.now }).where(eq(users.id, user.id));
  const session = await createSession(db, { userId: user.id, organizationId: org.id, ipHash: args.addressHash, userAgent: args.userAgent, now: args.now });
  await appendAudit(db, { organizationId: org.id, actor: user.id, action: "auth.login", targetType: "user", targetId: user.id, data: { role: user.role } }, args.now);
  return { ok: true, user: { id: user.id, organizationId: org.id, email: user.email, name: user.name, role: user.role }, token: session.token, expiresAt: session.expiresAt };
}
