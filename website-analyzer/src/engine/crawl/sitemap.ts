/**
 * robots.txt and sitemap readers, plus the small shared fetch helpers.
 *
 * Both readers talk to the network only through the injected SafeFetcher. XML is
 * read with a tiny tag scanner: there is no DTD processing, no entity expansion
 * and no external resource loading, so entity bombs and XXE have nothing to
 * work with. A document that declares a DOCTYPE or ENTITY is refused outright.
 * Missing or invalid files are recorded as such; nothing is ever fabricated.
 */
import { gunzipSync } from "node:zlib";
import type { PageType, RobotsEvidence, SitemapEvidence } from "../core/evidence-kinds";
import type { FetchFailure, FetchPolicy, FetchSuccess, SafeFetcher, SafeFetchResult } from "../net/types";
import { hostKey, normalizeCrawlUrl, parseHttpUrl, predictPageTypeFromUrl } from "./page-type";

/* ------------------------------ clock + fetch ------------------------------ */

/** Injected clock: a fixed Date or ISO string, or a function returning one. */
export type Now = Date | string | number | (() => Date | string | number);

export function resolveNow(now: Now): Date {
  const v = typeof now === "function" ? now() : now;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? new Date(0) : d;
}

/** The fetcher contract says it never throws; a misbehaving one must still not crash a crawl. */
export async function safeFetch(fetcher: SafeFetcher, url: string, policy?: Partial<FetchPolicy>): Promise<SafeFetchResult> {
  try {
    return await fetcher.fetch(url, policy);
  } catch (e) {
    const failure: FetchFailure = { ok: false, reason: "network_error", message: e instanceof Error ? e.message : "fetch threw", url, redirects: [] };
    return failure;
  }
}

/* --------------------------------- robots --------------------------------- */

type RobotsRule = { allow: boolean; path: string };
type RobotsGroup = { agents: string[]; rules: RobotsRule[]; crawlDelay?: number };

export type ParsedRobots = { groups: RobotsGroup[]; sitemaps: string[] };

export function parseRobots(body: string): ParsedRobots {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const field = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (field === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (field === "sitemap") {
      if (/^https?:\/\//i.test(value)) sitemaps.push(value);
    } else if (current && (field === "allow" || field === "disallow")) {
      current.rules.push({ allow: field === "allow", path: value });
    } else if (current && field === "crawl-delay") {
      const n = Number.parseFloat(value);
      if (Number.isFinite(n) && n >= 0) current.crawlDelay = n;
    }
  }
  return { groups, sitemaps: Array.from(new Set(sitemaps)).slice(0, 20) };
}

const MAX_ROBOTS_RULES_PER_GROUP = 1000;
const MAX_ROBOTS_PATTERN_CHARS = 512;
const MAX_ROBOTS_PATH_CHARS = 1024;

/**
 * robots.txt pattern match: `*` is any run of characters, a trailing `$` anchors
 * the end, otherwise the pattern is a prefix. Iterative with a single backtrack
 * point, so a hostile pattern such as "/*a*a*a*a*b" cannot cause catastrophic
 * backtracking the way a generated regular expression could.
 */
function robotsPatternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const pat = (anchored ? pattern.slice(0, -1) : pattern).slice(0, MAX_ROBOTS_PATTERN_CHARS) + (anchored ? "" : "*");
  const str = path.slice(0, MAX_ROBOTS_PATH_CHARS);
  let p = 0;
  let s = 0;
  let star = -1;
  let mark = 0;
  while (s < str.length) {
    if (p < pat.length && pat[p] === "*") {
      star = p;
      mark = s;
      p += 1;
    } else if (p < pat.length && pat[p] === str[s]) {
      p += 1;
      s += 1;
    } else if (star >= 0) {
      p = star + 1;
      mark += 1;
      s = mark;
    } else {
      return false;
    }
  }
  while (p < pat.length && pat[p] === "*") p += 1;
  return p === pat.length;
}

