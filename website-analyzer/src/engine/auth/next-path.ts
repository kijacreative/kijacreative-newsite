import { STUDIO_HOME_PATH } from "./constants";

/**
 * Where to send someone after they sign in. Only a path inside the studio is accepted, so a crafted sign-in link
 * cannot bounce a person to another site (open redirect), to a protocol-relative address, or to a script.
 */
export function safeNextPath(value: unknown): string {
  if (typeof value !== "string" || value.length > 300) return STUDIO_HOME_PATH;
  // Printable ASCII only: no whitespace, control characters or non-ASCII look-alikes.
  if (!/^\/studio(?:[/?][\x21-\x7e]*)?$/.test(value)) return STUDIO_HOME_PATH;
  if (value.includes("//") || value.includes("\\") || value.includes("..") || /%(2f|5c|00|0a|0d)/i.test(value)) return STUDIO_HOME_PATH;
  // Never loop back to the sign-in page.
  if (value === "/studio/login" || value.startsWith("/studio/login/") || value.startsWith("/studio/login?")) return STUDIO_HOME_PATH;
  return value;
}
