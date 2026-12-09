import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { STUDIO_LOGIN_PATH, STUDIO_SESSION_COOKIE } from "@/engine/auth/constants";
import { can, roleNeeded, type Action } from "@/engine/auth/permissions";
import { resolveSession, type StaffUser } from "@/engine/auth/sessions";
import { getEngineDb } from "@/engine/db/runtime";

/**
 * The studio's one door. The proxy only checks that a cookie exists; this checks it against the database, so a
 * forged, expired, revoked or disabled session is refused here, in every page and every server action.
 */

/** The signed-in person for this request, or null. Looked up once per request however many components ask. */
export const getStaff = cache(async (): Promise<StaffUser | null> => {
  const token = (await cookies()).get(STUDIO_SESSION_COOKIE)?.value;
  if (!token) return null;
  return (await resolveSession(await getEngineDb(), token, new Date()))?.user ?? null;
});

/** For pages: sends anyone who is not signed in to the sign-in page. */
export async function requireStaff(): Promise<StaffUser> {
  const user = await getStaff();
  if (!user) redirect(STUDIO_LOGIN_PATH);
  return user;
}

export type Actor = { ok: true; staff: StaffUser } | { ok: false; error: string };

export const labelRole = (role: string) => role.replace(/_/g, " ");

/** For server actions: the person and their right to do this, or a plain-words refusal to show them. */
export async function actorFor(action: Action): Promise<Actor> {
  const staff = await getStaff();
  if (!staff) return { ok: false, error: "Your session has ended. Sign in again." };
  if (!can(staff.role, action)) return { ok: false, error: `Your role (${labelRole(staff.role)}) cannot do this. It needs ${labelRole(roleNeeded(action))} or above.` };
  return { ok: true, staff };
}

export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  (await cookies()).set(STUDIO_SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    // Only the studio ever needs it.
    path: "/studio",
    expires: expiresAt,
  });
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).set(STUDIO_SESSION_COOKIE, "", { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/studio", maxAge: 0 });
}
