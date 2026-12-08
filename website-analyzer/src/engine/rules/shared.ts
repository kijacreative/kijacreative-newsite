/**
 * Helpers shared by the SEO, technical and authority rule files only.
 *
 * Everything here is pure: no clock, no randomness, no network. Names are kept
 * specific on purpose so this module can sit next to other rule files without
 * clashing. It is not part of the public rule API and is not re-exported.
 */
import { EK, type Evidence, type PageSignals, type PageType } from "../core/evidence-kinds";
import type { Provenance } from "../core/provenance";
import { clamp01, confidenceFromProvenance, linear } from "../scoring/helpers";
import type { RuleContext, RuleOutcome } from "../scoring/types";

export type PageEv = Evidence<typeof EK.PAGE>;
export type ScoredOutcome = Extract<RuleOutcome, { status: "scored" }>;

/** Reports list at most this many failing URLs per rule. */
export const AFFECTED_URL_CAP = 20;
/** Upper bound on evidence ids recorded per outcome. Non-live records are always kept first. */
const EVIDENCE_ID_LIMIT = 80;

/* ------------------------------ outcome builders ------------------------------ */

export const buildUnavailable = (reason: string): RuleOutcome => ({ status: "unavailable", reason });
export const buildNotApplicable = (reason: string): RuleOutcome => ({ status: "not_applicable", reason });

/** Unique URLs in first-seen order, capped. */
export function capUrlList(urls: Iterable<string>, cap = AFFECTED_URL_CAP): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const u of urls) {
    if (!u || seen.has(u)) continue;
    seen.add(u);
    out.push(u);
    if (out.length >= cap) break;
  }
  return out;
}

/**
 * Evidence ids for provenance. Records that are not live (demo, manual, estimate, cached) are listed
 * first so a cap can never hide a demo record from the engine's demo detection.
 */
export function pickEvidenceIds(evs: ReadonlyArray<{ id: string; provenance: Provenance }>, limit = EVIDENCE_ID_LIMIT): string[] {
  const unique = new Map<string, { id: string; provenance: Provenance }>();
  for (const e of evs) if (!unique.has(e.id)) unique.set(e.id, e);
  const all = [...unique.values()];
  const nonLive = all.filter((e) => e.provenance.mode !== "live");
  const live = all.filter((e) => e.provenance.mode === "live");
  return [...nonLive, ...live].slice(0, limit).map((e) => e.id);
}

/** Lowest provenance confidence across the records, optionally capped. */
export function confidenceOfEvidence(evs: ReadonlyArray<{ provenance: Provenance }>, cap = 1): number {
  return Math.min(cap, confidenceFromProvenance(...evs.map((e) => e.provenance)));
}

export function buildScored(a: {
  score: number;
  measured: ScoredOutcome["measured"];
  label: string;
  evidence: ReadonlyArray<{ id: string; provenance: Provenance }>;
  urls?: Iterable<string>;
  conditions?: string;
  confidenceCap?: number;
}): ScoredOutcome {
  return {
    status: "scored",
    score: clamp01(a.score),
    measured: a.measured,
    measuredLabel: a.label,
    evidenceIds: pickEvidenceIds(a.evidence),
    affectedUrls: capUrlList(a.urls ?? []),
    confidence: confidenceOfEvidence(a.evidence, a.confidenceCap ?? 1),
    conditions: a.conditions,
  };
}

/* ------------------------------ page selection ------------------------------ */

/** Pages that exist for the visitor's task rather than to be found in search. */
const UTILITY_PAGE_TYPES: ReadonlySet<PageType> = new Set<PageType>(["cart", "checkout", "search"]);

export type PageSet = { ok: true; pages: PageEv[] } | { ok: false; outcome: RuleOutcome };

/**
 * "all": every fetched page. "content": all except cart, checkout and search.
 * "indexable": content pages that do not carry noindex (a deliberate noindex is not an on-page defect).
 */
export function pageSetFor(ctx: RuleContext, scope: "all" | "content" | "indexable"): PageSet {
  const all = ctx.bundle.pages();
  if (!all.length) return { ok: false, outcome: buildUnavailable("No crawled pages were available, for example because the crawl could not fetch this site.") };
  let pages = all;
  if (scope !== "all") pages = pages.filter((p) => !UTILITY_PAGE_TYPES.has(p.payload.pageType));
  if (scope === "indexable") pages = pages.filter((p) => !p.payload.noindex);
  if (!pages.length) {
    return { ok: false, outcome: buildUnavailable("Every crawled page is a utility page (cart, checkout, search) or is marked noindex, so there is nothing to assess here.") };
  }
  return { ok: true, pages };
}

export type PageScoreItem = { ev: PageEv; score: number; note?: string };
export type PageAggregate = {
  items: PageScoreItem[];
  /** Mean of per-page scores: partial credit counts. */
  mean: number;
  passing: number;
  failing: PageScoreItem[];
  /** Failing page URLs, worst first, capped. */
  urls: string[];
};

/**
 * Scores every applicable page. `check` returns a 0..1 score, an object with a note, or null when the
 * page is not applicable to the rule. Returns null when no page was applicable.
 */
