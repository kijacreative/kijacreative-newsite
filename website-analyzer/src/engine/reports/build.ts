import { INDUSTRY_LABELS } from "../industry/classify";
import { profileFor } from "../industry/profiles";
import { newId } from "../core/ids";
import { EK, type Evidence, type FieldPerf, type LabPerf, type PageSignals } from "../core/evidence-kinds";
import type { DataMode } from "../core/provenance";
import type { SelectedPeer } from "../competitors/peers";
import { HOSTED_STOREFRONT_PLATFORMS, platformLabel } from "../crawl/platform";
import { buildRoadmap, deriveOpportunities, toOpportunityPoints, type Opportunity, type ServicePackageConfig } from "../opportunity";
import type { SiteAnalysis } from "../pipeline/analyze-site";
import { compareSites, type Comparison } from "../scoring/compare";
import { METHODOLOGY } from "../scoring/methodology";
import { distinctObservations } from "../scoring/observations";
import { CATEGORY_IDS, type CategoryId, type CategoryScore, type GroupId, type RuleResult, type SiteScore } from "../scoring/types";
import {
  PAGE_TYPE_LABELS,
  REPORT_SCHEMA_VERSION,
  type AiView,
  type BeforeAfterView,
  type CategoryView,
  type CompetitorView,
  type ComparisonView,
  type EvidenceRefView,
  type FindingView,
  type JourneyView,
  type Notice,
  type PerformanceView,
  type ReportAudience,
  type ReportDocument,
  type RevenueScenarioView,
  type ScoreView,
  type SearchView,
  type VisualView,
} from "./types";

/**
 * Turns the engine's results into the frozen report document. Everything written here is derived
 * from measured results, the comparison and the opportunity engine. No sentence asserts anything
 * that was not measured, and a figure that is missing is carried as null with its reason.
 */

export type PeerInput = {
  selected: SelectedPeer;
  /** Null when the peer could not be measured (blocked, unreachable). It is listed, not compared. */
  analysis: SiteAnalysis | null;
  notComparableReason?: string;
};

export type BuildReportInput = {
  id?: string;
  type: ReportDocument["type"];
  audience: ReportAudience;
  level: "quick" | "competitive" | "growth";
  subject: SiteAnalysis;
  peers: PeerInput[];
  packages: ServicePackageConfig[];
  now: string;
  methodologyUrl: string;
  notices?: Notice[];
  search?: SearchView;
  ai?: AiView;
  visual?: VisualView;
  journey?: JourneyView;
  revenue?: RevenueScenarioView;
  beforeAfter?: BeforeAfterView;
};

const LEVEL_LABELS = { quick: "Quick Scan", competitive: "Competitive Analysis", growth: "Growth Intelligence Report" } as const;

const GROUPS: Record<GroupId, { label: string; description: string }> = {
  readiness: { label: "Website readiness", description: "How sound and complete the website is: speed, security, structure, accessibility, on-page content and design." },
  visibility: { label: "Visibility", description: "How easily customers can find the business in search and in AI answers. These checks need search and AI data, so they show as not measured until it is collected." },
  commercial: { label: "Commercial effectiveness", description: "How well the shopping and enquiry path works for a customer who is ready to buy." },
};

const FAIRNESS_NOTE =
  "Only checks that could be measured on every site, under matching conditions, are compared. A check that could not be measured for one site is left out for all of them, so no site is penalised for missing data. A few checks look at the same thing from two angles, such as customer reviews, which bear on both trust and conversion; each is scored under both categories and counted once when checks are tallied.";

/** Said once, near the scores: what the numbers are and what they are not. */
export const READINESS_NOTE =
  "These scores describe how ready the website is, as measured on the day of the analysis. No score, check or recommendation here predicts or guarantees search rankings, mentions in AI answers, traffic or sales.";

const pct = (n: number) => `${Math.round(n * 100)}%`;
/** Ends a fragment with exactly one full stop, and leaves an ellipsis that marks a cut as it is. */
const sentence = (s: string) => (/\.\.\.$/.test(s) ? s : `${s.replace(/[.\s]+$/, "")}.`);
/**
 * The first whole sentences of a measured label that fit in `max` characters. When the first sentence alone is longer it is
 * kept whole, up to a hard limit with a visible ellipsis, so a headline line is never cut in the middle of a clause.
 */
const lead = (s: string, max: number): string => {
  const parts = s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/);
  let out = parts[0] ?? "";
  for (const part of parts.slice(1)) {
    if (out.length + 1 + part.length > max) break;
    out = `${out} ${part}`;
  }
  return clean(out, Math.max(max, 400));
};
/**
 * Tidies text for display and shortens it without leaving a half sentence: when it must be cut it
 * stops at the last full sentence that fits, or at a word with an ellipsis, never mid-word.
 */
export const clean = (s: string, max = 240): string => {
  const t = s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const head = t.slice(0, max);
  const stop = Math.max(head.lastIndexOf(". "), head.lastIndexOf("; "));
  if (stop >= max * 0.4) return head.slice(0, stop + 1);
  const space = head.lastIndexOf(" ");
  return `${(space > 0 ? head.slice(0, space) : head).replace(/[,;:\s]+$/, "")}...`;
};

/* --------------------------------- categories --------------------------------- */

