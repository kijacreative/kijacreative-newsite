import { EvidenceBundle } from "../core/evidence";
import type { DataMode } from "../core/provenance";
import { METHODOLOGY } from "./methodology";
import {
  CATEGORY_IDS,
  GROUP_IDS,
  type CategoryId,
  type CategoryScore,
  type GroupScore,
  type Impact,
  type IndustryProfile,
  type Methodology,
  type RuleContext,
  type RuleDef,
  type RuleOutcome,
  type RuleResult,
  type ScoreBand,
  type Severity,
  type SiteContext,
  type SiteScore,
} from "./types";
import { clamp01 } from "./helpers";

/**
 * Deterministic scoring. Pure: the same rules, evidence, profile and `now`
 * always yield the same score. No network, no randomness, no model calls.
 * AI may help classify or interpret evidence upstream; it never touches a number here.
 */

export class RegistryError extends Error {}

/** Throws if the rule set could double count a signal or is malformed. Run in tests and at startup. */
export function validateRegistry(rules: RuleDef[]): void {
  const ids = new Set<string>();
  const familyCategory = new Map<string, CategoryId>();
  for (const r of rules) {
    if (ids.has(r.id)) throw new RegistryError(`Duplicate rule id ${r.id}`);
    ids.add(r.id);
    if (!(r.weight > 0)) throw new RegistryError(`Rule ${r.id} needs a positive weight`);
    if (!CATEGORY_IDS.includes(r.category)) throw new RegistryError(`Rule ${r.id} has unknown category ${r.category}`);
    if (!GROUP_IDS.includes(r.group)) throw new RegistryError(`Rule ${r.id} has unknown group ${r.group}`);
    if (!r.methodology.trim() || !r.source.trim()) throw new RegistryError(`Rule ${r.id} must state methodology and source`);
    const seen = familyCategory.get(r.signalFamily);
    if (seen && seen !== r.category) {
      throw new RegistryError(`Signal family "${r.signalFamily}" is claimed by both ${seen} and ${r.category}: that would double count`);
    }
    familyCategory.set(r.signalFamily, r.category);
  }
}

export function validateProfile(profile: IndustryProfile, rules: RuleDef[]): void {
  const sum = CATEGORY_IDS.reduce((s, c) => s + (profile.categoryWeights[c] ?? 0), 0);
  if (Math.abs(sum - 100) > 1e-9) throw new RegistryError(`Profile ${profile.id} weights sum to ${sum}, expected 100`);
  const ids = new Set(rules.map((r) => r.id));
  for (const id of Object.keys(profile.ruleWeightMultipliers ?? {})) {
    if (!ids.has(id)) throw new RegistryError(`Profile ${profile.id} references unknown rule ${id}`);
    if (!((profile.ruleWeightMultipliers ?? {})[id] > 0)) throw new RegistryError(`Profile ${profile.id} multiplier for ${id} must be > 0 (use disabledRules to exclude)`);
  }
  for (const id of Object.keys(profile.disabledRules ?? {})) {
    if (!ids.has(id)) throw new RegistryError(`Profile ${profile.id} disables unknown rule ${id}`);
  }
}

const IMPACT_FACTOR: Record<Impact, number> = { minor: 0.6, moderate: 0.85, major: 1 };

/**
 * Severity from how far short the rule fell and how much the rule matters. "Critical" is reserved for
 * a major-impact rule that almost entirely fails: a moderate rule at zero is "high", not critical.
 */
export function severityFor(score: number, impact: Impact): Severity {
  const gap = 1 - score;
  if (gap < 0.15) return "info";
  const s = gap * IMPACT_FACTOR[impact];
  if (s >= 0.9) return "critical";
  if (s >= 0.5) return "high";
  if (s >= 0.3) return "medium";
  return "low";
}

export function bandFor(score: number, methodology: Methodology = METHODOLOGY): ScoreBand {
  const sorted = [...methodology.bands].sort((a, b) => b.min - a.min);
  return sorted.find((b) => score >= b.min) ?? sorted[sorted.length - 1];
}

export type ScoreInput = {
  rules: RuleDef[];
  bundle: EvidenceBundle;
  site: SiteContext;
  profile: IndustryProfile;
  /** ISO timestamp, injected so scoring is reproducible. */
  now: string;
  methodology?: Methodology;
};

