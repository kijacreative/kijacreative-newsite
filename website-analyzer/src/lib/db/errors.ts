/**
 * What the app says when the database cannot be used.
 *
 * Visitors and the public health check get a code that names the kind of failure and nothing else. The connection
 * string, the host and the driver's message stay in the server log, which only the team can read. A code is the
 * Postgres error code ("28P01" password rejected, "3D000" database missing) or the Node one ("ECONNREFUSED",
 * "ENOTFOUND", "SELF_SIGNED_CERT_IN_CHAIN", "ETIMEDOUT"): short, fixed words that carry no secret.
 */

export class DatabaseUnavailableError extends Error {
  readonly code: string;
  constructor(code: string, options?: { cause?: unknown }) {
    super(`The database is unavailable (${code}).`, options);
    this.name = "DatabaseUnavailableError";
    this.code = code;
  }
}

const SAFE_CODE = /^[A-Za-z0-9_]{3,48}$/;

/** The first short error code found on an error or on what caused it, else "UNKNOWN". */
export function safeDbErrorCode(err: unknown): string {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && SAFE_CODE.test(code)) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return "UNKNOWN";
}
