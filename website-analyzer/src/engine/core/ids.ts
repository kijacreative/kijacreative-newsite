import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { customAlphabet } from "nanoid";

/** Typed, prefixed ids: easy to read in logs, impossible to confuse across tables. */
export const ID_PREFIXES = {
  organization: "org",
  user: "usr",
  prospect: "prs",
  business: "biz",
  website: "web",
  job: "job",
  step: "stp",
  snapshot: "snp",
  page: "pg",
  evidence: "evd",
  result: "res",
  competitor: "cmp",
  query: "qry",
  searchResult: "ser",
  aiTest: "ait",
  assessment: "dsa",
  screenshot: "shot",
  opportunity: "opp",
  recommendation: "rec",
  report: "rpt",
  share: "shr",
  campaign: "cmg",
  integration: "crm",
  usage: "use",
  monitor: "mon",
  session: "ses",
  event: "evt",
  batch: "imp",
  webhook: "whk",
} as const;
export type IdKind = keyof typeof ID_PREFIXES;

const nid = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 16);

/** newId("organization") gives "org_" plus 16 random characters. */
export function newId(kind: IdKind): string {
  return `${ID_PREFIXES[kind]}_${nid()}`;
}

/** Opaque, unguessable token for share links and campaign links (192 bits). */
export function newToken(bytes = 24): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256(input: string | Uint8Array): string {
  return createHash("sha256").update(input).digest("hex");
}

/** Only the hash of a token is ever stored. */
export const hashToken = (token: string) => sha256(`kgi-token:${token}`);

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** JSON with sorted keys, so equal data always hashes equal. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .filter(([, x]) => x !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, x]) => [k, sortKeys(x)]),
    );
  }
  return v;
}
export const fingerprint = (value: unknown) => sha256(canonicalJson(value));