function emptyResult(def: RuleDef, weight: number, now: string): RuleResult {
  return {
    ruleId: def.id,
    ruleVersion: def.version,
    category: def.category,
    group: def.group,
    title: def.title,
    weight,
    signalFamily: def.signalFamily,
    status: "unavailable",
    score: null,
    points: null,
    measured: null,
    measuredLabel: null,
    methodology: def.methodology,
    source: def.source,
    evidenceIds: [],
    affectedUrls: [],
    timestamp: now,
    confidence: null,
    applicable: true,
    applicabilityReason: null,
    severity: "info",
    recommendation: null,
    reason: null,
    conditions: "",
    comparabilityKey: def.comparabilityKey ?? def.id,
    dataModes: [],
  };
}

export function evaluateRule(def: RuleDef, ctx: RuleContext, profile: IndustryProfile): RuleResult {
  const weight = def.weight * (profile.ruleWeightMultipliers?.[def.id] ?? 1);
  const base = emptyResult(def, weight, ctx.now);

  const disabled = profile.disabledRules?.[def.id];
  if (disabled) return { ...base, status: "not_applicable", applicable: false, applicabilityReason: disabled, reason: disabled };

  let outcome: RuleOutcome;
  try {
    const app = def.applicability?.(ctx);
    if (app && !app.applies) return { ...base, status: "not_applicable", applicable: false, applicabilityReason: app.reason, reason: app.reason };
    outcome = def.evaluate(ctx);
  } catch (e) {
    // A throwing rule must never fabricate a number. It is reported as unavailable and a test fails loudly.
    return { ...base, status: "unavailable", reason: `Rule error: ${(e as Error).message}` };
  }

  if (outcome.status === "not_applicable") {
    return { ...base, status: "not_applicable", applicable: false, applicabilityReason: outcome.reason, reason: outcome.reason };
  }
  if (outcome.status === "unavailable") return { ...base, status: "unavailable", reason: outcome.reason };

  if (!Number.isFinite(outcome.score)) return { ...base, status: "unavailable", reason: "Rule produced a non-numeric score" };
  const score = clamp01(outcome.score);
  const modes = new Set<DataMode>();
  for (const id of outcome.evidenceIds) {
    const rec = ctx.bundle.records.find((r) => r.id === id);
    if (rec) modes.add(rec.provenance.mode);
  }
  const confidence = clamp01(outcome.confidence);
  const result: RuleResult = {
    ...base,
    status: "scored",
    score,
    points: score * weight,
    measured: outcome.measured,
    measuredLabel: outcome.measuredLabel,
    evidenceIds: [...outcome.evidenceIds],
    affectedUrls: [...new Set(outcome.affectedUrls)].sort(),
    confidence: modes.has("demo") ? 0 : confidence,
    severity: severityFor(score, def.impact),
    conditions: outcome.conditions ?? "",
    dataModes: [...modes].sort(),
  };
  result.recommendation = score < 1 ? def.recommend(outcome) : null;
  return result;
}

