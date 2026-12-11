import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { newId } from "../core/ids";
import { appendAudit } from "../db/audit-log";
import { organizations, users, ROLES, type Role } from "../db/schema";
import { eng } from "../db/util";
import { STAFF_ORG_SLUG } from "./constants";
import { hashPassword, passwordProblem, type ScryptParams } from "./password";
import { revokeUserSessions } from "./sessions";

/**
 * Staff accounts. There is no self-service sign-up and no default account: the first owner is created from the
 * command line (scripts/create-staff.ts) by someone with access to the server, and everyone else is added by that
 * route until a staff screen exists.
 */

export class StaffError extends Error {}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

export async function ensureStaffOrg(db: Db): Promise<string> {
  const e = eng(db);
  const find = async () => (await e.select({ id: organizations.id }).from(organizations).where(eq(organizations.slug, STAFF_ORG_SLUG)).limit(1))[0]?.id;
  const existing = await find();
  if (existing) return existing;
  await e.insert(organizations).values({ id: newId("organization"), name: "Kija Creative", slug: STAFF_ORG_SLUG }).onConflictDoNothing();
  const id = await find();
  if (!id) throw new StaffError("Could not create the staff organization.");
  return id;
}

export async function createStaffUser(
  db: Db,
  args: { email: string; name: string; role: Role; password: string; actor?: string; now?: Date; params?: ScryptParams },
): Promise<{ id: string; organizationId: string }> {
  const email = args.email.trim().toLowerCase();
  if (!EMAIL.test(email)) throw new StaffError("Enter a valid email address.");
  const name = args.name.trim();
  if (!name) throw new StaffError("Enter a name.");
  if (!(ROLES as readonly string[]).includes(args.role)) throw new StaffError("Unknown role.");
  const problem = passwordProblem(args.password, { email });
  if (problem) throw new StaffError(problem);

  const organizationId = await ensureStaffOrg(db);
  const [existing] = await eng(db).select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (existing) throw new StaffError("A user with that email already exists.");
  const id = newId("user");
  const now = args.now ?? new Date();
  await eng(db).insert(users).values({ id, organizationId, email, name: name.slice(0, 120), role: args.role, passwordHash: await hashPassword(args.password, args.params), createdAt: now, updatedAt: now });
  await appendAudit(db, { organizationId, actor: args.actor ?? "cli", action: "staff.create", targetType: "user", targetId: id, data: { role: args.role } }, now);
  return { id, organizationId };
}

/** Sets a new password and signs the person out everywhere. */
export async function setStaffPassword(db: Db, args: { email: string; password: string; actor?: string; now?: Date; params?: ScryptParams }): Promise<void> {
  const email = args.email.trim().toLowerCase();
  const problem = passwordProblem(args.password, { email });
  if (problem) throw new StaffError(problem);
  const [user] = await eng(db).select({ id: users.id, organizationId: users.organizationId }).from(users).where(eq(users.email, email)).limit(1);
  if (!user) throw new StaffError("No user has that email.");
  const now = args.now ?? new Date();
  await eng(db).update(users).set({ passwordHash: await hashPassword(args.password, args.params), updatedAt: now }).where(eq(users.id, user.id));
  await revokeUserSessions(db, user.id);
  await appendAudit(db, { organizationId: user.organizationId, actor: args.actor ?? "cli", action: "staff.password_set", targetType: "user", targetId: user.id }, now);
}

/** Disables an account and ends its sessions. The row stays so the audit trail still names the person. */
export async function disableStaffUser(db: Db, args: { email: string; actor?: string; now?: Date }): Promise<void> {
  const email = args.email.trim().toLowerCase();
  const [user] = await eng(db).select({ id: users.id, organizationId: users.organizationId }).from(users).where(eq(users.email, email)).limit(1);
  if (!user) throw new StaffError("No user has that email.");
  const now = args.now ?? new Date();
  await eng(db).update(users).set({ disabled: true, updatedAt: now }).where(eq(users.id, user.id));
  await revokeUserSessions(db, user.id);
  await appendAudit(db, { organizationId: user.organizationId, actor: args.actor ?? "cli", action: "staff.disable", targetType: "user", targetId: user.id }, now);
}
