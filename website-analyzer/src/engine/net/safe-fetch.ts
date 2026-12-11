/**
 * The safe fetcher: the only way engine code reaches the network for a
 * customer-supplied or crawled URL.
 *
 * Per hop it: validates the URL and resolves DNS exactly once through the
 * guard, pins the TCP connection to a validated IP (so DNS rebinding has
 * nothing to exploit), keeps the hostname for SNI, Host and certificate
 * checks, follows redirects manually with the full guard on every hop, caps
 * time, wire bytes and decompressed bytes, honours robots.txt, spaces
 * requests per host, and reports bot challenges as `blocked_by_site`. It
 * never retries, rotates user agents or tries to get past a challenge.
 */
import { isIP, type LookupFunction } from "node:net";
import { pipeline, Readable, type Transform } from "node:stream";
import zlib from "node:zlib";
import { Agent, request } from "undici";
import type { RobotsEvidence } from "../core/evidence-kinds";
import { detectBotChallenge, type BotChallengeResult } from "./bot-detect";
import { createUrlGuardInternal, redactUrl, type ResolveFn } from "./guard";
import { createConcurrencyLimiter, createHostRateLimiter, type Clock, type Sleep } from "./rate-limit";
import { crawlDelayFor, describeRobots, emptyRobots, isAllowed, looksLikeHtmlDocument, parseRobots, ROBOTS_MAX_BYTES, ROBOTS_PRODUCT_TOKEN, type ParsedRobots } from "./robots";
import {
  DEFAULT_POLICY,
  type FetchFailure,
  type FetchFailureReason,
  type FetchPolicy,
  type FetchSuccess,
  type RedirectHop,
  type SafeFetcher,
  type SafeFetchResult,
  type UrlGuard,
  type UrlVerdict,
} from "./types";

export type SafeFetcherOptions = {
  /** Injectable DNS (tests). Answers still go through the IP block list. */
  resolve?: ResolveFn;
  /** Injectable clock and sleep for the per-host delay (tests). */
  now?: Clock;
  sleep?: Sleep;
  /** Merged under every call's overrides. */
  defaultPolicy?: Partial<FetchPolicy>;
  /** Maximum simultaneous top-level fetches. Default 8. */
  maxConcurrency?: number;
};

export type SafeFetcherTestOptions = SafeFetcherOptions & {
  /**
   * TEST ONLY. Marks exactly these IPs as allowed (for example 127.0.0.1, to
   * reach a local http server). Every other rule stays active. Throws at
   * construction unless process.env.VITEST is set. Not exposed by index.ts.
   */
  testOnlyAllowAddresses?: string[];
};

export type RobotsReport = {
  state: "rules" | "absent" | "unreachable" | "refused";
  message?: string;
  evidence: RobotsEvidence;
};

export interface SafeFetcherWithRobots extends SafeFetcher {
  /** The cached robots.txt facts for the origin of `url` (fetched once per origin). */
  robots(url: string, policy?: Partial<FetchPolicy>): Promise<RobotsReport>;
}