function weightedMean(items: Array<{ w: number; v: number }>): number | null {
  const w = items.reduce((s, i) => s + i.w, 0);
  return w > 0 ? items.reduce((s, i) => s + i.w * i.v, 0) / w : null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function aggregate(results: RuleResult[], profile: IndustryProfile, siteKey: string, now: string, methodology: Methodology = METHODOLOGY): SiteScore {
  const categories: CategoryScore[] = CATEGORY_IDS.map((id) => {
    const rs = results.filter((r) => r.category === id);
    const scored = rs.filter((r) => r.status === "scored");
    const unavailable = rs.filter((r) => r.status === "unavailable");
    const na = rs.filter((r) => r.status === "not_applicable");
    const scoredW = scored.reduce((s, r) => s + r.weight, 0);
    const applicableW = scoredW + unavailable.reduce((s, r) => s + r.weight, 0);
    const coverage = applicableW > 0 ? scoredW / applicableW : 0;
    let score: number | null = null;
    let suppressedReason: string | null = null;
    if (applicableW === 0) suppressedReason = "No checks in this category apply to this business";
    else if (coverage < methodology.minCategoryCoverage) {
      suppressedReason = `Only ${Math.round(coverage * 100)}% of applicable checks could be measured, so no score is shown`;
    } else {
      score = round1((100 * scored.reduce((s, r) => s + (r.points ?? 0), 0)) / scoredW);
    }
    return {
      id,
      label: methodology.categoryLabels[id],
      weight: profile.categoryWeights[id],
      score,
      coverage,
      confidence: weightedMean(scored.map((r) => ({ w: r.weight, v: r.confidence ?? 0 }))),
      scoredCount: scored.length,
      unavailableCount: unavailable.length,
      notApplicableCount: na.length,
      suppressedReason,
    };
  });

  const groups: GroupScore[] = GROUP_IDS.map((id) => {
    const rs = results.filter((r) => r.group === id);
    const scored = rs.filter((r) => r.status === "scored");
    const unavailable = rs.filter((r) => r.status === "unavailable");
    const scoredW = scored.reduce((s, r) => s + r.weight, 0);
    const applicableW = scoredW + unavailable.reduce((s, r) => s + r.weight, 0);
    const coverage = applicableW > 0 ? scoredW / applicableW : 0;
    const publishable = applicableW > 0 && coverage >= methodology.minCategoryCoverage;
    return {
      id,
      score: publishable ? round1((100 * scored.reduce((s, r) => s + (r.points ?? 0), 0)) / scoredW) : null,
      coverage,
      scoredCount: scored.length,
      unavailableCount: unavailable.length,
    };
  });

  // Categories where nothing applies are excluded from the denominator; they are not zero.
  const inPlay = categories.filter((c) => c.suppressedReason !== "No checks in this category apply to this business");
  const totalW = inPlay.reduce((s, c) => s + c.weight, 0);
  const scoredCats = inPlay.filter((c) => c.score !== null);
  const scoredW = scoredCats.reduce((s, c) => s + c.weight, 0);
  const coverage = totalW > 0 ? inPlay.reduce((s, c) => s + (c.score === null ? 0 : c.weight * c.coverage), 0) / totalW : 0;

  let overall: number | null = null;
  let band: ScoreBand | null = null;
  let overallSuppressedReason: string | null = null;
  if (scoredW === 0 || coverage < methodology.minOverallCoverage) {
    overallSuppressedReason = `Only ${Math.round(coverage * 100)}% of the score's weight could be backed by measured checks (minimum ${Math.round(methodology.minOverallCoverage * 100)}%), so no overall score is shown`;
  } else {
    overall = Math.round(scoredCats.reduce((s, c) => s + c.weight * (c.score as number), 0) / scoredW);
    band = bandFor(overall, methodology);
  }

  const scored = results.filter((r) => r.status === "scored");
  const meanConfidence = weightedMean(scored.map((r) => ({ w: r.weight, v: r.confidence ?? 0 })));
  const modes = new Set<DataMode>();
  for (const r of scored) r.dataModes.forEach((m) => modes.add(m));
  // Demo fixtures must never read as a trustworthy measurement, however few rules they touch.
  const DEMO_CONFIDENCE_CAP = 0.4;
  const rawConfidence = overall === null || meanConfidence === null ? null : coverage * meanConfidence;
  const confidence = rawConfidence === null ? null : modes.has("demo") ? Math.min(rawConfidence, DEMO_CONFIDENCE_CAP) : rawConfidence;

  return {
    methodologyVersion: methodology.version,
    profileId: profile.id,
    profileVersion: profile.version,
    computedAt: now,
    siteKey,
    overall,
    band,
    partial: overall !== null && (coverage < 0.999 || scoredCats.length < inPlay.length),
    overallSuppressedReason,
    coverage,
    confidence,
    confidenceLabel: confidence === null ? null : confidence >= methodology.confidenceLabels.high ? "high" : confidence >= methodology.confidenceLabels.medium ? "medium" : "low",
    categories,
    groups,
    rules: results,
    isLive: !modes.has("demo"),
    dataModes: [...modes].sort(),
  };
}

export function scoreSite(input: ScoreInput): SiteScore {
  const { rules, bundle, site, profile, now } = input;
  const methodology = input.methodology ?? METHODOLOGY;
  const ctx: RuleContext = { bundle, site, now };
  const results = rules
    .map((def) => evaluateRule(def, ctx, profile))
    .sort((a, b) => CATEGORY_IDS.indexOf(a.category) - CATEGORY_IDS.indexOf(b.category) || (a.ruleId < b.ruleId ? -1 : 1));
  return aggregate(results, profile, site.siteKey, now, methodology);
}