export function aggregatePageScores(
  pages: ReadonlyArray<PageEv>,
  check: (p: PageSignals, ev: PageEv) => number | { score: number; note?: string } | null,
  passAt = 0.95,
): PageAggregate | null {
  const items: PageScoreItem[] = [];
  for (const ev of pages) {
    const r = check(ev.payload, ev);
    if (r === null) continue;
    items.push(typeof r === "number" ? { ev, score: clamp01(r) } : { ev, score: clamp01(r.score), note: r.note });
  }
  if (!items.length) return null;
  const failing = items.filter((i) => i.score < passAt).sort((a, b) => a.score - b.score || (a.ev.payload.url < b.ev.payload.url ? -1 : 1));
  return {
    items,
    mean: items.reduce((s, i) => s + i.score, 0) / items.length,
    passing: items.length - failing.length,
    failing,
    urls: capUrlList(failing.map((f) => f.ev.payload.url)),
  };
}

export const normaliseTextKey = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Groups pages by a key; pages whose key is undefined or empty are left out. */
export function groupPagesByKey(pages: ReadonlyArray<PageEv>, key: (p: PageSignals) => string | undefined): Map<string, PageEv[]> {
  const groups = new Map<string, PageEv[]>();
  for (const ev of pages) {
    const k = key(ev.payload);
    if (!k) continue;
    const list = groups.get(k);
    if (list) list.push(ev);
    else groups.set(k, [ev]);
  }
  return groups;
}

/* ------------------------------ urls and text ------------------------------ */

export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

export function resolveUrl(href: string, base: string): string | null {
  try {
    return new URL(href, base).toString();
  } catch {
    return null;
  }
}

/** Comparable form of a URL: no hash, no www, no trailing slash except on the root. */
export function urlKey(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : "/";
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${path}${u.search}`;
  } catch {
    return url;
  }
}

export function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}` || "/";
  } catch {
    return url;
  }
}

export const digitsOnly = (s: string) => s.replace(/\D+/g, "");

/** Tokens that identify the brand inside a query: the domain label and the full site label. */
export function brandNeedles(ctx: RuleContext): string[] {
  const out = new Set<string>();
  const label = ctx.site.label.toLowerCase().replace(/\s+/g, " ").trim();
  if (label.length >= 3) out.add(label);
  const host = ctx.site.domain.toLowerCase().replace(/^www\./, "").split(".")[0] ?? "";
  if (host.length >= 3) out.add(host);
  return [...out];
}

export function queryMentionsBrand(query: string, ctx: RuleContext): boolean {
  const q = query.toLowerCase().replace(/\s+/g, " ");
  const compact = q.replace(/[^a-z0-9]/g, "");
  return brandNeedles(ctx).some((n) => q.includes(n) || compact.includes(n.replace(/[^a-z0-9]/g, "")));
}

/* ------------------------------ commerce ------------------------------ */

/** True when the business sells online or the crawl found commerce controls. */
export function hasCommerceSignals(ctx: RuleContext): boolean {
  if (ctx.site.businessModel === "national_ecommerce") return true;
  return ctx.bundle.pages().some((p) => {
    const t = p.payload.pageType;
    return t === "product" || t === "cart" || t === "checkout" || p.payload.commerce.addToCartControls > 0;
  });
}

/* ------------------------------ scoring curves ------------------------------ */

/**
 * Core Web Vitals style curve: 1 at or below `good`, 0.5 at `poor`, falling on the same slope to 0.
 * "Needs improvement" therefore scores between 0.5 and 1 and only clearly poor values reach 0.
 */
export function vitalScore(value: number, good: number, poor: number): number {
  return linear(value, good + 2 * (poor - good), good);
}

export function vitalBand(value: number, good: number, poor: number): "good" | "needs improvement" | "poor" {
  if (value <= good) return "good";
  if (value <= poor) return "needs improvement";
  return "poor";
}

/** Piecewise linear interpolation through anchor points sorted by x. */
export function interpolate(value: number, anchors: ReadonlyArray<readonly [number, number]>): number {
  if (!anchors.length) return 0;
  if (value <= anchors[0][0]) return anchors[0][1];
  for (let i = 1; i < anchors.length; i += 1) {
    const [x0, y0] = anchors[i - 1];
    const [x1, y1] = anchors[i];
    if (value <= x1) return y0 + ((value - x0) / (x1 - x0)) * (y1 - y0);
  }
  return anchors[anchors.length - 1][1];
}

/** Credit for appearing at a given organic position within the sampled depth. */
export function positionCredit(rank: number): number {
  return interpolate(rank, [
    [1, 1],
    [3, 1],
    [10, 0.35],
    [20, 0.1],
    [100, 0.05],
  ]);
}

/* ------------------------------ formatting ------------------------------ */

export function formatBytes(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.round(n / 1000)} KB`;
}
export const formatMs = (ms: number) => `${Math.round(ms)} ms`;

/** Most frequent keys first, ties broken alphabetically, rendered as "a (3), b (1)". */
export function topCounts(counts: Map<string, number>, limit = 3): string {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, limit)
    .map(([k, n]) => `${k} (${n})`)
    .join(", ");
}

export function bump(counts: Map<string, number>, key: string, by = 1): void {
  counts.set(key, (counts.get(key) ?? 0) + by);
}

/** Median of numeric values, ignoring nulls. */
export function medianOfValues(values: ReadonlyArray<number | null | undefined>): number | null {
  const v = values.filter((x): x is number => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

export const uniqueSorted = (values: Iterable<string>): string[] => [...new Set(values)].sort();

export const roundTo = (n: number, digits = 3) => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

/**
 * True when the home page was cut at the read limit. Anything usually near the end of a page (footer links, policy links,
 * social profiles, payment icons) cannot then be judged absent: it may simply not have been read.
 */
export const homeTailMissing = (ctx: RuleContext): boolean => ctx.bundle.home()?.payload.htmlTruncated === true;
