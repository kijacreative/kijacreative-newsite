import { parse as parseDomain } from "tldts";
import { sha256 } from "../core/ids";

/**
 * Normalisation for lead import and duplicate detection. Pure functions only.
 * This is a courtesy pre-filter for submitted URLs. The authoritative SSRF checks happen at fetch time in the net layer.
 */

export type NormalizedUrl = { ok: true; url: string; domain: string; hostname: string } | { ok: false; reason: string };

const MAX_URL = 2048;

export function normalizeWebsite(input: string | null | undefined): NormalizedUrl {
  const raw = (input ?? "").trim();
  if (!raw) return { ok: false, reason: "No website given." };
  if (raw.length > MAX_URL) return { ok: false, reason: "Website address is too long." };
  if (/[\s<>"'`]/.test(raw)) return { ok: false, reason: "Website address contains characters that are not allowed." };
  // Bare domains get https. Any other scheme is rejected outright.
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : /^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[^/]*\.[^/]*:\d+/.test(raw) ? raw : `https://${raw}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    return { ok: false, reason: "Not a valid web address." };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, reason: `Only http and https addresses are accepted, not ${u.protocol.replace(":", "")}.` };
  if (u.username || u.password) return { ok: false, reason: "Addresses with embedded credentials are not accepted." };
  if (u.port && u.port !== "80" && u.port !== "443") return { ok: false, reason: "Only the standard web ports are accepted." };
  // allowPrivateDomains: shops on shared platforms (shopA.myshopify.com, shopB.myshopify.com) are different businesses.
  const info = parseDomain(u.hostname, { allowPrivateDomains: true });
  if (info.isIp) return { ok: false, reason: "Please give a website name, not an IP address." };
  if (!info.domain || (!info.isIcann && !info.isPrivate)) return { ok: false, reason: "That does not look like a public website name." };
  const hostname = u.hostname.toLowerCase().replace(/\.$/, "");
  // Keep the origin and path, drop fragments and tracking noise, upgrade nothing silently.
  u.hash = "";
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|mc_)/i.test(k)) u.searchParams.delete(k);
  const path = u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "");
  const url = `${u.protocol}//${hostname}${path}${u.search}`;
  return { ok: true, url, domain: info.domain.toLowerCase(), hostname };
}

export function phoneDigits(input: string | null | undefined): string | null {
  const d = (input ?? "").replace(/\D+/g, "");
  if (d.length < 7 || d.length > 15) return null;
  // Drop a leading US country code so "+1 (512) 555-0100" matches "512-555-0100".
  return d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
}

const NAME_NOISE = /\b(llc|l\.l\.c|inc|incorporated|corp|corporation|co|company|ltd|limited|the|and|&)\b/g;
export function normalizeName(input: string): string {
  return input
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(NAME_NOISE, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export type LeadFields = { name: string; website?: string | null; city?: string | null; region?: string | null; country?: string | null; phone?: string | null };
export type DedupeKeys = { nameState?: string; domain?: string; phone?: string };

export function dedupeKeys(f: LeadFields, domain: string | null): DedupeKeys {
  const out: DedupeKeys = {};
  const n = normalizeName(f.name);
  const state = (f.region ?? "").trim().toLowerCase();
  if (n && state) out.nameState = `${n}|${state}`;
  else if (n && f.city) out.nameState = `${n}|${f.city.trim().toLowerCase()}`;
  if (domain) out.domain = domain;
  const p = phoneDigits(f.phone);
  if (p) out.phone = p;
  return out;
}

/**
 * Stable lead id. Derived from the strongest identity available, never from row order or time,
 * so re-importing the same business yields the same key and the CRM never sees two.
 */
export function leadKeyFor(orgId: string, keys: DedupeKeys, fallbackName: string): string {
  const basis = keys.domain ? `d:${keys.domain}` : keys.nameState ? `n:${keys.nameState}` : keys.phone ? `p:${keys.phone}` : `x:${normalizeName(fallbackName)}`;
  return `led_${sha256(`${orgId}|${basis}`).slice(0, 20)}`;
}

/** Org-scoped hash for suppression entries. Only the hash is stored. */
export function suppressionHash(orgId: string, kind: "email_hash" | "domain" | "phone_hash", value: string): string {
  const v = kind === "email_hash" ? value.trim().toLowerCase() : kind === "domain" ? value.trim().toLowerCase().replace(/^www\./, "") : (phoneDigits(value) ?? value);
  return sha256(`${orgId}|${kind}|${v}`);
}