/** Merge every group that names the most specific matching agent; fall back to "*". */
function groupFor(groups: RobotsGroup[], token: string): RobotsGroup | undefined {
  const t = token.toLowerCase();
  const named = t === "*" ? [] : groups.filter((g) => g.agents.includes(t));
  const picked = named.length ? named : groups.filter((g) => g.agents.includes("*"));
  if (!picked.length) return undefined;
  const delays = picked.map((g) => g.crawlDelay).filter((d): d is number => d !== undefined);
  return { agents: picked.flatMap((g) => g.agents), rules: picked.flatMap((g) => g.rules), crawlDelay: delays.length ? delays[0] : undefined };
}

function groupAllows(group: RobotsGroup | undefined, path: string): boolean {
  if (!group) return true;
  let best: { len: number; allow: boolean } | null = null;
  for (const r of group.rules.slice(0, MAX_ROBOTS_RULES_PER_GROUP)) {
    if (!r.path) continue; // an empty Disallow allows everything
    if (!robotsPatternMatches(r.path, path)) continue;
    if (!best || r.path.length > best.len || (r.path.length === best.len && r.allow)) best = { len: r.path.length, allow: r.allow };
  }
  return best ? best.allow : true;
}

const AI_AGENTS = ["GPTBot", "Google-Extended", "PerplexityBot", "ClaudeBot", "CCBot"];

export function productToken(userAgent: string): string {
  return /^([A-Za-z0-9_-]+)/.exec(userAgent.trim())?.[1] ?? userAgent;
}

export type RobotsReading = { evidence: RobotsEvidence; /** True when our bot may fetch this path (path plus query). */ allows: (path: string) => boolean };

export function analyseRobots(url: string, status: number | null, body: string | null, userAgent: string): RobotsReading {
  const text = body ?? "";
  const looksLikeHtml = /^\s*(?:<!doctype html|<html|<head|<body)/i.test(text);
  const present = status !== null && status >= 200 && status < 300 && !looksLikeHtml;
  const parsed = present ? parseRobots(text) : { groups: [], sitemaps: [] };
  const ours = groupFor(parsed.groups, productToken(userAgent));
  const star = groupFor(parsed.groups, "*");
  const starGroup = parsed.groups.some((g) => g.agents.includes("*")) ? star : undefined;
  const evidence: RobotsEvidence = {
    url,
    status,
    present,
    allowsAllCrawlersOnHome: parsed.groups.every((g) => groupAllows(g, "/")),
    blocksOurBot: !groupAllows(ours, "/"),
    disallowedAllForStar: !!starGroup && !groupAllows(starGroup, "/") && !groupAllows(starGroup, "/any-page-path"),
    sitemapUrls: parsed.sitemaps,
    aiCrawlerRules: AI_AGENTS.map((agent) => ({ agent, blocked: !groupAllows(groupFor(parsed.groups, agent), "/") })),
    rawBytes: present ? Buffer.byteLength(text, "utf8") : 0,
  };
  const delay = ours?.crawlDelay ?? star?.crawlDelay;
  if (delay !== undefined) evidence.crawlDelaySeconds = delay;
  return { evidence, allows: (path) => groupAllows(ours, path) };
}

export function buildRobotsEvidence(url: string, status: number | null, body: string | null, userAgent: string): RobotsEvidence {
  return analyseRobots(url, status, body, userAgent).evidence;
}

export async function readRobots(opts: { fetcher: SafeFetcher; origin: string; userAgent: string; policy?: Partial<FetchPolicy> }): Promise<RobotsReading> {
  const url = `${opts.origin.replace(/\/$/, "")}/robots.txt`;
  const res = await safeFetch(opts.fetcher, url, { ...opts.policy, respectRobots: false, maxBytes: 500_000, acceptContentTypes: [/./], method: "GET" });
  if (res.ok) return analyseRobots(url, res.status, res.body, opts.userAgent);
  return analyseRobots(url, res.status ?? null, null, opts.userAgent);
}

/* --------------------------------- sitemaps --------------------------------- */

const MAX_UNGZIP_BYTES = 20 * 1024 * 1024;
const SAMPLE_SIZE = 50;
const MAX_SITEMAP_DEPTH = 3;

type SitemapEntry = { url: string; lastmod?: string };

