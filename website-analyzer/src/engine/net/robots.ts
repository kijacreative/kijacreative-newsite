/**
 * robots.txt parsing and matching per RFC 9309.
 *
 * - Group selection: the group whose user-agent token equals ours
 *   (case-insensitive), else the `*` group. Groups naming the same agent are
 *   merged.
 * - Rule precedence: the longest matching pattern wins, Allow wins ties.
 * - Patterns support `*` and a trailing `$`, are case-sensitive, and are
 *   compared after percent-encoding normalisation.
 * - At least the first 500 KiB are parsed, the rest is ignored (an incomplete
 *   last line is dropped).
 *
 * Matching is bounded by a step budget so a hostile robots.txt cannot stall
 * the event loop. If the budget runs out the answer is "disallowed".
 */
import type { RobotsEvidence } from "../core/evidence-kinds";
import { BOT_PRODUCT_TOKEN } from "../brand";

export const ROBOTS_PRODUCT_TOKEN = BOT_PRODUCT_TOKEN;
export const ROBOTS_MAX_BYTES = 500 * 1024;
export const AI_CRAWLER_AGENTS: readonly string[] = Object.freeze(["GPTBot", "Google-Extended", "PerplexityBot", "ClaudeBot", "CCBot"]);

const MAX_RULES = 20_000;
const MAX_SITEMAPS = 100;
const MAX_PATTERN_LENGTH = 4096;
const MATCH_STEP_BUDGET = 2_000_000;

export type RobotsRule = { allow: boolean; pattern: string };
export type RobotsGroup = { agents: string[]; rules: RobotsRule[]; crawlDelay?: number };
export type ParsedRobots = {
  groups: RobotsGroup[];
  sitemaps: string[];
  /** Size of the input as received. */
  bytes: number;
  /** True when the input exceeded the parse limit and the tail was ignored. */
  truncated: boolean;
};

/** Lower-case the agent and keep the leading token characters, so "Bot/1.0 (+url)" becomes "bot". */
export function normalizeAgentToken(value: string): string {
  const lower = value.trim().toLowerCase();
  if (lower === "*") return "*";
  const match = /^[a-z0-9_.-]+/.exec(lower);
  return match ? match[0] : "";
}

const UNRESERVED = /^[A-Za-z0-9\-._~]$/;

/** Percent-encoding normalisation shared by patterns and request paths. */
function canonicalizePath(input: string): string {
  let out = "";
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === "%") {
      const hex = input.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        const byte = parseInt(hex, 16);
        const decoded = String.fromCharCode(byte);
        out += byte < 0x80 && UNRESERVED.test(decoded) ? decoded : `%${hex.toUpperCase()}`;
        i += 3;
        continue;
      }
      out += "%";
      i += 1;
      continue;
    }
    const codePoint = input.codePointAt(i) ?? 0;
    if (codePoint < 0x80) {
      out += ch;
      i += 1;
    } else {
      for (const byte of Buffer.from(String.fromCodePoint(codePoint), "utf8")) {
        out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
      }
      i += codePoint > 0xffff ? 2 : 1;
    }
  }
  return out;
}

export function parseRobots(input: string | Uint8Array, options: { maxBytes?: number } = {}): ParsedRobots {
  const maxBytes = options.maxBytes ?? ROBOTS_MAX_BYTES;
  const raw: Uint8Array = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  const bytes = raw.byteLength;
  const truncated = bytes > maxBytes;
  const view = truncated ? raw.subarray(0, maxBytes) : raw;

  // TextDecoder strips a leading BOM by default.
  let text = new TextDecoder("utf-8", { fatal: false }).decode(view);
  if (truncated) {
    const next = raw[maxBytes];
    const cutAtLineEnd = next === 0x0a || next === 0x0d;
    if (!cutAtLineEnd) {
      const cut = Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r"));
      text = cut >= 0 ? text.slice(0, cut) : "";
    }
  }

  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  let ruleCount = 0;

  for (const rawLine of text.split(/\r\n|\n|\r/)) {
    const hash = rawLine.indexOf("#");
    const line = (hash === -1 ? rawLine : rawLine.slice(0, hash)).trim();
    if (line === "") continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === "user-agent") {
      if (current === null || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(normalizeAgentToken(value));
      lastWasAgent = true;
    } else if (key === "allow" || key === "disallow") {
      if (current === null) continue;
      lastWasAgent = false;
      if (value === "") continue; // an empty Disallow means nothing is disallowed
      const pattern = canonicalizePath(value);
      if (!(pattern.startsWith("/") || pattern.startsWith("*"))) continue;
      if (pattern.length > MAX_PATTERN_LENGTH || ruleCount >= MAX_RULES) continue;
      current.rules.push({ allow: key === "allow", pattern });
      ruleCount += 1;
    } else if (key === "crawl-delay") {
      if (current === null) continue;
      lastWasAgent = false;
      if (/^[0-9]+(\.[0-9]+)?$/.test(value)) {
        const seconds = Number(value);
        if (Number.isFinite(seconds)) current.crawlDelay = Math.max(current.crawlDelay ?? 0, seconds);
      }
    } else if (key === "sitemap") {
      if (sitemaps.length >= MAX_SITEMAPS) continue;
      try {
        const url = new URL(value);
        if ((url.protocol === "http:" || url.protocol === "https:") && !sitemaps.includes(url.href)) sitemaps.push(url.href);
      } catch {
        // not an absolute URL: ignore
      }
    }
  }

  return { groups, sitemaps, bytes, truncated };
}

function matchingGroups(robots: ParsedRobots, agent: string): RobotsGroup[] {
  const token = normalizeAgentToken(agent);
  if (token !== "*" && token !== "") {
    const exact = robots.groups.filter((g) => g.agents.includes(token));
    if (exact.length > 0) return exact;
  }
  return robots.groups.filter((g) => g.agents.includes("*"));
}