function readingFor(c: CategoryScore, rules: RuleResult[]): string {
  const mine = rules.filter((r) => r.category === c.id);
  const scored = mine.filter((r) => r.status === "scored" && r.score !== null);
  if (c.score === null) {
    const total = scored.length + c.unavailableCount;
    return `${scored.length} of ${total} checks could be measured (${pct(c.coverage)} of the weight), which is not enough to give a fair score.`;
  }
  const passing = scored.filter((r) => (r.score ?? 0) >= 0.85).length;
  const gap = [...scored].sort((a, b) => (1 - (b.score ?? 1)) * b.weight - (1 - (a.score ?? 1)) * a.weight)[0];
  const head = `${passing} of ${scored.length} measured checks pass.`;
  if (!gap || (gap.score ?? 1) >= 0.85) return `${head} Nothing measured falls short.`;
  // A check title states what a good site does, so the result follows it as its own sentence.
  return `${head} Weakest check: ${gap.title}.${gap.measuredLabel ? ` ${sentence(lead(gap.measuredLabel, 200))}` : ""}`;
}

/**
 * The category is named "Search visibility", but its visibility checks (rankings, search results, keywords, the local
 * pack) need a search provider. When none of them was measured, only on-page readiness was, and the report says that
 * instead of calling it visibility.
 */
const ON_PAGE_ONLY = "On-page search readiness";
const visibilityMeasured = (s: SiteScore): boolean => s.rules.some((r) => r.category === "seo" && r.group === "visibility" && r.status === "scored");

/** "1 product page", "4 product pages", "2 FAQ pages": a count of one kind of page, in the right number. */
function pageKindCount(type: string, n: number): string {
  const label = (PAGE_TYPE_LABELS[type as keyof typeof PAGE_TYPE_LABELS] ?? type).toLowerCase();
  if (n === 1) return `1 ${label}`;
  const plural = label === "faq" || label === "search" ? `${label} pages` : `${label}s`;
  return `${n} ${plural}`;
}

/**
 * The on-page search checks (titles, descriptions, headings, links) read only pages that can appear in search, so a page
 * marked noindex is left out of them. When that removes a whole kind of page, a reader must be told, or a good score would
 * read as if it covered the pages that matter. Empty when nothing was left out.
 */
function noindexLeftOut(a: SiteAnalysis): string {
  const pages = a.evidence.filter((e) => e.kind === EK.PAGE).map((e) => e.payload as PageSignals);
  const left = pages.filter((p) => p.noindex && !["cart", "checkout", "search"].includes(p.pageType));
  if (!left.length) return "";
  const byKind = new Map<string, number>();
  for (const p of left) byKind.set(p.pageType, (byKind.get(p.pageType) ?? 0) + 1);
  const parts = [...byKind.entries()].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1)).map(([t, n]) => pageKindCount(t, n));
  return `${left.length === 1 ? "One page" : `${left.length} pages`} marked noindex (${parts.join(", ")}) ${left.length === 1 ? "was" : "were"} left out of the on-page search checks, which describe only the pages that can appear in search.`;
}

function scoreView(a: SiteAnalysis): ScoreView {
  const s = a.score;
  const onPageOnly = !visibilityMeasured(s);
  const categories: CategoryView[] = s.categories.map((c) => ({
    id: c.id,
    label: c.id === "seo" && onPageOnly ? ON_PAGE_ONLY : c.label,
    weight: c.weight,
    score: c.score,
    coverage: c.coverage,
    measuredChecks: s.rules.filter((r) => r.category === c.id && r.status === "scored" && r.score !== null).length,
    applicableChecks: s.rules.filter((r) => r.category === c.id && (r.status === "scored" || r.status === "unavailable")).length,
    confidence: c.confidence,
    suppressedReason: c.suppressedReason,
    reading: `${readingFor(c, s.rules)}${c.id === "seo" && onPageOnly && c.score !== null ? " Rankings, search results and keywords were not measured." : ""}${c.id === "seo" && c.score !== null && noindexLeftOut(a) ? ` ${noindexLeftOut(a)}` : ""}`,
  }));
  return {
    overall: s.overall,
    band: s.band,
    coverage: s.coverage,
    confidence: s.confidence,
    confidenceLabel: s.confidenceLabel,
    partial: s.partial,
    suppressedReason: s.overallSuppressedReason,
    categories,
    readings: s.groups.map((g) => ({ id: g.id, label: GROUPS[g.id].label, score: g.score, coverage: g.coverage, description: GROUPS[g.id].description })),
    methodologyVersion: s.methodologyVersion,
    profileLabel: profileFor(s.profileId).label,
  };
}

/* ----------------------------------- findings ----------------------------------- */

const findingsOf = (a: SiteAnalysis): FindingView[] =>
  a.score.rules.map((r) => ({
    ruleId: r.ruleId,
    title: r.title,
    category: r.category,
    group: r.group,
    severity: r.severity,
    status: r.status,
    score: r.score,
    measuredLabel: r.measuredLabel ? clean(r.measuredLabel, 400) : null,
    reason: r.reason ? clean(r.reason, 400) : r.applicabilityReason ? clean(r.applicabilityReason, 400) : null,
    recommendation: r.recommendation ? clean(r.recommendation, 600) : null,
    affectedUrls: r.affectedUrls.slice(0, 12),
    evidenceIds: r.evidenceIds,
    confidence: r.confidence,
    dataModes: r.dataModes,
    methodology: r.methodology,
    source: r.source,
  }));

/* ----------------------------------- evidence ----------------------------------- */

