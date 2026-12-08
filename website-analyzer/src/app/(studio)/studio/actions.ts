"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { STUDIO_LOGIN_PATH, STUDIO_SESSION_COOKIE } from "@/engine/auth/constants";
import { authenticate } from "@/engine/auth/login";
import { safeNextPath } from "@/engine/auth/next-path";
import { purgeExpiredSessions, revokeSession } from "@/engine/auth/sessions";
import { getEngineDb } from "@/engine/db/runtime";
import { visitorHash } from "@/lib/visitor";
import type { FormState } from "../_lib/form-state";
import { clearSessionCookie, setSessionCookie } from "../_server/staff";

export async function loginAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const db = await getEngineDb();
  const h = await headers();
  const now = new Date();
  const result = await authenticate(db, {
    email: formData.get("email"),
    password: formData.get("password"),
    addressHash: visitorHash(h),
    userAgent: h.get("user-agent"),
    now,
  });
  if (!result.ok) return { error: result.message };
  await setSessionCookie(result.token, result.expiresAt);
  // Housekeeping that needs no scheduler: sign-ins are rare and this is one indexed delete.
  await purgeExpiredSessions(db, now).catch(() => undefined);
  redirect(safeNextPath(formData.get("next")));
}

export async function logoutAction(): Promise<void> {
  const token = (await cookies()).get(STUDIO_SESSION_COOKIE)?.value;
  await revokeSession(await getEngineDb(), token);
  await clearSessionCookie();
  redirect(STUDIO_LOGIN_PATH);
}
