/**
 * Auth constants shared by the proxy (which cannot import server-only modules)
 * and the session code. Kept in one tiny file so the cookie name never drifts.
 */
export const STUDIO_SESSION_COOKIE = "kija_gi_session";
export const STUDIO_LOGIN_PATH = "/studio/login";
export const STUDIO_HOME_PATH = "/studio";

/** Staff roles, least to most privileged. The matrix is in permissions.ts. */
export const STAFF_ROLES = ["viewer", "sales", "analyst", "creative_director", "admin", "owner"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

/** Kija's own organization: staff, prospects, reports and budgets. Public scans live in a separate organization. */
export const STAFF_ORG_SLUG = "kija";
/** A staff session ends this long after sign-in, whatever the activity. */
export const STUDIO_SESSION_HOURS = 12;