const HARD_MAX_BYTES = 25 * 1024 * 1024;
const HARD_MAX_TIMEOUT_MS = 300_000;
const HARD_MAX_REDIRECTS = 20;
const WIRE_SLACK_BYTES = 64 * 1024;
const MAX_CONNECT_ATTEMPTS = 3;
const ROBOTS_MAX_REDIRECTS = 5;
const ROBOTS_MAX_DELAY_MS = 10_000;
const BODY_SNIPPET_CHARS = 65_536;
const REDIRECT_STATUSES: readonly number[] = [301, 302, 303, 307, 308];
const CONNECT_FAILURE_CODES: readonly string[] = ["ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "EADDRNOTAVAIL", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"];
const TIMEOUT_CODES: readonly string[] = ["UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "ETIMEDOUT"];
const TLS_CODES: readonly string[] = [
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "HOSTNAME_MISMATCH",
];
/** Headers the caller may not set: they would change routing, framing or our identity. */
const FORBIDDEN_REQUEST_HEADERS: readonly string[] = [
  "host",
  "user-agent",
  "accept-encoding",
  "connection",
  "content-length",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "expect",
  "proxy-authorization",
  "proxy-connection",
];
const CREDENTIAL_HEADERS: readonly string[] = ["authorization", "cookie"];
const DEFAULT_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,application/json;q=0.7,*/*;q=0.5";

// ---------------------------------------------------------------------------
// Small helpers

class DeadlineError extends Error {
  constructor() {
    super("request deadline exceeded");
    this.name = "DeadlineError";
  }
}

class BodyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BodyError";
  }
}

const noop = (): void => {};

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === "string") return direct;
  const cause = (error as { cause?: unknown }).cause;
  if (typeof cause === "object" && cause !== null && typeof (cause as { code?: unknown }).code === "string") return (cause as { code: string }).code;
  return undefined;
}

function describeError(error: unknown): { reason: FetchFailureReason; message: string } {
  if (error instanceof BodyError) return { reason: "network_error", message: error.message };
  const code = errorCode(error);
  const text = error instanceof Error ? error.message : "unknown error";
  if (code !== undefined && TIMEOUT_CODES.includes(code)) return { reason: "timeout", message: `Timed out (${code})` };
  if (code !== undefined && (TLS_CODES.includes(code) || code.startsWith("ERR_TLS_") || code.startsWith("ERR_SSL"))) {
    return { reason: "network_error", message: `TLS certificate verification failed (${code}): ${text}` };
  }
  return { reason: "network_error", message: code !== undefined ? `${code}: ${text}` : text };
}

type Deadline = {
  readonly signal: AbortSignal;
  readonly expired: boolean;
  resume(): void;
  pause(): void;
  dispose(): void;
};

/** A timeout for the whole request that can be paused while we deliberately wait (rate limiting, robots). */
function createDeadline(totalMs: number): Deadline {
  const controller = new AbortController();
  let remaining = totalMs;
  let startedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const pause = (): void => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    remaining -= performance.now() - startedAt;
  };
  return {
    signal: controller.signal,
    get expired() {
      return expired;
    },
    resume() {
      if (timer !== undefined || expired) return;
      startedAt = performance.now();
      timer = setTimeout(() => {
        expired = true;
        timer = undefined;
        controller.abort(new DeadlineError());
      }, Math.max(0, remaining));
    },
    pause,
    dispose: pause,
  };
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(noop);
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function flattenHeaders(raw: Record<string, string | string[] | undefined>): Record<string, string> {
  const entries: Array<[string, string]> = [];
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    entries.push([name.toLowerCase(), Array.isArray(value) ? value.join(", ") : value]);
  }
  return Object.fromEntries(entries);
}

function pickDefined<T extends object>(value: Partial<T> | undefined): Partial<T> {
  const out: Partial<T> = {};
  if (!value) return out;
  for (const key of Object.keys(value) as Array<keyof T>) {
    if (value[key] !== undefined) out[key] = value[key];
  }
  return out;
}

function positiveInt(value: unknown, fallback: number, ceiling: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.min(Math.floor(value), ceiling) : fallback;
}