function evidenceRef(e: Evidence): EvidenceRefView {
  let label: string = e.kind;
  let excerpt: string | undefined;
  switch (e.kind) {
    case EK.PAGE: {
      const p = e.payload as PageSignals;
      label = PAGE_TYPE_LABELS[p.pageType] ?? "Page";
      excerpt = p.title ? clean(p.title, 160) : undefined;
      break;
    }
    case EK.ROBOTS:
      label = "robots.txt";
      break;
    case EK.SITEMAPS:
      label = "Sitemap";
      break;
    case EK.HTTPS:
      label = "HTTPS and redirects";
      break;
    case EK.SECURITY_HEADERS:
      label = "Security headers";
      break;
    case EK.LINK_CHECK:
      label = "Internal link check";
      break;
    case EK.REDIRECTS:
      label = "Redirect check";
      break;
    case EK.CRAWL_SUMMARY:
      label = "Crawl summary";
      break;
    case EK.LAB_PERF: {
      const l = e.payload as LabPerf;
      label = `Lighthouse lab test (${l.device})`;
      excerpt = l.scores.performance !== null ? `Performance score ${l.scores.performance}` : undefined;
      break;
    }
    case EK.FIELD_PERF:
      label = "Chrome UX Report field data";
      break;
    case EK.A11Y:
      label = "Automated accessibility scan";
      break;
    case EK.CLASSIFICATION:
      label = "Industry classification";
      break;
    default:
      break;
  }
  return {
    id: e.id,
    kind: e.kind,
    label,
    ...(e.url ? { url: e.url } : {}),
    mode: e.provenance.mode,
    provider: e.provenance.provider,
    collectedAt: e.provenance.collectedAt,
    ...(excerpt ? { excerpt } : {}),
  };
}

/* ----------------------------------- competitors ----------------------------------- */

function competitorViews(peers: PeerInput[]): CompetitorView[] {
  return peers.map(({ selected: s, analysis, notComparableReason }) => ({
    key: analysis?.siteKey ?? `peer:${s.profile.domain}`,
    name: s.profile.name,
    url: s.profile.url,
    domain: s.profile.domain,
    class: s.class,
    relevance: s.relevance.total,
    breakdown: s.relevance.components.map((c) => ({ id: c.id, label: c.label, weight: c.weight, score: c.score, note: c.score === null ? `Not measured. ${c.note}` : c.note })),
    relevanceCoverage: Math.round(s.relevance.coverage * 100) / 100,
    searchMeasured: s.relevance.intentMeasured,
    rationale: s.rationale,
    sources: s.sources.map((x) => ({ url: x.url, ...(x.title ? { title: x.title } : {}), retrievedAt: x.retrievedAt })),
    strongestComparable: s.strongestComparable,
    ...(notComparableReason ? { notComparableReason } : analysis ? {} : { notComparableReason: "This site could not be measured." }),
    origin: s.origin,
  }));
}

function comparisonView(cmp: Comparison, subject: SiteAnalysis): ComparisonView {
  const included = cmp.sites.filter((s) => s.included);
  const radar = included.map((s) => ({ key: s.key, label: s.label, role: s.role, values: s.categories }));
  const bars = included.map((s) => ({ key: s.key, label: s.label, role: s.role, value: s.overall, band: s.band, rank: s.rank }));

  // One row per thing observed, so a missing review widget is one gap and not two.
  const rows = distinctObservations(cmp.rows);
  const heatmap = {
    rows: rows.map((r) => ({ id: r.ruleId, label: r.title, category: r.category, weight: r.weight })),
    cols: included.map((s) => ({ key: s.key, label: s.label, role: s.role })),
    cells: rows.map((r) => included.map((s) => ({ score: r.cells[s.key]?.score ?? null, label: r.cells[s.key]?.measuredLabel ?? null }))),
  };

  const bestPeer = (r: Comparison["rows"][number]) => {
    const peers = Object.entries(r.cells).filter(([k]) => k !== subject.siteKey);
    peers.sort((a, b) => b[1].score - a[1].score);
    return peers[0];
  };
  const leads: ComparisonView["leads"] = [];
  const trails: ComparisonView["trails"] = [];
  for (const r of rows) {
    const mine = r.cells[subject.siteKey];
    const best = bestPeer(r);
    if (!mine || !best) continue;
    const side = { ruleId: r.ruleId, title: r.title, category: r.category, subjectResult: clean(mine.measuredLabel, 360), bestPeerResult: clean(best[1].measuredLabel, 360), bestPeerKey: best[0], bestPeerName: included.find((x) => x.key === best[0])?.label ?? best[0], delta: r.subjectDelta };
    if (r.subjectOutcome === "leads") leads.push(side);
    else if (r.subjectOutcome === "trails") trails.push(side);
  }
  const weightOf = (id: string) => rows.find((r) => r.ruleId === id)?.weight ?? 1;
  leads.sort((a, b) => b.delta * weightOf(b.ruleId) - a.delta * weightOf(a.ruleId));
  trails.sort((a, b) => a.delta * weightOf(a.ruleId) - b.delta * weightOf(b.ruleId));

  const shownIds = new Set(rows.map((r) => r.ruleId));
  const twinChecks = cmp.rows
    .filter((r) => !shownIds.has(r.ruleId))
    .map((r) => {
      const shown = rows.find((x) => x.observation === r.observation);
      return { title: r.title, category: r.category, sameAs: shown?.title ?? r.title, sameAsCategory: shown?.category ?? r.category };
    });
  const labelOf = (key: string) => cmp.sites.find((s) => s.key === key)?.label ?? key;
  const categoryComparison = CATEGORY_IDS.map((id) => {
    const c = cmp.categories[id];
    const worst = c.missingOn[0];
    const odd = c.mismatchedOn[0];
    const limits = [
      worst ? `${labelOf(worst.siteKey)} could not be measured on ${worst.checks} of the ${c.applicableChecks} ${worst.checks === 1 && c.applicableChecks === 1 ? "check" : "checks"}` : null,
      odd ? `${labelOf(odd.siteKey)} was tested under different conditions on ${odd.checks} of the ${c.applicableChecks} ${odd.checks === 1 && c.applicableChecks === 1 ? "check" : "checks"}` : null,
    ].filter((x): x is string => x !== null);
    const limitedBy = !c.compared && limits.length ? limits.join("; ") : null;
    const subjectScored = subject.score.categories.find((x) => x.id === id)?.score != null;
    return { id, sharedChecks: c.sharedChecks, applicableChecks: c.applicableChecks, compared: c.compared, subjectScored, limitedBy };
  }).filter((c) => c.applicableChecks > 0);

  return {
    sharedChecks: cmp.sharedObservationCount,
    sharedRules: cmp.sharedRuleCount,
    twinChecks,
    categoryComparison,
    subjectChecks: cmp.subjectRuleCount,
    radar,
    bars,
    heatmap,
    leads: leads.slice(0, 8),
    trails: trails.slice(0, 8),
    ties: cmp.summary.ties,
    excluded: cmp.excluded.map((x) => ({ title: x.title, reason: x.reason === "condition_mismatch" ? "Measured under different conditions on different sites." : "Could not be measured on every site." })),
    notComparable: cmp.sites.filter((s) => !s.included && s.role === "peer").map((s) => ({ key: s.key, label: s.label, reason: s.exclusionReason ?? "Too few shared measurements to compare fairly." })),
    strongestPeerKey: cmp.strongestPeerKey,
    sharedCoverage: cmp.sharedCoverage,
    overallPublishable: cmp.overallPublishable,
    fairnessNote: FAIRNESS_NOTE,
  };
}

