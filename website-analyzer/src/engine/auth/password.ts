import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";

/**
 * Password hashing with scrypt from Node's own crypto, so there is no extra dependency to keep patched.
 *
 * The stored form is `scrypt$N$r$p$salt$hash` (salt and hash in base64url), so the cost can be raised later
 * and old hashes still verify. `needsRehash` tells the caller when a stored hash is weaker than today's setting.
 */

export type ScryptParams = { N: number; r: number; p: number };

/** OWASP's scrypt guidance: N=2^16, r=8, p=2 (about 64 MiB and well under a second on a server). */
export const DEFAULT_PARAMS: ScryptParams = { N: 65_536, r: 8, p: 2 };

const KEY_BYTES = 32;
const SALT_BYTES = 16;
/** A stored hash asking for more than this is refused rather than run, so a damaged row cannot exhaust memory. */
const MAX_N = 1 << 20;
const MAX_R = 32;
const MAX_P = 16;

export const MIN_PASSWORD_LENGTH = 12;
/** Bounds the work one login attempt can ask for. */
export const MAX_PASSWORD_BYTES = 256;

const derive = (password: string, salt: Buffer, params: ScryptParams): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const opts: ScryptOptions = { N: params.N, r: params.r, p: params.p, maxmem: 128 * params.N * params.r + 64 * 1024 * 1024 };
    scryptCb(password.normalize("NFKC"), salt, KEY_BYTES, opts, (err, key) => (err ? reject(err) : resolve(key)));
  });

/** Returns a plain-words problem with the password, or null when it is acceptable. */
export function passwordProblem(password: string, context: { email?: string } = {}): string | null {
  if (typeof password !== "string") return "Enter a password.";
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) return `Use at most ${MAX_PASSWORD_BYTES} bytes.`;
  if (new Set(password).size < 5) return "Use a password with more variety.";
  const local = context.email?.split("@")[0]?.toLowerCase();
  if (context.email && password.toLowerCase() === context.email.toLowerCase()) return "The password cannot be the email address.";
  if (local && local.length >= 4 && password.toLowerCase().includes(local)) return "The password cannot contain the part of the email before the @.";
  return null;
}

export async function hashPassword(password: string, params: ScryptParams = DEFAULT_PARAMS): Promise<string> {
  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) throw new Error("Password too long.");
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, params);
  return ["scrypt", params.N, params.r, params.p, salt.toString("base64url"), key.toString("base64url")].join("$");
}

function parse(stored: string): { params: ScryptParams; salt: Buffer; key: Buffer } | null {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return null;
  const [N, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const powerOfTwo = Number.isInteger(N) && N >= 2 && (N & (N - 1)) === 0;
  if (!powerOfTwo || N > MAX_N || !Number.isInteger(r) || r < 1 || r > MAX_R || !Number.isInteger(p) || p < 1 || p > MAX_P) return null;
  const salt = Buffer.from(parts[4], "base64url");
  const key = Buffer.from(parts[5], "base64url");
  if (salt.length < 8 || key.length !== KEY_BYTES) return null;
  return { params: { N, r, p }, salt, key };
}

/** True only for the right password. A malformed or oversized input is simply false. */
export async function verifyPassword(stored: string | null | undefined, password: string): Promise<boolean> {
  if (!stored || typeof password !== "string" || Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) return false;
  const parsed = parse(stored);
  if (!parsed) return false;
  const key = await derive(password, parsed.salt, parsed.params);
  return key.length === parsed.key.length && timingSafeEqual(key, parsed.key);
}

export function needsRehash(stored: string, target: ScryptParams = DEFAULT_PARAMS): boolean {
  const parsed = parse(stored);
  if (!parsed) return true;
  return parsed.params.N < target.N || parsed.params.r < target.r || parsed.params.p < target.p;
}

let dummy: Promise<string> | undefined;
/**
 * A hash nobody knows the password to. Login verifies against it when the email is unknown or the account has no
 * password, so a wrong email and a wrong password take the same time and cannot be told apart from outside.
 */
export function dummyHash(params: ScryptParams = DEFAULT_PARAMS): Promise<string> {
  dummy ??= hashPassword(randomBytes(24).toString("base64url"), params);
  return dummy;
}
