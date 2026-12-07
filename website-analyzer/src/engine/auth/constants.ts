/**
 * Auth constants shared by the proxy (which cannot import server-only modules)
 * and the session code. Kept in one tiny file so the cookie name never drifts.
 */
export const STUDIO_SESSION_COOKIE = "kija_gi_session";
export const STUDIO_LOGIN_PATH = "/studio/login";

/** Staff roles, least to most privileged. See docs/SECURITY.md for the matrix. */
export const STAFF_ROLES = ["viewer", "sales", "analyst", "creative_director", "admin", "owner"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