/* ----------------------------------- performance ----------------------------------- */

function performanceView(sites: SiteAnalysis[]): PerformanceView | undefined {
  const lab: PerformanceView["lab"] = [];
  const field: Exclude<PerformanceView["field"], "unavailable"> = [];
  const lostBySite = new Map<string, number>();
  for (const a of sites) {
    for (const e of a.evidence) {
      if (e.kind === EK.LAB_PERF) {
        const l = e.payload as LabPerf;
        // The test machine could not load some requests (blocked third-party hosts, for example). The run was kept because no
        // stylesheet and few scripts failed, but the share is part of the conditions a reader should see.
        // The sentence can follow others ("2 of 3 runs completed."), so it is searched for, and the worst figure on the page is used.
        const losses = [...(e.provenance.note ?? "").matchAll(/(\d+) of (\d+) requests could not be loaded/g)].filter((m) => Number(m[2]) > 0);
        const lost = losses.sort((x, y) => Number(y[1]) / Number(y[2]) - Number(x[1]) / Number(x[2]))[0];
        // A site that was tested and lost nothing counts as 0%, so a site that lost a lot is compared with it.
        lostBySite.set(a.label, Math.max(lostBySite.get(a.label) ?? 0, lost ? Number(lost[1]) / Number(lost[2]) : 0));
        lab.push({
          device: l.device,
          siteKey: a.siteKey,
          siteLabel: a.label,
          performance: l.scores.performance,
          lcpMs: l.metrics.lcpMs,
          cls: l.metrics.cls,
          tbtMs: l.metrics.tbtMs,
          fcpMs: l.metrics.fcpMs,
          ttfbMs: l.metrics.ttfbMs,
          transferKb: l.transfer.totalBytes === null ? null : Math.round(l.transfer.totalBytes / 1024),
          conditions: `${l.source === "psi" ? "PageSpeed Insights" : `Lighthouse ${l.lighthouseVersion}`}, ${l.conditions.throttling}${l.aggregate === "median" ? `, median of ${l.runs} runs` : ", single run"}${lost ? `, ${lost[1]} of ${lost[2]} requests could not be loaded` : ""}`,
        });
      } else if (e.kind === EK.FIELD_PERF) {
        const f = e.payload as FieldPerf;
        field.push({ siteKey: a.siteKey, siteLabel: a.label, scope: f.scope, formFactor: f.formFactor, lcpMs: f.metrics.lcp.p75, inpMs: f.metrics.inp.p75, cls: f.metrics.cls.p75, passes: f.passesCoreWebVitals });
      }
    }
  }
  const subjectLab = lab.some((l) => l.siteKey === sites[0]?.siteKey);
  // Sites whose tests lost very different shares of their requests were not tested under quite the same conditions.
  const shares = [...lostBySite.entries()];
  const worstLoss = shares.length ? Math.max(...shares.map(([, v]) => v)) : 0;
  const unevenLoss = shares.length > 1 && worstLoss - Math.min(...shares.map(([, v]) => v)) > 0.1;
  const lossNote = unevenLoss
    ? ` The share of requests the test machine could not load differed between sites (${shares.map(([name, v]) => `${name} ${Math.round(v * 100)}%`).join(", ")}), so the speeds are not strictly like for like.`
    : worstLoss > 0.1
      ? ` The test machine could not load ${shares.length > 1 ? "about " : ""}${Math.round(worstLoss * 100)}% of the requests${shares.length === 1 ? ` for ${shares[0][0]}` : ""}, so the speeds may differ from what a visitor sees.`
      : "";
  return {
    lab,
    field: field.length ? field : "unavailable",
    fieldNote: field.length
      ? "Field data comes from real Chrome users over the last 28 days (Chrome UX Report). Only sites with enough traffic appear."
      : "Field data from real visitors (Chrome UX Report) was not available. It covers only sites with enough Chrome traffic, and needs a Google API key to query.",
    labNote: subjectLab
      ? `Lab results are one controlled test under simulated conditions. They show how the page behaves, not how every visitor experiences it.${lossNote}`
      : "No lab performance test could be completed for this site, so speed is not scored. A result is discarded when the page could not load completely, rather than reported.",
    accessibilityNote: "An automated scan finds only a share of accessibility problems. A clean result is not a statement of WCAG conformance.",
  };
}

/* ----------------------------------- narrative ----------------------------------- */

