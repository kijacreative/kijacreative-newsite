import { INDUSTRY_LABELS } from "../industry/classify";
import { profileFor } from "../industry/profiles";
import { newId } from "../core/ids";
import { EK, type Evidence, type FieldPerf, type LabPerf, type PageSignals } from "../core/evidence-kinds";
import type { DataMode } from "../core/provenance";
import type { SelectedPeer } from "../competitors/peers";
import { buildRoadmap, deriveOpportunities, toOpportunityPoints, type Opportunity, type ServicePackageConfig } from "../opportunity";
import type { SiteAnalysis } from "../pipeline/analyze-site";
import { compareSites, type Comparison } from "../scoring/compare";
import { METHODOLOGY } from "../scoring/methodology";
import type { CategoryId, CategoryScore, GroupId, RuleResult } from "../scoring/types";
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
  readiness: { label: "Website readiness", description: "How sound the website is: speed, security, structure and accessibility." },
  visibility: { label: "Visibility", description: "How easily customers can find the business in search and in AI answers." },
  commercial: { label: "Commercial effectiveness", description: "How well the site turns visitors into customers and earns their trust." },
};

const FAIRNESS_NOTE =
  "Only checks that could be measured on every site, under matching conditions, are compared. A check that could not be measured for one site is left out for all of them, so no site is penalised for missing data.";

const pct = (n: number) => `${Math.round(n * 100)}%`;
/** Ends a fragment with exactly one full stop. */
const sentence = (s: string) => `${s.replace(/[.\s]+$/, "")}.`;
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
  return `${head} Weakest check: ${gap.title}.${gap.measuredLabel ? ` ${sentence(clean(gap.measuredLabel, 160))}` : ""}`;
}

function scoreView(a: SiteAnalysis): ScoreView {
  const s = a.score;
  const categories: CategoryView[] = s.categories.map((c) => ({
    id: c.id,
    label: c.label,
    weight: c.weight,
    score: c.score,
    coverage: c.coverage,
    confidence: c.confidence,
    suppressedReason: c.suppressedReason,
    reading: readingFor(c, s.rules),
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
    breakdown: s.relevance.components.map((c) => ({ id: c.id, label: c.label, weight: c.weight, score: c.score ?? 0, note: c.score === null ? `Not measured. ${c.note}` : c.note })),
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

  const rows = cmp.rows;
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
    const side = { ruleId: r.ruleId, title: r.title, category: r.category, subjectResult: clean(mine.measuredLabel, 200), bestPeerResult: clean(best[1].measuredLabel, 200), bestPeerKey: best[0], bestPeerName: included.find((x) => x.key === best[0])?.label ?? best[0], delta: r.subjectDelta };
    if (r.subjectOutcome === "leads") leads.push(side);
    else if (r.subjectOutcome === "trails") trails.push(side);
  }
  const weightOf = (id: string) => rows.find((r) => r.ruleId === id)?.weight ?? 1;
  leads.sort((a, b) => b.delta * weightOf(b.ruleId) - a.delta * weightOf(a.ruleId));
  trails.sort((a, b) => a.delta * weightOf(a.ruleId) - b.delta * weightOf(b.ruleId));

  return {
    sharedChecks: cmp.sharedRuleCount,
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
    fairnessNote: FAIRNESS_NOTE,
  };
}

/* ----------------------------------- performance ----------------------------------- */

function performanceView(sites: SiteAnalysis[]): PerformanceView | undefined {
  const lab: PerformanceView["lab"] = [];
  const field: Exclude<PerformanceView["field"], "unavailable"> = [];
  for (const a of sites) {
    for (const e of a.evidence) {
      if (e.kind === EK.LAB_PERF) {
        const l = e.payload as LabPerf;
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
          conditions: `${l.source === "psi" ? "PageSpeed Insights" : `Lighthouse ${l.lighthouseVersion}`}, ${l.conditions.throttling}${l.aggregate === "median" ? `, median of ${l.runs} runs` : ", single run"}`,
        });
      } else if (e.kind === EK.FIELD_PERF) {
        const f = e.payload as FieldPerf;
        field.push({ siteKey: a.siteKey, siteLabel: a.label, scope: f.scope, formFactor: f.formFactor, lcpMs: f.metrics.lcp.p75, inpMs: f.metrics.inp.p75, cls: f.metrics.cls.p75, passes: f.passesCoreWebVitals });
      }
    }
  }
  const subjectLab = lab.some((l) => l.siteKey === sites[0]?.siteKey);
  return {
    lab,
    field: field.length ? field : "unavailable",
    fieldNote: field.length
      ? "Field data comes from real Chrome users over the last 28 days (Chrome UX Report). Only sites with enough traffic appear."
      : "Field data from real visitors (Chrome UX Report) was not available. It covers only sites with enough Chrome traffic, and needs a Google API key to query.",
    labNote: subjectLab
      ? "Lab results are one controlled test under simulated conditions. They show how the page behaves, not how every visitor experiences it."
      : "No lab performance test could be completed for this site, so speed is not scored. A result is discarded when the page could not load completely, rather than reported.",
    accessibilityNote: "An automated scan finds only a share of accessibility problems. A clean result is not a statement of WCAG conformance.",
  };
}