/** Linear CDATA unwrap (a lazy regex would go quadratic on thousands of unclosed openers). */
function unwrapCdata(s: string): string {
  let out = "";
  let i = 0;
  for (;;) {
    const a = s.indexOf("<![CDATA[", i);
    if (a < 0) return out + s.slice(i);
    const b = s.indexOf("]]>", a + 9);
    if (b < 0) return out + s.slice(i);
    out += s.slice(i, a) + s.slice(a + 9, b);
    i = b + 3;
  }
}

function decodeXmlText(s: string): string {
  return unwrapCdata(s)
    .replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/g, (_m, e: string) => {
      if (e === "amp") return "&";
      if (e === "lt") return "<";
      if (e === "gt") return ">";
      if (e === "quot") return '"';
      if (e === "apos") return "'";
      const cp = e[1] === "x" ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
      return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : "";
    })
    .trim();
}

type ParsedSitemap = { kind: "index" | "urlset"; entries: SitemapEntry[] } | { kind: "invalid"; error: string };

const MAX_LOC_CHARS = 2048;
const MAX_LASTMOD_CHARS = 64;
const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");

/** Text of the first <prefix:name>...</prefix:name> child, or undefined. One forward scan per call, no regex retries. */
function childText(inner: string, prefix: string, name: string, maxLen: number): string | undefined {
  const open = new RegExp(`<${escapeRe(prefix)}${name}\\s*>`, "i").exec(inner);
  if (!open) return undefined;
  const start = open.index + open[0].length;
  const closeRe = new RegExp(`</${escapeRe(prefix)}${name}\\s*>`, "gi");
  closeRe.lastIndex = start;
  const close = closeRe.exec(inner);
  if (!close || close.index - start > maxLen) return undefined;
  return decodeXmlText(inner.slice(start, close.index));
}

export function parseSitemapXml(xml: string, maxEntries: number): ParsedSitemap {
  if (/<!doctype|<!entity/i.test(xml)) return { kind: "invalid", error: "refused: DTD or entity declarations are not allowed" };
  const head = xml.slice(0, 20_000);
  const isIndex = /<(?:[\w.-]+:)?sitemapindex[\s>]/i.test(head);
  const isUrlset = /<(?:[\w.-]+:)?urlset[\s>]/i.test(head);
  if (!isIndex && !isUrlset) return { kind: "invalid", error: "not a sitemap: no urlset or sitemapindex root element" };
  const tag = isIndex ? "sitemap" : "url";
  // Opening and closing tags are located separately so a hostile file full of unclosed
  // <url> tags costs one forward scan, not one scan per tag.
  const openRe = new RegExp(`<(?:([\\w.-]+):)?${tag}(?=[\\s>])[^<>]*>`, "gi");
  const closeRe = new RegExp(`</(?:[\\w.-]+:)?${tag}\\s*>`, "gi");
  const entries: SitemapEntry[] = [];
  let m: RegExpExecArray | null;
  while (entries.length < maxEntries && (m = openRe.exec(xml)) !== null) {
    const prefix = m[1] ? `${m[1]}:` : "";
    const bodyStart = openRe.lastIndex;
    closeRe.lastIndex = bodyStart;
    const close = closeRe.exec(xml);
    if (!close) break;
    const inner = xml.slice(bodyStart, close.index);
    openRe.lastIndex = close.index + close[0].length;
    const loc = childText(inner, prefix, "loc", MAX_LOC_CHARS);
    if (!loc) continue;
    const entry: SitemapEntry = { url: loc };
    const lm = childText(inner, prefix, "lastmod", MAX_LASTMOD_CHARS);
    if (lm) entry.lastmod = lm;
    entries.push(entry);
  }
  // A file that yields nothing and never closes its root is cut off or broken, not an empty sitemap.
  if (!entries.length) {
    const rootClose = new RegExp(`</(?:[\\w.-]+:)?${isIndex ? "sitemapindex" : "urlset"}\\s*>`, "i");
    if (!rootClose.test(xml.slice(-2000))) return { kind: "invalid", error: "malformed XML: the root element is never closed and no entries could be read" };
  }
  return { kind: isIndex ? "index" : "urlset", entries };
}