/** What the crawl read, by kind of page, and the kinds it never reached, so a reader knows what "on the pages read" covers. */
function crawlComposition(subject: SiteAnalysis): string {
  const counts = subject.crawl.summary.pageTypes as Record<string, number>;
  const read = Object.entries(counts).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).map(([t, n]) => pageKindCount(t, n));
  const expected = ["collection", "about", "contact", "cart", "checkout"].filter((t) => !(counts[t] > 0));
  const designs = new Set(subject.evidence.filter((e) => e.kind === EK.PAGE && (e.payload as PageSignals).pageType === "product").map((e) => /\/products?\/(\d+)-/.exec((e.payload as PageSignals).url)?.[1]).filter(Boolean)).size;
  return `The crawl read ${subject.crawl.pageCount} pages (limit ${subject.crawl.summary.limits.maxPages}): ${read.join(", ")}${designs > 0 ? `; the product pages cover ${designs} design${designs === 1 ? "" : "s"}` : ""}.${expected.length ? ` No ${expected.join(", ")} page was read, so results about those, and every statement about "the product pages", describe only the pages read.` : ""} It does not run JavaScript, so content added only after load is not seen by the page checks.`;
}

/** "10 product pages, 1 home page" for one crawl, so the sample behind its page-share checks is visible. */
function pageMix(a: SiteAnalysis): string {
  const counts = a.crawl.summary.pageTypes as Record<string, number>;
  const parts = Object.entries(counts).filter(([, n]) => n > 0).sort((x, y) => y[1] - x[1]).map(([t, n]) => pageKindCount(t, n));
  return parts.length ? parts.join(", ") : "no pages read";
}

/** Which pages the speed tests and the accessibility scan covered: usually the home page only. */
function testedPages(a: SiteAnalysis): string | null {
  const labs = a.evidence.filter((e) => e.kind === EK.LAB_PERF).map((e) => e.payload as { url: string; runs: number });
  const scans = a.evidence.filter((e) => e.kind === EK.A11Y).map((e) => (e.payload as { url: string }).url);
  const urls = [...new Set([...labs.map((l) => l.url), ...scans])];
  if (!urls.length) return null;
  const paths = urls.map((u) => {
    try {
      return new URL(u).pathname || "/";
    } catch {
      return u;
    }
  });
  const runs = labs.length ? Math.max(...labs.map((l) => l.runs)) : null;
  return `The speed ${labs.length ? `tests${runs ? ` (${runs} run${runs === 1 ? "" : "s"} per device)` : ""}` : "tests were not run, and the"} ${labs.length ? "and the " : ""}accessibility scan covered ${urls.length === 1 ? "one page" : `${urls.length} pages`}: ${paths.join(", ")}. They say nothing about the pages that were not tested.`;
}

const CAPABILITY_LABELS: Record<string, string> = { crux: "Field performance", pagespeed: "PageSpeed Insights", lighthouse: "Lighthouse lab test", accessibility: "Accessibility scan", screenshot: "Screenshots" };

/** "Title (why it does not apply)": the reason is shown whole, because a reason cut mid-clause reads as a different claim. */
function inapplicableLine(r: RuleResult): string {
  const why = r.reason ? clean(r.reason, 400).replace(/(?<!\.)[.!?]$/, "") : "";
  return why ? `${r.title} (${why})` : r.title;
}