/* ----------------------------------- narrative ----------------------------------- */

function limitationsOf(subject: SiteAnalysis, peers: PeerInput[]): string[] {
  const out: string[] = [];
  const s = subject.score;
  out.push(`${pct(s.coverage)} of the weighted checks could be measured for ${subject.label}.`);
  const seen = new Set<string>();
  for (const g of subject.gaps) {
    const k = `${g.capability}|${g.message}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const device = g.device ? ` (${g.device})` : "";
    out.push(`${g.capability === "crux" ? "Field performance" : g.capability === "pagespeed" ? "PageSpeed Insights" : g.capability === "lighthouse" ? "Lighthouse lab test" : g.capability === "accessibility" ? "Accessibility scan" : g.capability === "screenshot" ? "Screenshots" : "Crawl"}${device}: ${clean(g.message, 320)}`);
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
    .slice(0, 6)
    .forEach(([reason, v]) => out.push(`${v.n} check${v.n === 1 ? "" : "s"} not measured: ${reason}`));
  for (const p of peers) if (!p.analysis) out.push(`${p.selected.profile.name} was not compared: ${p.notComparableReason ?? "it could not be measured."}`);
  out.push(`The crawl read ${subject.crawl.pageCount} pages (limit ${subject.crawl.summary.limits.maxPages}) and does not run JavaScript, so content added only after load is not seen by the page checks.`);
  out.push("Every result is a single point in time. Scores can move as the site or its competitors change.");
  return out;
}

function headlineOf(subject: SiteAnalysis, view: ScoreView, cmp: Comparison | undefined, opps: Opportunity[], peerCount: number): ReportDocument["headline"] {
  const s = subject.score;
  const industry = INDUSTRY_LABELS[subject.classification.industry] ?? "business";
  const measured = view.categories.filter((c) => c.score !== null);
  const summaryParts: string[] = [];
  if (s.overall !== null && s.band) {
    summaryParts.push(`${subject.label} scores ${s.overall} out of 100 on the KIJA Digital Growth Score (${s.band.label}).`);
  } else {
    summaryParts.push(`${subject.label} was not given an overall score: only ${pct(s.coverage)} of the weighted checks could be measured, and the minimum is ${pct(METHODOLOGY.minOverallCoverage)}. What was measured is reported below.`);
  }
  if (cmp && peerCount > 0) {
    const strongest = cmp.sites.find((x) => x.key === cmp.strongestPeerKey);
    summaryParts.push(`It was compared with ${peerCount} comparable ${industry.toLowerCase()} brand${peerCount === 1 ? "" : "s"} on ${cmp.sharedRuleCount} shared checks: it leads on ${cmp.summary.subjectLeads}, trails on ${cmp.summary.subjectTrails} and ties on ${cmp.summary.ties}.${strongest ? ` The strongest comparable is ${strongest.label}.` : ""}`);
  }
  const strengths: string[] = [];
  for (const c of measured.filter((x) => (x.score ?? 0) >= 70).sort((a, b) => (b.score ?? 0) - (a.score ?? 0)).slice(0, 2)) strengths.push(`${c.label} is solid at ${Math.round(c.score ?? 0)} out of 100.`);
  const wins = s.rules.filter((r) => r.status === "scored" && (r.score ?? 0) >= 0.95 && r.measuredLabel).sort((a, b) => b.weight - a.weight).slice(0, 3);
  for (const r of wins) strengths.push(`${r.title}: ${sentence(clean(r.measuredLabel ?? "", 150))}`);
  // Check title, then what was found, then how peers do (only if peers were compared), then the effort.
  const opportunities = opps.slice(0, 4).map((o) => {
    const found = o.worst.measuredLabel ? `${o.title}: ${sentence(clean(o.worst.measuredLabel, 170))}` : sentence(o.title);
    return [found, o.peerNote, `Effort: ${o.effort}.`].filter(Boolean).join(" ");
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

  const deriveInput = {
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
  notices.push({ level: "info", area: "comparison", text: FAIRNESS_NOTE });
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
    headline: headlineOf(subject, view, cmp, opps, compared.length),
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
    limitations: limitationsOf(subject, peers),
    internal: internalOf(subject, opps, view),
  };
  return doc;
}