function resolvePolicy(defaults: Partial<FetchPolicy>, overrides: Partial<FetchPolicy> | undefined): FetchPolicy {
  const merged: FetchPolicy = { ...DEFAULT_POLICY, ...pickDefined(defaults), ...pickDefined(overrides) };
  const ports = Array.isArray(merged.allowedPorts) ? merged.allowedPorts.filter((p) => Number.isInteger(p) && p >= 1 && p <= 65535) : [];
  const accept = Array.isArray(merged.acceptContentTypes)
    ? merged.acceptContentTypes.map((re) => (re.global || re.sticky ? new RegExp(re.source, re.flags.replace(/[gy]/g, "")) : re))
    : DEFAULT_POLICY.acceptContentTypes;
  return {
    ...merged,
    maxBytes: positiveInt(merged.maxBytes, DEFAULT_POLICY.maxBytes, HARD_MAX_BYTES),
    timeoutMs: positiveInt(merged.timeoutMs, DEFAULT_POLICY.timeoutMs, HARD_MAX_TIMEOUT_MS),
    maxRedirects:
      typeof merged.maxRedirects === "number" && Number.isFinite(merged.maxRedirects) && merged.maxRedirects >= 0
        ? Math.min(Math.floor(merged.maxRedirects), HARD_MAX_REDIRECTS)
        : DEFAULT_POLICY.maxRedirects,
    minDelayMs: typeof merged.minDelayMs === "number" && Number.isFinite(merged.minDelayMs) && merged.minDelayMs >= 0 ? merged.minDelayMs : DEFAULT_POLICY.minDelayMs,
    allowedPorts: ports.length > 0 ? ports : [...DEFAULT_POLICY.allowedPorts],
    acceptContentTypes: accept,
    method: merged.method === "HEAD" ? "HEAD" : "GET",
    respectRobots: merged.respectRobots !== false,
  };
}

function productToken(userAgent: string): string {
  const match = /^[A-Za-z0-9_.-]+/.exec(userAgent.trim());
  return match ? match[0] : ROBOTS_PRODUCT_TOKEN;
}

// ---------------------------------------------------------------------------
// Pinned connection

/** A dns.lookup replacement that only ever answers with the already validated address. */
function pinnedLookup(address: string, expectedHost: string): LookupFunction {
  const family = isIP(address) === 6 ? 6 : 4;
  return (hostname, options, callback) => {
    const asked = options?.family === "IPv4" ? 4 : options?.family === "IPv6" ? 6 : (options?.family ?? 0);
    const mismatch = hostname.toLowerCase() !== expectedHost.toLowerCase();
    process.nextTick(() => {
      if (mismatch || (asked !== 0 && asked !== family)) {
        const error: NodeJS.ErrnoException = new Error(`pinned connection refused lookup of ${redactHost(hostname)}`);
        error.code = "ENOTFOUND";
        callback(error, "", 0);
        return;
      }
      if (options?.all) callback(null, [{ address, family }]);
      else callback(null, address, family);
    });
  };
}

const redactHost = (host: string): string => (host.length > 100 ? `${host.slice(0, 100)}...` : host);

function createPinnedAgent(address: string, host: string, timeoutMs: number): Agent {
  return new Agent({
    connect: {
      lookup: pinnedLookup(address, host),
      // Explicit, so NODE_TLS_REJECT_UNAUTHORIZED=0 in the environment cannot weaken certificate checks.
      rejectUnauthorized: true,
      timeout: Math.min(timeoutMs, 10_000),
    },
    connections: 1,
    pipelining: 0,
    allowH2: false,
    headersTimeout: timeoutMs,
    bodyTimeout: timeoutMs,
    keepAliveTimeout: 1_000,
    keepAliveMaxTimeout: 1_000,
  });
}

type PinnedResponse = {
  res: Awaited<ReturnType<typeof request>>;
  agent: Agent;
  address: string;
};

async function requestPinned(url: URL, addresses: readonly string[], method: "GET" | "HEAD", headers: Record<string, string>, timeoutMs: number, signal: AbortSignal): Promise<PinnedResponse> {
  const attempts = Math.min(addresses.length, MAX_CONNECT_ATTEMPTS);
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    const address = addresses[i];
    const agent = createPinnedAgent(address, url.hostname, timeoutMs);
    try {
      const res = await request(url.href, { method, headers, signal, dispatcher: agent });
      return { res, agent, address };
    } catch (error) {
      await agent.destroy().catch(noop);
      lastError = error;
      // Only a failure to connect moves on to the next validated address. No request was sent in that case.
      const code = errorCode(error);
      if (signal.aborted || code === undefined || !CONNECT_FAILURE_CODES.includes(code) || i === attempts - 1) throw error;
    }
  }
  throw lastError;
}