function limitationsOf(subject: SiteAnalysis, peers: PeerInput[], hostedPlatform: string | null, cmp: Comparison | undefined): string[] {
  const out: string[] = [];
  const s = subject.score;
  out.push(`${pct(s.coverage)} of the score's weight could be backed by measured checks for ${subject.label}. A category with too few measured checks counts as unmeasured, so this is lower than the share of individual checks that ran.`);
  // Every check in the method is accounted for: measured, could not be measured, or does not apply to this business.
  const tally = (status: RuleResult["status"]) => s.rules.filter((r) => r.status === status);
  const notApplicable = tally("not_applicable");
  const inapplicable = notApplicable.length
    ? ` ${notApplicable.length === 1 ? "One does" : `${notApplicable.length} do`} not apply to this business and ${notApplicable.length === 1 ? "is" : "are"} left out of every score: ${notApplicable.map(inapplicableLine).join("; ")}.`
    : "";
  out.push(`Of the ${s.rules.length} checks in the method, ${tally("scored").length} ${tally("scored").length === 1 ? "was" : "were"} measured and ${tally("unavailable").length} could not be measured.${inapplicable}`);
  if (hostedPlatform) out.push(`The store runs on ${hostedPlatform}. Its page templates, indexing settings, response headers, checkout and help and legal pages belong to the provider, so what the owner can change there depends on what the provider allows.`);
  // Only a platform that was detected and is not a hosted storefront counts: an undetected platform supports no claim either way.
  const openPeers = peers.filter((p) => p.analysis && p.selected.profile.platform && !p.selected.profile.hostedStorefront);
  if (hostedPlatform && openPeers.length) {
    const names = openPeers.map((p) => p.selected.profile.name);
    out.push(`${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]} run` : `${names[0]} runs`} on ${names.length > 1 ? "storefronts" : "a storefront"} the owner controls, while ${subject.label} sells through a hosted service. What each business can change, and how its range is made and priced, may therefore differ, and the comparison shows how the sites measure, not how the businesses are run.`);
  }
  const seen = new Set<string>();
  for (const g of subject.gaps) {
    const label = CAPABILITY_LABELS[g.capability] ?? "Crawl";
    const device = g.device ? ` (${g.device})` : "";
    // A provider that was never set up is a fact about this run, not something for a client to act on: no server settings are named here.
    const text = g.status === "not_configured" ? "not run for this report, because no provider was set up for it." : clean(g.message, 320);
    const k = `${g.capability}|${text}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(`${label}${device}: ${text}`);
  }
  // Group unavailable checks by the reason given, heaviest first.
  const byReason = new Map<string, { weight: number; n: number }>();
  for (const r of s.rules) {
    if (r.status !== "unavailable" || !r.reason) continue;
    const key = clean(r.reason, 320);
    const cur = byReason.get(key) ?? { weight: 0, n: 0 };
    cur.weight += r.weight;
    cur.n += 1;
    byReason.set(key, cur);
  }
  [...byReason.entries()]
    .sort((a, b) => b[1].weight - a[1].weight)
    .forEach(([reason, v]) => out.push(`${v.n} check${v.n === 1 ? "" : "s"} not measured: ${reason}`));
  for (const p of peers) if (!p.analysis) out.push(`${p.selected.profile.name} was not compared: ${p.notComparableReason ?? "it could not be measured."}`);
  // Speed is compared only when every site has a lab result under the same conditions.
  const subjectLab = subject.evidence.some((e) => e.kind === EK.LAB_PERF);
  const measuredPeers = peers.filter((p) => p.analysis);
  const hasLab = (p: PeerInput) => !!p.analysis?.evidence.some((e) => e.kind === EK.LAB_PERF);
  const withLab = measuredPeers.filter(hasLab);
  const withoutLab = measuredPeers.filter((p) => !hasLab(p));
  if (cmp && subjectLab && withoutLab.length) {
    const nameOf = (p: PeerInput) => p.selected.profile.name;
    const list = (ps: PeerInput[]) => (ps.length > 1 ? `${ps.slice(0, -1).map(nameOf).join(", ")} and ${nameOf(ps[ps.length - 1])}` : nameOf(ps[0]));
    // The reason the browser test gave, in its own words, so the sentence says what actually stopped it.
    // A test that ran and failed on this site is the reason to give; "no browser audit is wired" is only a fallback.
    const browserGaps = (p: PeerInput) => (p.analysis?.gaps ?? []).filter((g) => (g.capability === "lighthouse" || g.capability === "accessibility") && g.message);
    const failure = (p: PeerInput) => browserGaps(p).find((g) => g.status === "unavailable" || g.status === "error");
    const failed = [...new Set(withoutLab.map((p) => failure(p)?.message).filter((m): m is string => !!m).map((m) => clean(m, 260)))];
    const other = [...new Set(withoutLab.filter((p) => !failure(p)).map((p) => browserGaps(p)[0]?.message).filter((m): m is string => !!m).map((m) => clean(m, 260)))];
    const why = failed.length
      ? ` ${failed.join(" ")} This says nothing about the site itself.`
      : other.length
        ? ` ${other.join(" ")}`
        : " No result was recorded for it.";
    out.push(
      `${withLab.length ? `Speed was measured for ${list(withLab)} and for the analysed site, so those are compared. ` : "No business other than the analysed site was speed-tested, so performance is not compared. "}It could not be measured for ${list(withoutLab)}, so speed, accessibility and screenshots are shown without it.${why}`,
    );
  }
  out.push(crawlComposition(subject));
  const leftOut = noindexLeftOut(subject);
  if (leftOut) out.push(leftOut);
  const tested = testedPages(subject);
  if (tested) out.push(tested);
  const compared = peers.filter((p) => p.analysis).map((p) => p.analysis as SiteAnalysis);
  if (compared.length) out.push(`Checks that report a share of pages (for example product pages with an add-to-cart control) are computed on the pages each crawl read, and the mix differs between sites. ${[subject, ...compared].map((a) => `${a.label}: ${pageMix(a)}`).join("; ")}.`);
  out.push("Every result is a single point in time. Scores can move as the site or its competitors change.");
  return out;
}

/** How the comparison set is described: never as "comparable" unless a peer actually met the bar for a direct peer. */
function peerSetPhrase(peers: PeerInput[], industry: string): string {
  const n = (c: SelectedPeer["class"]) => peers.filter((p) => p.selected.class === c).length;
  const [direct, search, asp] = [n("direct"), n("search"), n("aspirational")];
  if (direct === peers.length) return `${peers.length} comparable ${industry.toLowerCase()} brand${peers.length === 1 ? "" : "s"}`;
  const parts = [
    direct ? `${direct} comparable peer${direct === 1 ? "" : "s"}` : "",
    search ? `${search} partly similar business${search === 1 ? "" : "es"}` : "",
    asp ? `${asp} aspirational reference${asp === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  return `${peers.length} business${peers.length === 1 ? "" : "es"} (${parts.join(", ")})${direct === 0 ? "; none met the bar for a direct peer" : ""}`;
}

function headlineOf(subject: SiteAnalysis, view: ScoreView, cmp: Comparison | undefined, opps: Opportunity[], peers: PeerInput[], platformDependentNote: string): ReportDocument["headline"] {
  const s = subject.score;
  const industry = INDUSTRY_LABELS[subject.classification.industry] ?? "business";
  const measured = view.categories.filter((c) => c.score !== null);
  const summaryParts: string[] = [];
  if (s.overall !== null && s.band) {
    summaryParts.push(`${subject.label} scores ${s.overall} out of 100 on the KIJA Digital Growth Score (${s.band.label}).`);
  } else {
    summaryParts.push(`${subject.label} was not given an overall score: only ${pct(s.coverage)} of the score's weight could be backed by measured checks, and the minimum is ${pct(METHODOLOGY.minOverallCoverage)}. What was measured is reported below.`);
  }
  if (cmp && peers.length > 0) {
    const top = cmp.sites.find((x) => x.key === cmp.strongestPeerKey);
    const direct = peers.find((p) => p.selected.strongestComparable);
    const strongestNote = direct ? ` The strongest comparable is ${direct.selected.profile.name}.` : top ? ` The highest-scoring business in the set is ${top.label}.` : "";
    summaryParts.push(`It was compared with ${peerSetPhrase(peers, industry)} on ${cmp.sharedObservationCount} shared checks. Against the highest-scoring business on each check, it leads on ${cmp.summary.subjectLeads}, trails on ${cmp.summary.subjectTrails} and ties on ${cmp.summary.ties}.${strongestNote}`);
  }
  const strengths: string[] = [];
  for (const c of measured.filter((x) => (x.score ?? 0) >= 70).sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, 2)) strengths.push(`${c.label} is solid at ${Math.round(c.score ?? 0)} out of 100.`);
  const wins = s.rules.filter((r) => r.status === "scored" && (r.score ?? 0) >= 0.95 && r.measuredLabel).sort((a, b) => b.weight - a.weight).slice(0, 3);
  for (const r of wins) strengths.push(`${r.title}: ${sentence(lead(r.measuredLabel ?? "", 220))}`);
  // Check title, then what was found, then how peers do (only if peers were compared), then the effort.
  const opportunities = opps.slice(0, 4).map((o) => {
    const found = o.worst.measuredLabel ? `${o.title}: ${sentence(lead(o.worst.measuredLabel, 260))}` : sentence(o.title);
    return [found, o.peerNote, `Effort: ${o.effort}${o.platformDependent ? platformDependentNote : ""}.`].filter(Boolean).join(" ");
  });
  return {
    title: s.overall !== null ? `${subject.label}: ${s.band?.label.toLowerCase()}` : `${subject.label}: what we could measure, and what we could not`,
    summary: summaryParts.join(" "),
    strengths: strengths.slice(0, 5),
    opportunities,
  };
}