function decodeSitemapBody(res: FetchSuccess, url: string): { text: string } | { error: string } {
  // A binary body is expected as a latin1 string (one char per byte); gzip magic is 0x1f 0x8b.
  const isGzip = res.body.charCodeAt(0) === 0x1f && res.body.charCodeAt(1) === 0x8b;
  if (res.body.charCodeAt(0) === 0x1f && res.body.charCodeAt(1) === 0xfffd) return { error: "gzip body was corrupted by text decoding" };
  if (isGzip) {
    const bytes = Buffer.from(res.body, "latin1");
    try {
      return { text: gunzipSync(bytes, { maxOutputLength: MAX_UNGZIP_BYTES }).toString("utf8") };
    } catch (e) {
      const code = e instanceof Error ? (e as Error & { code?: string }).code : undefined;
      if (code === "ERR_BUFFER_TOO_LARGE" || (e instanceof RangeError && /larger than|too large/i.test(e.message))) return { error: "refused: decompressed size exceeds the 20 MB cap" };
      return { error: "gzip data could not be decoded" };
    }
  }
  // Served with Content-Encoding: gzip, a .gz file arrives already decompressed by the fetcher.
  if (/gzip/i.test(res.headers["content-encoding"] ?? "")) return { text: res.body };
  if (/\.gz(?:$|\?)/i.test(url) || /gzip/i.test(res.headers["content-type"] ?? "")) return { error: "expected gzip data but the body is not gzip (a binary body may have been decoded as text)" };
  return { text: res.body };
}

/** Evenly spaced sample, so it represents every part of a large sitemap. */
function spreadSample(urls: string[], size: number): string[] {
  if (urls.length <= size) return urls.slice();
  const out: string[] = [];
  for (let i = 0; i < size; i++) out.push(urls[Math.floor((i * urls.length) / size)]);
  return out;
}

export type ReadSitemapsOptions = {
  fetcher: SafeFetcher;
  origin: string;
  robotsSitemapUrls: string[];
  maxFiles?: number;
  maxUrls?: number;
  now?: Now;
  policy?: Partial<FetchPolicy>;
};