// ---------------------------------------------------------------------------
// Bounded body reading with decompression

type BodyRead = { buffer: Buffer; truncated: boolean };
type WireState = { truncated: boolean; error: unknown };

function parseEncoding(header: string | undefined): "gzip" | "deflate" | "br" | null {
  const tokens = (header ?? "")
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t !== "" && t !== "identity");
  if (tokens.length === 0) return null;
  if (tokens.length > 1) throw new BodyError(`stacked content-encoding is not supported: ${tokens.join(", ").slice(0, 80)}`);
  const token = tokens[0] === "x-gzip" ? "gzip" : tokens[0];
  if (token === "gzip" || token === "deflate" || token === "br") return token;
  throw new BodyError(`unsupported content-encoding: ${token.slice(0, 40)}`);
}

async function* limitWire(body: AsyncIterable<Uint8Array>, cap: number, state: WireState): AsyncGenerator<Buffer> {
  let total = 0;
  try {
    for await (const chunk of body) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (total + buf.length > cap) {
        const room = cap - total;
        if (room > 0) yield buf.subarray(0, room);
        state.truncated = true;
        return;
      }
      total += buf.length;
      yield buf;
    }
  } catch (error) {
    state.error = error;
    throw error;
  }
}

async function* replay(first: Buffer, rest: AsyncGenerator<Buffer>): AsyncGenerator<Buffer> {
  try {
    yield first;
    yield* rest;
  } finally {
    await rest.return(undefined);
  }
}

function makeDecoder(encoding: "gzip" | "deflate" | "br", first: Buffer | undefined): Transform {
  const common = { chunkSize: 16 * 1024 };
  if (encoding === "br") {
    return zlib.createBrotliDecompress({ ...common, flush: zlib.constants.BROTLI_OPERATION_FLUSH, finishFlush: zlib.constants.BROTLI_OPERATION_FLUSH });
  }
  const options = { ...common, flush: zlib.constants.Z_SYNC_FLUSH, finishFlush: zlib.constants.Z_SYNC_FLUSH };
  if (encoding === "gzip") return zlib.createGunzip(options);
  // HTTP "deflate" should be zlib-wrapped, but some servers send a raw deflate stream. Tell them apart by the zlib header.
  const zlibWrapped = first === undefined || first.length < 2 ? true : (first[0] & 0x0f) === 8 && (first[0] * 256 + first[1]) % 31 === 0;
  return zlibWrapped ? zlib.createInflate(options) : zlib.createInflateRaw(options);
}

/**
 * Read at most `maxBytes` of decoded body. Wire bytes and decoded bytes are
 * both capped, and decoding is pull-based with backpressure, so a zip bomb
 * costs at most about `maxBytes` of output work and memory.
 */
async function readBody(body: Readable, contentEncoding: string | undefined, maxBytes: number): Promise<BodyRead> {
  const encoding = parseEncoding(contentEncoding);
  const state: WireState = { truncated: false, error: undefined };
  const wire = limitWire(body, encoding === null ? maxBytes + 1 : maxBytes + WIRE_SLACK_BYTES, state);

  let source: AsyncGenerator<Buffer> = wire;
  let first: Buffer | undefined;
  if (encoding === "deflate") {
    const peeked = await wire.next();
    if (peeked.done) {
      return { buffer: Buffer.alloc(0), truncated: state.truncated };
    }
    first = peeked.value;
    source = replay(first, wire);
  }

  const wireStream = Readable.from(source, { objectMode: false });
  const decoder = encoding === null ? null : makeDecoder(encoding, first);
  let output: Readable;
  if (decoder === null) {
    output = wireStream;
  } else {
    pipeline(wireStream, decoder, noop);
    output = decoder;
  }

  const chunks: Buffer[] = [];
  let total = 0;
  let truncated = false;
  try {
    for await (const chunk of output as AsyncIterable<Buffer>) {
      if (total + chunk.length > maxBytes) {
        const room = maxBytes - total;
        if (room > 0) chunks.push(chunk.subarray(0, room));
        total = maxBytes;
        truncated = true;
        break;
      }
      chunks.push(chunk);
      total += chunk.length;
    }
  } catch (error) {
    // An error that did not come from the network is the decoder rejecting the data.
    if (decoder !== null && error !== state.error && !(error instanceof Error && error.name === "AbortError")) {
      throw new BodyError(`could not decode ${encoding} response body: ${error instanceof Error ? error.message : "invalid data"}`);
    }
    throw error;
  } finally {
    output.destroy();
    wireStream.destroy();
    decoder?.destroy();
    body.destroy();
  }
  return { buffer: Buffer.concat(chunks, total), truncated: truncated || state.truncated };
}

