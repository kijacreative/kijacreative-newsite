/**
 * URL guard: decides whether a URL may be fetched at all, before any
 * connection is made. Checks the scheme, userinfo, port, hostname shape,
 * reserved names, and every address the name resolves to.
 *
 * The guard returns the validated addresses so the caller can pin the TCP
 * connection to one of them. Resolution happens exactly once per check().
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { canonicalizeIp, isBlockedIp, type IpVerdict } from "./ip";
import type { UrlGuard, UrlVerdict } from "./types";

export type ResolvedAddress = string | { address: string; family?: number };
export type ResolveFn = (hostname: string) => Promise<readonly ResolvedAddress[]>;

export type UrlGuardOptions = {
  /** Injectable DNS resolution (tests). Answers still go through the IP block list. */
  resolve?: ResolveFn;
  /** Default 80 and 443. A per-call `allowedPorts` overrides this. */
  allowedPorts?: readonly number[];
  /** Default 8192. */
  maxUrlLength?: number;
};

export const DEFAULT_ALLOWED_PORTS: readonly number[] = Object.freeze([80, 443]);
const MAX_HOSTNAME_LENGTH = 253;
const MAX_LABEL_LENGTH = 63;
const DEFAULT_MAX_URL_LENGTH = 8192;

/** Names that never identify a public internet host. Matched as the name itself or any subdomain. */
const RESERVED_SUFFIXES: readonly string[] = Object.freeze([
  "localhost",
  "local",
  "internal",
  "localdomain",
  "home.arpa",
  "lan",
  "corp",
  "home",
  "intranet",
]);

export const defaultResolve: ResolveFn = async (hostname) => {
  const answers = await lookup(hostname, { all: true, verbatim: true });
  return answers.map((a) => a.address);
};

const blocked = (message: string): UrlVerdict => ({ ok: false, reason: "blocked_by_policy", message });

function addressOf(entry: ResolvedAddress): string {
  return typeof entry === "string" ? entry : typeof entry?.address === "string" ? entry.address : "";
}

