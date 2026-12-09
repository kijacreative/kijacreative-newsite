import "server-only";
import { createHash, randomBytes } from "node:crypto";

// Without a configured salt a random one is used for this process, so a raw address is still never
// stored and never recoverable. Set IP_HASH_SALT to keep a visitor's limits across restarts.
const processSalt = randomBytes(16).toString("hex");

/** A salted hash of the visitor's address. The address itself is never stored or logged. */
export function visitorHash(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || headers.get("x-real-ip")?.trim() || "unknown";
  return createHash("sha256").update(`${process.env.IP_HASH_SALT || processSalt}:${ip}`).digest("hex");
}