function internalOf(subject: SiteAnalysis, opps: Opportunity[], view: ScoreView): NonNullable<ReportDocument["internal"]> {
  const weak = view.categories.filter((c) => c.score !== null && (c.score ?? 100) < 60);
  const questions: string[] = [];
  const ids = new Set(opps.flatMap((o) => o.ruleIds));
  if ([...ids].some((i) => i.startsWith("authority.reviews") || i.startsWith("conversion.proof"))) questions.push("How do you collect reviews today, and where do customers see them?");
  if ([...ids].some((i) => i.startsWith("seo.indexability"))) questions.push("Who controls the store settings that decide which pages search engines may list?");
  if ([...ids].some((i) => i.startsWith("aeo.") || i.startsWith("geo."))) questions.push("What questions do customers ask before they buy, and where do you answer them?");
  if ([...ids].some((i) => i.startsWith("conversion.contact") || i.startsWith("authority.contact"))) questions.push("How do customers reach you with a question before they order, and how fast do you reply?");
  questions.push("Where does most of your traffic come from today, and which channel do you trust least?");
  questions.push("What does one new customer need to be worth for new marketing work to pay for itself?");
  return {
    talkingPoints: opps.slice(0, 5).map((o) => `${o.title}: ${o.basis}`),
    discoveryQuestions: questions.slice(0, 6),
    weaknesses: weak.map((c) => `${c.label} ${c.score}/100. ${c.reading}`),
    strengths: view.categories.filter((c) => (c.score ?? 0) >= 70).map((c) => `${c.label} ${c.score}/100. ${c.reading}`),
    notes: `Report built from ${subject.crawl.pageCount} crawled pages. Do not quote figures from the internal section to the prospect without checking them against the evidence ledger.`,
  };
}

/* ------------------------------------ builder ------------------------------------ */