export async function readSitemaps(opts: ReadSitemapsOptions): Promise<{ evidence: SitemapEvidence; urls: SitemapEntry[] }> {
  const { fetcher, origin, maxFiles = 5, maxUrls = 5000 } = opts;
  const nowMs = opts.now === undefined ? Number.POSITIVE_INFINITY : resolveNow(opts.now).getTime() + 24 * 3600 * 1000;
  const originBase = origin.replace(/\/$/, "");
  const originHost = hostKey(parseHttpUrl(origin)?.hostname ?? "");
  let requests = 0;
  const perFileCap = Math.max(1, Math.floor(maxUrls / 2));
  const policy: Partial<FetchPolicy> = { ...opts.policy, maxBytes: Math.max(opts.policy?.maxBytes ?? 0, 12_000_000), acceptContentTypes: [/./], method: "GET" };

  const discovered: SitemapEvidence["discovered"] = [];
  const fetched: SitemapEvidence["fetched"] = [];
  const seenFiles = new Set<string>();
  const urlKeys = new Set<string>();
  const urls: SitemapEntry[] = [];
  let withLastmod = 0;
  let anyValid = false;

  const addDiscovered = (url: string, source: "robots" | "default") => {
    const key = normalizeCrawlUrl(url) ?? url;
    if (!discovered.some((d) => (normalizeCrawlUrl(d.url) ?? d.url) === key)) discovered.push({ url, source });
  };

  async function processQueue(queue: Array<{ url: string; depth: number }>): Promise<void> {
    while (queue.length && requests < maxFiles) {
      const next = queue.shift() as { url: string; depth: number };
      const key = normalizeCrawlUrl(next.url) ?? next.url;
      if (seenFiles.has(key)) continue;
      seenFiles.add(key);
      const parsedUrl = parseHttpUrl(next.url);
      if (!parsedUrl || hostKey(parsedUrl.hostname) !== originHost) {
        fetched.push({ url: next.url, status: 0, urlCount: 0, isIndex: false, valid: false, error: "ignored: not on the same host as the site" });
        continue;
      }
      requests += 1;
      const res = await safeFetch(fetcher, next.url, policy);
      if (!res.ok) {
        fetched.push({ url: next.url, status: res.status ?? 0, urlCount: 0, isIndex: false, valid: false, error: res.reason });
        continue;
      }
      if (res.status >= 400) {
        fetched.push({ url: next.url, status: res.status, urlCount: 0, isIndex: false, valid: false, error: `HTTP ${res.status}` });
        continue;
      }
      const decoded = decodeSitemapBody(res, next.url);
      if ("error" in decoded) {
        fetched.push({ url: next.url, status: res.status, urlCount: 0, isIndex: false, valid: false, error: decoded.error });
        continue;
      }
      // Files reached through an index share the budget; a lone top-level file may use all of it.
      const fileCap = next.depth > 0 ? perFileCap : maxUrls;
      const parsed = parseSitemapXml(decoded.text, Math.max(fileCap, 1000) + 1000);
      if (parsed.kind === "invalid") {
        fetched.push({ url: next.url, status: res.status, urlCount: 0, isIndex: false, valid: false, error: parsed.error });
        continue;
      }
      anyValid = true;
      if (parsed.kind === "index") {
        const children = parsed.entries.map((e) => e.url).filter((u) => !!parseHttpUrl(u));
        const entry: SitemapEvidence["fetched"][number] = { url: next.url, status: res.status, urlCount: children.length, isIndex: true, valid: true };
        if (res.truncated) entry.error = "truncated at the fetch size limit";
        fetched.push(entry);
        if (next.depth < MAX_SITEMAP_DEPTH) for (const c of children) queue.push({ url: c, depth: next.depth + 1 });
        continue;
      }
      let accepted = 0;
      for (const e of parsed.entries) {
        if (urls.length >= maxUrls || accepted >= fileCap) break;
        const u = parseHttpUrl(e.url);
        if (!u || hostKey(u.hostname) !== originHost) continue;
        u.hash = "";
        const k = normalizeCrawlUrl(u.toString());
        if (!k || urlKeys.has(k)) continue;
        urlKeys.add(k);
        const out: SitemapEntry = { url: u.toString() };
        if (e.lastmod) {
          const t = Date.parse(e.lastmod);
          if (Number.isFinite(t) && t <= nowMs) {
            out.lastmod = e.lastmod;
            withLastmod += 1;
          }
        }
        urls.push(out);
        accepted += 1;
      }
      const entry: SitemapEvidence["fetched"][number] = { url: next.url, status: res.status, urlCount: accepted, isIndex: false, valid: true };
      if (res.truncated) entry.error = "truncated at the fetch size limit";
      fetched.push(entry);
    }
  }

  for (const u of opts.robotsSitemapUrls) addDiscovered(u, "robots");
  await processQueue(opts.robotsSitemapUrls.map((url) => ({ url, depth: 0 })));
  if (!anyValid) {
    for (const path of ["/sitemap.xml", "/sitemap_index.xml"]) {
      if (anyValid || requests >= maxFiles) break;
      const url = `${originBase}${path}`;
      if (seenFiles.has(normalizeCrawlUrl(url) ?? url)) continue;
      addDiscovered(url, "default");
      await processQueue([{ url, depth: 0 }]);
    }
  }

  const urlsByType: Partial<Record<PageType, number>> = {};
  for (const e of urls) {
    const t = predictPageTypeFromUrl(e.url);
    urlsByType[t] = (urlsByType[t] ?? 0) + 1;
  }
  const evidence: SitemapEvidence = {
    discovered,
    fetched,
    totalUrls: urls.length,
    urlsByType,
    sample: spreadSample(urls.map((e) => e.url), SAMPLE_SIZE),
    lastmodCoverage: urls.length ? withLastmod / urls.length : 0,
    // Verification needs page fetches; the crawler fills these in from pages it actually fetched.
    listsNoindexOrRedirecting: 0,
    verifiedSampleSize: 0,
  };
  return { evidence, urls };
}