function hasUserinfo(raw: string, url: URL): boolean {
  if (url.username !== "" || url.password !== "") return true;
  // The URL parser drops empty credentials ("http://@host/"), so look at the raw authority too.
  const stripped = raw.replace(/^[\u0000- ]+/, "");
  const match = /^[A-Za-z][A-Za-z0-9+.-]*:[\\/]*([^\\/?#]*)/.exec(stripped);
  return match !== null && match[1].includes("@");
}

function reservedNameReason(host: string): string | null {
  for (const suffix of RESERVED_SUFFIXES) {
    if (host === suffix || host.endsWith(`.${suffix}`)) return `hostname ${host} is a reserved or internal name (.${suffix})`;
  }
  if (!host.includes(".")) return `hostname ${host} is a single-label name`;
  return null;
}

function labelsAreValid(host: string): boolean {
  const labels = host.split(".");
  return labels.every((label) => label.length >= 1 && label.length <= MAX_LABEL_LENGTH && /^[a-z0-9_-]+$/.test(label));
}

type InternalOptions = UrlGuardOptions & { testOnlyAllowAddresses?: readonly string[] };

function buildGuard(options: InternalOptions): UrlGuard {
  const resolve = options.resolve ?? defaultResolve;
  const defaultPorts = options.allowedPorts ?? DEFAULT_ALLOWED_PORTS;
  const maxUrlLength = options.maxUrlLength ?? DEFAULT_MAX_URL_LENGTH;

  const allowed = new Set<string>();
  for (const entry of options.testOnlyAllowAddresses ?? []) {
    const canonical = canonicalizeIp(entry);
    if (canonical === null) throw new Error(`testOnlyAllowAddresses contains an invalid IP address: ${entry}`);
    allowed.add(canonical);
  }

  const verdictFor = (address: string): IpVerdict => {
    if (allowed.size > 0) {
      const canonical = canonicalizeIp(address);
      if (canonical !== null && allowed.has(canonical)) return { blocked: false };
    }
    return isBlockedIp(address);
  };

  async function check(rawUrl: string, opts?: { allowedPorts?: number[] }): Promise<UrlVerdict> {
    if (typeof rawUrl !== "string" || rawUrl.length === 0) return blocked("URL is empty");
    if (rawUrl.length > maxUrlLength) return blocked(`URL is longer than ${maxUrlLength} characters`);
    if (/[\u0000-\u001f\u007f]/.test(rawUrl)) return blocked("URL contains control characters");

    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      return blocked("URL could not be parsed");
    }

    if (url.protocol !== "http:" && url.protocol !== "https:") return blocked(`scheme ${url.protocol.replace(/:$/, "")} is not allowed, only http and https`);
    if (hasUserinfo(rawUrl, url)) return blocked("URLs with embedded credentials (user:password@) are not allowed");

    const effectivePort = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
    const ports = opts?.allowedPorts ?? defaultPorts;
    if (!ports.includes(effectivePort)) return blocked(`port ${effectivePort} is not allowed`);

    const isBracketed = url.hostname.startsWith("[");
    const host = isBracketed ? url.hostname : url.hostname.replace(/\.+$/, "");
    if (host === "") return blocked("hostname is empty");
    if (host.length > MAX_HOSTNAME_LENGTH) return blocked(`hostname is longer than ${MAX_HOSTNAME_LENGTH} characters`);

    const normalized = new URL(url.href);
    normalized.hash = "";
    if (!isBracketed && normalized.hostname !== host) normalized.hostname = host;

    // Literal IP addresses are validated directly, no DNS involved.
    const literal = isBracketed ? host.slice(1, -1) : host;
    if (isBracketed || isIP(literal) === 4) {
      const verdict = verdictFor(literal);
      if (verdict.blocked) return blocked(`address ${literal} is blocked: ${verdict.reason}`);
      return { ok: true, url: normalized, addresses: [literal] };
    }

    if (!labelsAreValid(host)) return blocked(`hostname ${host} is not a valid DNS name`);
    const reserved = reservedNameReason(host);
    if (reserved !== null) return blocked(reserved);

    let answers: readonly ResolvedAddress[];
    try {
      answers = await resolve(host);
    } catch (error) {
      const code = error instanceof Error && "code" in error && typeof error.code === "string" ? `${error.code}: ` : "";
      return { ok: false, reason: "dns_error", message: `DNS lookup failed for ${host}: ${code}${error instanceof Error ? error.message : "unknown error"}` };
    }
    if (!Array.isArray(answers) || answers.length === 0) {
      return { ok: false, reason: "dns_error", message: `DNS returned no A or AAAA records for ${host}` };
    }

    const addresses: string[] = [];
    for (const entry of answers) {
      const address = addressOf(entry);
      const verdict = verdictFor(address);
      if (verdict.blocked) {
        // Any blocked answer poisons the whole name: mixed public and private answers are an attack signal.
        return blocked(`${host} resolves to blocked address ${address || "(invalid)"}: ${verdict.reason}`);
      }
      if (!addresses.includes(address)) addresses.push(address);
    }
    return { ok: true, url: normalized, addresses };
  }

  return {
    async check(rawUrl, opts) {
      try {
        return await check(rawUrl, opts);
      } catch (error) {
        // Fail closed on anything unexpected.
        return blocked(`URL validation failed: ${error instanceof Error ? error.message : "unknown error"}`);
      }
    },
  };
}

/** Strip userinfo, query values and fragment so a URL is safe to log. Never throws. */
export function redactUrl(raw: string): string {
  const clip = (text: string): string => (text.length > 300 ? `${text.slice(0, 300)}...` : text);
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return `${url.protocol}[redacted]`;
    const keys = [...new Set(url.searchParams.keys())];
    const query = keys.length > 0 ? `?${keys.map((key) => `${encodeURIComponent(key)}=[redacted]`).join("&")}` : url.search !== "" ? "?[redacted]" : "";
    return clip(`${url.protocol}//${url.host}${url.pathname}${query}`);
  } catch {
    const noFragment = String(raw).split("#")[0];
    const queryAt = noFragment.indexOf("?");
    const base = queryAt === -1 ? noFragment : `${noFragment.slice(0, queryAt)}?[redacted]`;
    return clip(base.replace(/^([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/@\s]*@/, "$1"));
  }
}

/** Public factory: the guard has no way to relax the IP block list. */
export function createUrlGuard(options: UrlGuardOptions = {}): UrlGuard {
  return buildGuard({ resolve: options.resolve, allowedPorts: options.allowedPorts, maxUrlLength: options.maxUrlLength });
}

function assertTestEnvironment(feature: string): void {
  if (!process.env.VITEST || process.env.NODE_ENV === "production") {
    throw new Error(`${feature} may only be used under vitest and never in production`);
  }
}

/**
 * Internal factory for safe-fetch.ts. `testOnlyAllowAddresses` marks exactly
 * the listed IPs as allowed (so tests can reach local servers) and is refused
 * outside vitest. It is deliberately not re-exported from index.ts.
 */
export function createUrlGuardInternal(options: UrlGuardOptions & { testOnlyAllowAddresses?: readonly string[] }): UrlGuard {
  if (options.testOnlyAllowAddresses !== undefined) assertTestEnvironment("testOnlyAllowAddresses");
  return buildGuard(options);
}