export function buildReport(input: BuildReportInput): ReportDocument {
  const { subject, peers } = input;
  const profile = profileFor(subject.classification.industry);
  const compared = peers.filter((p): p is PeerInput & { analysis: SiteAnalysis } => p.analysis !== null);

  const cmp: Comparison | undefined = compared.length
    ? compareSites(
        [{ key: subject.siteKey, label: subject.label, role: "subject", score: subject.score }, ...compared.map((p) => ({ key: p.analysis.siteKey, label: p.analysis.label, role: "peer" as const, score: p.analysis.score }))],
        { profile },
      )
    : undefined;

  const platform = subject.site.platform ?? "";
  const hosted = HOSTED_STOREFRONT_PLATFORMS.has(platform);
  const platformName = platformLabel(platform);
  const deriveInput = {
    ...(hosted ? { hostedStorefront: { platform: platformName } } : {}),
    score: subject.score,
    profile,
    ...(cmp ? { comparison: cmp } : {}),
    subjectKey: subject.siteKey,
    peerLabels: Object.fromEntries(compared.map((p) => [p.analysis.siteKey, p.analysis.label])),
    packages: input.packages,
  };
  const opps = deriveOpportunities(deriveInput);
  const roadmap = buildRoadmap(deriveInput, opps);

  const view = scoreView(subject);
  // Each recommendation cites the evidence records themselves (what page, what was read), once each.
  const refById = new Map(subject.evidence.map((e) => [e.id, evidenceRef(e)] as const));
  const evidenceLines = (items: Array<{ evidenceId: string; excerpt: string }>) => {
    const seen = new Set<string>();
    const out: Array<{ evidenceId: string; excerpt: string }> = [];
    for (const e of items) {
      const ref = refById.get(e.evidenceId);
      const excerpt = ref ? sentence(`${ref.label}${ref.excerpt ? `: ${ref.excerpt}` : ""}`) : e.excerpt;
      if (!excerpt || seen.has(excerpt)) continue;
      seen.add(excerpt);
      out.push({ evidenceId: e.evidenceId, excerpt });
    }
    return out;
  };
  const roadmapView = roadmap.buckets.filter((b) => b.items.length).map((b) => ({ bucket: b.bucket, label: b.label, description: b.description, items: b.items.map((i) => ({ id: newId("recommendation"), ...i, evidence: evidenceLines(i.evidence) })) }));

  const findings = findingsOf(subject);
  const wanted = new Set<string>([...findings.flatMap((f) => f.evidenceIds), ...roadmapView.flatMap((b) => b.items.flatMap((i) => i.evidence.map((e) => e.evidenceId)))]);
  const evidence = subject.evidence.filter((e) => wanted.has(e.id)).map(evidenceRef);

  const dataModes = [...new Set<DataMode>([...subject.score.dataModes, ...compared.flatMap((p) => p.analysis.score.dataModes)])];
  const labConditions = [...new Set(subject.evidence.filter((e) => e.kind === EK.LAB_PERF).map((e) => { const l = e.payload as LabPerf; return `${l.device === "mobile" ? "Mobile" : "Desktop"}: Lighthouse ${l.lighthouseVersion}, ${l.conditions.throttling}`; }))];

  const notices: Notice[] = [...(input.notices ?? [])];
  if (subject.score.overall === null) notices.push({ level: "caution", area: "score", text: subject.score.overallSuppressedReason ?? "The overall score is withheld because too little could be measured." });
  notices.push({ level: "info", area: "readiness", text: READINESS_NOTE });
  notices.push({ level: "info", area: "comparison", text: FAIRNESS_NOTE });
  if (hosted) {
    notices.push({
      level: "caution",
      area: "platform",
      text: `${subject.label}'s store runs on ${platformName}. The owner works inside the provider's templates, so page structure, indexing settings, response headers, checkout and the help and legal pages are set by the provider. Recommendations that touch them are marked as depending on what the platform allows.`,
    });
  }
  // A comparison made only of businesses that all outscore the subject is a view of what better-established sites do.
  if (cmp?.overallPublishable) {
    const me = cmp.sites.find((x) => x.role === "subject")?.overall;
    const others = cmp.sites.filter((x) => x.role === "peer" && x.included && x.overall !== null);
    if (me !== null && me !== undefined && others.length >= 2 && others.every((x) => (x.overall as number) > me)) {
      notices.push({
        level: "caution",
        area: "comparison",
        text: `Every business in this comparison scores above ${subject.label} on the shared checks${compared.some((p) => p.selected.class === "direct") ? "" : ", and none is a verified like-for-like peer"}. Read the gaps as what better-established sites do, not as the market average.`,
      });
    }
  }
  if (cmp && !cmp.overallPublishable) {
    notices.push({ level: "info", area: "comparison", text: `The shared checks cover ${pct(cmp.sharedCoverage)} of the weighted checks, below the ${pct(METHODOLOGY.minOverallCoverage)} needed for an overall figure, so no overall comparison score is shown. Individual checks are still compared, and categories with enough shared checks are scored.` });
  }
  if (roadmap.fullRebuildJustified) notices.push({ level: "info", area: "roadmap", text: roadmap.rebuildNote });

  const performance = performanceView([subject, ...compared.map((p) => p.analysis)]);

  const doc: ReportDocument = {
    schema: REPORT_SCHEMA_VERSION,
    id: input.id ?? newId("report"),
    type: input.type,
    audience: input.audience,
    generatedAt: input.now,
    methodology: {
      version: METHODOLOGY.version,
      name: METHODOLOGY.name,
      url: input.methodologyUrl,
      weights: view.categories.map((c) => ({ id: c.id as CategoryId, label: c.label, weight: c.weight })),
      bands: METHODOLOGY.bands,
      profileRationale: profile.rationale,
    },
    isLive: subject.score.isLive,
    dataModes,
    notices,
    subject: {
      name: subject.label,
      url: subject.url,
      domain: subject.domain,
      industry: {
        id: subject.classification.industry,
        label: INDUSTRY_LABELS[subject.classification.industry] ?? subject.classification.industry,
        confidence: subject.classification.confidence,
        basis: subject.classification.evidence.slice(0, 5).map((e) => clean(`${e.signal}: ${e.detail}`, 160)),
        correctedByOperator: subject.classification.method === "operator",
      },
      businessModel: subject.classification.businessModel,
      description: `${subject.label} at ${subject.domain}, read from ${subject.crawl.pageCount} public pages${subject.site.platform ? `; the store runs on ${subject.site.platform}` : ""}.`,
      ...(subject.site.platform ? { platform: subject.site.platform } : {}),
    },
    scope: {
      level: input.level,
      levelLabel: LEVEL_LABELS[input.level],
      analysedAt: subject.finishedAt,
      pagesAnalysed: subject.crawl.pageCount,
      pagesBlocked: subject.crawl.summary.blockedBySite.length + subject.crawl.summary.skippedByRobots,
      competitorsCompared: compared.length,
      testConditions: labConditions,
    },
    score: view,
    headline: headlineOf(subject, view, cmp, opps, peers.filter((p) => p.analysis !== null), hosted ? `, if ${platformName} allows the change` : ""),
    competitors: competitorViews(peers),
    ...(cmp ? { comparison: comparisonView(cmp, subject) } : {}),
    ...(opps.length ? { opportunityMap: toOpportunityPoints(opps) } : {}),
    findings,
    evidence,
    ...(performance ? { performance } : {}),
    ...(input.search ? { search: input.search } : {}),
    ...(input.ai ? { ai: input.ai } : {}),
    ...(input.visual ? { visual: input.visual } : {}),
    ...(input.journey ? { journey: input.journey } : {}),
    ...(roadmapView.length ? { roadmap: roadmapView } : {}),
    ...(input.revenue ? { revenue: input.revenue } : {}),
    ...(input.beforeAfter ? { beforeAfter: input.beforeAfter } : {}),
    limitations: limitationsOf(subject, peers, hosted ? platformName : null, cmp),
    internal: internalOf(subject, opps, view),
  };
  return doc;
}