function decodeText(buffer: Buffer, contentType: string): string {
  // A body that is still gzip after HTTP decoding (a .gz file, served with or without
  // Content-Encoding) is binary. Hand it over one latin1 character per byte so the caller can
  // rebuild the exact bytes; UTF-8 decoding would replace invalid bytes and corrupt it.
  if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) return buffer.toString("latin1");
  const declared = /charset\s*=\s*["']?([A-Za-z0-9_.:-]+)/i.exec(contentType)?.[1];
  const sniffed = declared === undefined && /html|xml/i.test(contentType) ? /<meta[^>]+charset\s*=\s*["']?([A-Za-z0-9_.:-]+)/i.exec(buffer.subarray(0, 2048).toString("latin1"))?.[1] : undefined;
  try {
    return new TextDecoder(declared ?? sniffed ?? "utf-8").decode(buffer);
  } catch {
    return new TextDecoder("utf-8").decode(buffer);
  }
}

// ---------------------------------------------------------------------------
// Fetcher

type ValidVerdict = Extract<UrlVerdict, { ok: true }>;
type Exec = { result: SafeFetchResult; challenge?: BotChallengeResult };

type RobotsEntry =
  | { kind: "rules"; parsed: ParsedRobots; evidence: RobotsEvidence }
  | { kind: "absent"; evidence: RobotsEvidence }
  | { kind: "unreachable"; message: string; evidence: RobotsEvidence }
  | { kind: "refused"; message: string; status?: number; evidence: RobotsEvidence };

const VENDOR_LABEL: Readonly<Record<string, string>> = Object.freeze({
  cloudflare: "Cloudflare",
  akamai: "Akamai",
  perimeterx: "PerimeterX/HUMAN",
  datadome: "DataDome",
  imperva: "Imperva/Incapsula",
  sucuri: "Sucuri",
  recaptcha: "reCAPTCHA",
  hcaptcha: "hCaptcha",
  generic: "a captcha or bot",
});

export function createSafeFetcher(options: SafeFetcherTestOptions = {}): SafeFetcherWithRobots {
  const guard: UrlGuard = createUrlGuardInternal({
    resolve: options.resolve,
    ...(options.testOnlyAllowAddresses !== undefined ? { testOnlyAllowAddresses: options.testOnlyAllowAddresses } : {}),
  });
  const limiter = createHostRateLimiter({ now: options.now, sleep: options.sleep });
  const concurrency = createConcurrencyLimiter(options.maxConcurrency ?? 8);
  const defaults = pickDefined<FetchPolicy>(options.defaultPolicy);
  const robotsCache = new Map<string, Promise<RobotsEntry>>();

  // ----- robots ---------------------------------------------------------

  async function loadRobots(verdict: ValidVerdict, policy: FetchPolicy): Promise<RobotsEntry> {
    const robotsUrl = new URL("/robots.txt", verdict.url.href);
    const token = productToken(policy.userAgent);
    const seed: ValidVerdict = { ok: true, url: robotsUrl, addresses: verdict.addresses };
    const robotsPolicy: FetchPolicy = {
      ...policy,
      respectRobots: false,
      method: "GET",
      maxBytes: ROBOTS_MAX_BYTES,
      maxRedirects: ROBOTS_MAX_REDIRECTS,
      acceptContentTypes: [/[\s\S]*/],
      headers: undefined,
    };
    const meta = (status: number | null, present: boolean) => ({ url: robotsUrl.href, status, present, agent: token });
    const exec = await execute(robotsUrl.href, robotsPolicy, seed);
    const r = exec.result;

    if (r.ok) {
      if (r.status >= 200 && r.status < 300) {
        const present = !looksLikeHtmlDocument(r.body.slice(0, 200));
        const parsed = present ? parseRobots(r.body) : emptyRobots();
        const delay = crawlDelayFor(parsed, token);
        if (delay !== undefined) limiter.raiseDelay(verdict.url.hostname, Math.min(delay * 1000, ROBOTS_MAX_DELAY_MS));
        return { kind: "rules", parsed, evidence: describeRobots(parsed, meta(r.status, present)) };
      }
      if (r.status >= 500) {
        return { kind: "unreachable", message: `robots.txt returned HTTP ${r.status}`, evidence: describeRobots(emptyRobots(), meta(r.status, false)) };
      }
      // 3xx without a usable Location and 4xx: RFC 9309 "unavailable", the crawler may proceed.
      return { kind: "absent", evidence: describeRobots(emptyRobots(), meta(r.status, false)) };
    }

    const absentEvidence = describeRobots(emptyRobots(), meta(r.status ?? null, false));
    if (r.reason === "blocked_by_site") {
      if (exec.challenge?.challenged || r.status === 429) return { kind: "refused", message: r.message, status: r.status, evidence: absentEvidence };
      // A plain 401 or 403 on robots.txt is "unavailable" per RFC 9309.
      return { kind: "absent", evidence: absentEvidence };
    }
    return { kind: "unreachable", message: r.message, evidence: absentEvidence };
  }

  function robotsFor(verdict: ValidVerdict, policy: FetchPolicy): Promise<RobotsEntry> {
    const key = verdict.url.origin;
    let entry = robotsCache.get(key);
    if (entry === undefined) {
      entry = loadRobots(verdict, policy).catch(
        (error: unknown): RobotsEntry => ({
          kind: "unreachable",
          message: error instanceof Error ? error.message : "robots.txt could not be loaded",
          evidence: describeRobots(emptyRobots(), { url: new URL("/robots.txt", verdict.url.href).href, status: null, present: false }),
        }),
      );
      robotsCache.set(key, entry);
    }
    return entry;
  }

  // ----- execution ------------------------------------------------------

  async function execute(inputUrl: string, policy: FetchPolicy, seed?: ValidVerdict): Promise<Exec> {
    const startedAt = performance.now();
    const redirects: RedirectHop[] = [];
    const deadline = createDeadline(policy.timeoutMs);
    const token = productToken(policy.userAgent);

    const fail = (reason: FetchFailureReason, message: string, extra: { status?: number; headers?: Record<string, string> } = {}, challenge?: BotChallengeResult): Exec => {
      const failure: FetchFailure = { ok: false, reason, message, url: inputUrl, redirects: [...redirects], ...extra };
      return challenge ? { result: failure, challenge } : { result: failure };
    };

    const blockedBySite = (status: number, headers: Record<string, string>, challenge: BotChallengeResult): Exec => {
      const retryAfter = headers["retry-after"];
      const detail = challenge.challenged
        ? `${VENDOR_LABEL[challenge.vendor ?? "generic"] ?? "bot"} protection (${challenge.signal})`
        : `HTTP ${status} refusal`;
      const suffix = retryAfter !== undefined ? ` Retry-After: ${retryAfter.slice(0, 40)}.` : "";
      return fail("blocked_by_site", `The site refused the request with ${detail} at HTTP ${status}. Not retried and not bypassed.${suffix}`, { status, headers }, challenge);
    };

    try {
      deadline.resume();
      let currentUrl = inputUrl;
      let pendingSeed = seed;
      let firstOrigin: string | undefined;
      let credentialsAllowed = true;
      let lastRedirect: { status: number; headers: Record<string, string> } | undefined;
      const visited = new Set<string>();

      for (;;) {
        const hopNumber = redirects.length;
        const verdict: UrlVerdict = pendingSeed ?? (await raceAbort(guard.check(currentUrl, { allowedPorts: policy.allowedPorts }), deadline.signal));
        pendingSeed = undefined;
        if (!verdict.ok) {
          const where = hopNumber > 0 ? `redirect target ${redactUrl(currentUrl)} rejected: ` : "";
          return fail(verdict.reason, `${where}${verdict.message}`);
        }
        const url = verdict.url;
        if (visited.has(url.href)) return fail("too_many_redirects", `redirect loop detected at ${redactUrl(url.href)}`, lastRedirect ?? {});
        visited.add(url.href);
        firstOrigin ??= url.origin;
        if (url.origin !== firstOrigin) credentialsAllowed = false;

        // robots.txt, checked for every hop except robots.txt itself.
        if (policy.respectRobots && url.pathname !== "/robots.txt") {
          deadline.pause();
          const entry = await robotsFor(verdict, policy);
          deadline.resume();
          const robotsUrl = new URL("/robots.txt", url.href).href;
          if (entry.kind === "refused") return fail("blocked_by_site", `robots.txt at ${redactUrl(robotsUrl)} was refused by the site: ${entry.message}`, entry.status !== undefined ? { status: entry.status } : {});
          if (entry.kind === "unreachable") {
            return fail("blocked_by_robots", `robots.txt at ${redactUrl(robotsUrl)} could not be retrieved (${entry.message}); treating the whole site as disallowed for this run`);
          }
          if (entry.kind === "rules" && !isAllowed(entry.parsed, url.pathname + url.search, token)) {
            return fail("blocked_by_robots", `robots.txt at ${redactUrl(robotsUrl)} disallows ${redactUrl(url.href)} for ${token}`);
          }
        }

        // Per-host spacing. The timeout clock does not run while we wait on purpose.
        deadline.pause();
        await limiter.acquire(url.hostname, policy.minDelayMs);
        deadline.resume();

        const requestHeaders: Record<string, string> = {
          "user-agent": policy.userAgent,
          accept: DEFAULT_ACCEPT,
          "accept-encoding": "gzip, deflate, br",
          "accept-language": "en-US,en;q=0.9",
        };
        for (const [name, value] of Object.entries(policy.headers ?? {})) {
          const lower = name.toLowerCase();
          if (FORBIDDEN_REQUEST_HEADERS.includes(lower)) continue;
          if (!credentialsAllowed && CREDENTIAL_HEADERS.includes(lower)) continue;
          requestHeaders[lower] = value;
        }

        const hopStarted = performance.now();
        let pinned: PinnedResponse | undefined;
        try {
          pinned = await requestPinned(url, verdict.addresses, policy.method, requestHeaders, policy.timeoutMs, deadline.signal);
          const { res, address } = pinned;
          const ttfbMs = performance.now() - hopStarted;
          const status = res.statusCode;
          const headers = flattenHeaders(res.headers);

          // Redirects are followed by hand so every hop goes through the full guard again.
          if (REDIRECT_STATUSES.includes(status) && headers.location !== undefined) {
            res.body.destroy();
            lastRedirect = { status, headers };
            if (redirects.length >= policy.maxRedirects) {
              return fail("too_many_redirects", `more than ${policy.maxRedirects} redirects, stopped at ${redactUrl(url.href)}`, lastRedirect);
            }
            let next: URL;
            try {
              next = new URL(headers.location, url.href);
            } catch {
              return fail("network_error", `redirect from ${redactUrl(url.href)} has an invalid Location header`, lastRedirect);
            }
            next.hash = "";
            redirects.push({ url: url.href, status });
            if (visited.has(next.href)) return fail("too_many_redirects", `redirect loop detected at ${redactUrl(next.href)}`, lastRedirect);
            currentUrl = next.href;
            continue;
          }

          const contentType = headers["content-type"] ?? "";
          const bodyless = policy.method === "HEAD" || status === 204 || status === 205 || status === 304 || headers["content-length"] === "0";
          let read: BodyRead = { buffer: Buffer.alloc(0), truncated: false };
          let text = "";

          if (!bodyless) {
            if (!policy.acceptContentTypes.some((re) => re.test(contentType))) {
              res.body.destroy();
              const early = detectBotChallenge({ status, headers, bodySnippet: "" });
              if (early.challenged || status === 401 || status === 403 || status === 429) return blockedBySite(status, headers, early);
              return fail("bad_content_type", `content-type ${contentType === "" ? "(missing)" : contentType.slice(0, 100)} is not accepted`, { status, headers });
            }
            read = await readBody(res.body, headers["content-encoding"], policy.maxBytes);
            text = decodeText(read.buffer, contentType);
          } else {
            res.body.destroy();
          }

          const challenge = detectBotChallenge({ status, headers, bodySnippet: text.slice(0, BODY_SNIPPET_CHARS), bodyBytes: read.buffer.length });
          if (challenge.challenged || status === 401 || status === 403 || status === 429) return blockedBySite(status, headers, challenge);

          const success: FetchSuccess = {
            ok: true,
            url: inputUrl,
            finalUrl: url.href,
            status,
            headers,
            body: text,
            bytes: read.buffer.length,
            truncated: read.truncated,
            redirects: [...redirects],
            ttfbMs,
            totalMs: performance.now() - startedAt,
            remoteIp: address,
          };
          return { result: success };
        } finally {
          if (pinned !== undefined) {
            pinned.res.body.destroy();
            await pinned.agent.destroy().catch(noop);
          }
        }
      }
    } catch (error) {
      if (deadline.expired || (error instanceof Error && error.name === "DeadlineError")) {
        return fail("timeout", `Request timed out after ${policy.timeoutMs} ms`);
      }
      const { reason, message } = describeError(error);
      return fail(reason, message);
    } finally {
      deadline.dispose();
    }
  }

  // ----- public API -----------------------------------------------------

  function userAgentProblem(policy: FetchPolicy, url: string): FetchFailure | null {
    if (policy.userAgent.includes(ROBOTS_PRODUCT_TOKEN)) return null;
    return {
      ok: false,
      reason: "blocked_by_policy",
      message: `the User-Agent must identify as ${ROBOTS_PRODUCT_TOKEN}; spoofing another agent is not allowed`,
      url,
      redirects: [],
    };
  }

  return {
    async fetch(url, overrides) {
      const policy = resolvePolicy(defaults, overrides);
      const problem = userAgentProblem(policy, url);
      if (problem) return problem;
      return concurrency.run(async () => (await execute(url, policy)).result);
    },

    async robots(url, overrides) {
      const policy = resolvePolicy(defaults, overrides);
      const unavailable = (state: RobotsReport["state"], message: string, robotsUrl: string): RobotsReport => ({
        state,
        message,
        evidence: describeRobots(emptyRobots(), { url: robotsUrl, status: null, present: false, agent: productToken(policy.userAgent) }),
      });
      const deadline = createDeadline(policy.timeoutMs);
      let verdict: UrlVerdict;
      try {
        deadline.resume();
        verdict = await raceAbort(guard.check(url, { allowedPorts: policy.allowedPorts }), deadline.signal);
      } catch {
        return unavailable("unreachable", `address lookup for ${redactUrl(url)} did not finish within ${policy.timeoutMs} ms`, redactUrl(url));
      } finally {
        deadline.dispose();
      }
      if (!verdict.ok) return unavailable("refused", verdict.message, redactUrl(url));
      const entry = await robotsFor(verdict, policy);
      switch (entry.kind) {
        case "rules":
          return { state: "rules", evidence: entry.evidence };
        case "absent":
          return { state: "absent", evidence: entry.evidence };
        default:
          return { state: entry.kind, message: entry.message, evidence: entry.evidence };
      }
    },
  };
}