type Budget = { remaining: number; exhausted: boolean };

function patternMatches(pattern: string, path: string, budget: Budget): boolean {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  if (!body.includes("*")) return anchored ? path === body : path.startsWith(body);

  // Positions in `path` reachable so far. After a `*` every index from `lo` on is reachable.
  let open = false;
  let lo = 0;
  let list: number[] = [0];
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "*") {
      if (i === body.length - 1) return true;
      lo = open ? lo : list[0];
      open = true;
      continue;
    }
    const next: number[] = [];
    if (open) {
      budget.remaining -= path.length - lo + 1;
      for (let p = lo; p < path.length; p++) if (path[p] === ch) next.push(p + 1);
    } else {
      budget.remaining -= list.length + 1;
      for (const p of list) if (p < path.length && path[p] === ch) next.push(p + 1);
    }
    if (budget.remaining < 0) {
      budget.exhausted = true;
      return false;
    }
    open = false;
    list = next;
    if (list.length === 0) return false;
  }
  if (open) return true;
  return anchored ? list[list.length - 1] === path.length : true;
}

/** Accepts a path (`/a?b=1`) or an absolute http(s) URL. */
function requestTarget(input: string): string {
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(input)) {
    try {
      const url = new URL(input);
      return url.pathname + url.search;
    } catch {
      return "/";
    }
  }
  return input.startsWith("/") ? input : `/${input}`;
}

/**
 * Whether `agent` may fetch `pathOrUrl`. `agent` may be a bare product token
 * or a full User-Agent string. Pass "*" to evaluate only the wildcard group.
 */
export function isAllowed(robots: ParsedRobots, pathOrUrl: string, agent: string = ROBOTS_PRODUCT_TOKEN): boolean {
  const path = canonicalizePath(requestTarget(pathOrUrl));
  const budget: Budget = { remaining: MATCH_STEP_BUDGET, exhausted: false };
  let best: RobotsRule | null = null;
  for (const group of matchingGroups(robots, agent)) {
    for (const rule of group.rules) {
      if (best !== null && rule.pattern.length < best.pattern.length) continue;
      if (!patternMatches(rule.pattern, path, budget)) {
        if (budget.exhausted) return false;
        continue;
      }
      if (best === null || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow && !best.allow)) {
        best = rule;
      }
    }
  }
  return best === null || best.allow;
}

/** Crawl-delay in seconds that applies to `agent`, if any. */
export function crawlDelayFor(robots: ParsedRobots, agent: string = ROBOTS_PRODUCT_TOKEN): number | undefined {
  let delay: number | undefined;
  for (const group of matchingGroups(robots, agent)) {
    if (group.crawlDelay !== undefined) delay = Math.max(delay ?? 0, group.crawlDelay);
  }
  return delay;
}

/** A soft-404 style HTML page served at /robots.txt is not a robots file. */
export const looksLikeHtmlDocument = (text: string): boolean => /^\s*<(?:!doctype\s+html|html|head|body|\?xml)/i.test(text.slice(0, 200));

/**
 * The robots facts needed for RobotsEvidence. `body` is the robots.txt body
 * when one was received (any status). Only a 2xx response that is not an HTML
 * page counts as `present`; 4xx, 5xx and failures leave the file absent.
 */
export function robotsFacts(input: { url: string; status: number | null; body?: string | Uint8Array | null; agent?: string }): RobotsEvidence {
  const agent = input.agent ?? ROBOTS_PRODUCT_TOKEN;
  const ok = input.status !== null && input.status >= 200 && input.status < 300;
  let parsed = emptyRobots();
  let present = false;
  if (ok && input.body !== undefined && input.body !== null) {
    const text = typeof input.body === "string" ? input.body : new TextDecoder("utf-8", { fatal: false }).decode(input.body.subarray(0, 512));
    if (!looksLikeHtmlDocument(text)) {
      present = true;
      parsed = parseRobots(input.body);
    }
  }
  return describeRobots(parsed, { url: input.url, status: input.status, present, agent });
}

/** Build RobotsEvidence from an already parsed file. */
export function describeRobots(parsed: ParsedRobots, meta: { url: string; status: number | null; present: boolean; agent?: string }): RobotsEvidence {
  const agent = meta.agent ?? ROBOTS_PRODUCT_TOKEN;
  const named = new Set<string>();
  for (const group of parsed.groups) for (const a of group.agents) if (a !== "" && a !== "*") named.add(a);

  const allowsAllCrawlersOnHome = isAllowed(parsed, "/", "*") && [...named].every((a) => isAllowed(parsed, "/", a));
  const disallowedAllForStar = !isAllowed(parsed, "/", "*") && !isAllowed(parsed, "/kija-probe/page", "*");
  const crawlDelaySeconds = crawlDelayFor(parsed, agent);

  return {
    url: meta.url,
    status: meta.status,
    present: meta.present,
    allowsAllCrawlersOnHome,
    blocksOurBot: !isAllowed(parsed, "/", agent),
    disallowedAllForStar,
    sitemapUrls: [...parsed.sitemaps],
    ...(crawlDelaySeconds !== undefined ? { crawlDelaySeconds } : {}),
    aiCrawlerRules: AI_CRAWLER_AGENTS.map((name) => ({ agent: name, blocked: !isAllowed(parsed, "/", name) })),
    rawBytes: meta.present ? parsed.bytes : 0,
  };
}

/** An empty robots file: everything allowed. */
export function emptyRobots(): ParsedRobots {
  return { groups: [], sitemaps: [], bytes: 0, truncated: false };
}
