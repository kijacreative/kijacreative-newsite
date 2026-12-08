import { bandFor } from "./engine";
import { CATEGORY_IDS, type CategoryId, type GroupId, type IndustryProfile, type RuleResult, type ScoreBand, type SiteScore } from "./types";
import { METHODOLOGY } from "./methodology";
import { distinctObservations, observationOf } from "./observations";

/**
 * Like-for-like comparison. Two sites are only compared on checks that BOTH
 * (all) have measured under matching test conditions, with the subject's
 * weights applied to everyone. A peer we could not measure well enough
 * (for example a store behind bot protection) is listed as not comparable
 * rather than being scored on whatever happened to load.
 */

export type CompareSite = { key: string; label: string; role: "subject" | "peer"; score: SiteScore };

export type CompareOptions = {
  /** The subject's industry profile; its weights are applied to every site. */
  profile: IndustryProfile;
  /** A peer must share at least this fraction of the subject's measured checks. */
  minSharedRatio?: number;
  /** And at least this many checks in absolute terms. */
  minSharedRules?: number;
  /** Scores within this distance are treated as a tie (0..1). */
  tieEpsilon?: number;
};

export type ComparisonCell = { score: number; measuredLabel: string; confidence: number; severity: RuleResult["severity"] };

export type ComparisonRow = {
  comparabilityKey: string;
  ruleId: string;
  title: string;
  category: CategoryId;
  group: GroupId;
  weight: number;
  /** Rules that look at the same thing share this, so tallies of checks can count it once. */
  observation: string;
  conditions: string;
  cells: Record<string, ComparisonCell>;
  leaderKeys: string[];
  /** Subject score minus the best peer score. Positive: the subject leads. */
  subjectDelta: number;
  subjectOutcome: "leads" | "trails" | "ties";
  subjectRank: number;
};

export type ComparedSite = {
  key: string;
  label: string;
  role: "subject" | "peer";
  included: boolean;
  exclusionReason: string | null;
  sharedRules: number;
  overall: number | null;
  band: ScoreBand | null;
  categories: Record<CategoryId, number | null>;
  /** The site's own full score, for reference. Not comparable across sites with different coverage. */
  ownOverall: number | null;
  rank: number | null;
};

export type ExcludedCheck = { comparabilityKey: string; title: string; category: CategoryId; reason: "not_scored_for_all" | "condition_mismatch"; siteKeys: string[] };

/**
 * How much of a category the comparison could use. A category built from too few shared checks is "not compared",
 * which is a different thing from "not measured": the subject's own score for it can exist while the comparison
 * has nothing fair to say.
 */
export type CategoryComparison = {
  /** Checks of this category that every compared site had, under matching conditions. */
  sharedChecks: number;
  /** Checks of this category that apply to the subject and were scored or could have been. */
  applicableChecks: number;
  /** Share of the category's weight the shared checks carry. */
  coverage: number;
  /** Whether that is enough to publish a score for the category. */
  compared: boolean;
  /** Sites with no scored result for checks the others had, with how many, most first. */
  missingOn: Array<{ siteKey: string; checks: number }>;
  /** Sites that did score checks the others had, but under different test conditions, with how many, most first. */
  mismatchedOn: Array<{ siteKey: string; checks: number }>;
};

export type Comparison = {
  methodologyVersion: string;
  profileId: string;
  sites: ComparedSite[];
  rows: ComparisonRow[];
  excluded: ExcludedCheck[];
  categories: Record<CategoryId, CategoryComparison>;
  sharedRuleCount: number;
  /** The shared checks counted once per thing observed: what a tally of "checks" should use. */
  sharedObservationCount: number;
  subjectRuleCount: number;
  /** Share of the weighted checks the shared set covers, and whether that is enough to publish an overall figure per site. */
  sharedCoverage: number;
  overallPublishable: boolean;
  strongestPeerKey: string | null;
  summary: { subjectLeads: number; subjectTrails: number; ties: number };
};

const key = (r: RuleResult) => r.comparabilityKey;

export function compareSites(sites: CompareSite[], opts: CompareOptions): Comparison {
  const subject = sites.find((s) => s.role === "subject");
  if (!subject) throw new Error("compareSites needs exactly one subject");
  const minRatio = opts.minSharedRatio ?? 0.6;
  const minRules = opts.minSharedRules ?? 8;
  const eps = opts.tieEpsilon ?? 0.05;

  const scoredMap = (s: CompareSite) => new Map(s.score.rules.filter((r) => r.status === "scored").map((r) => [key(r), r] as const));
  const maps = new Map(sites.map((s) => [s.key, scoredMap(s)] as const));
  const subjectMap = maps.get(subject.key)!;

  // 1. Is each peer comparable at all?
  const notComparable = new Map<string, string>();
  for (const s of sites) {
    if (s.role === "subject") continue;
    const m = maps.get(s.key)!;
    let shared = 0;
    for (const [k, r] of subjectMap) {
      const p = m.get(k);
      if (p && p.conditions === r.conditions) shared++;
    }
    const ratio = subjectMap.size ? shared / subjectMap.size : 0;
    if (shared < minRules || ratio < minRatio) {
      notComparable.set(s.key, `Only ${shared} of ${subjectMap.size} checks could be measured on both sites under matching conditions, so a fair comparison is not possible.`);
    }
  }
  const included = sites.filter((s) => !notComparable.has(s.key));

  // 2. Shared checks across all included sites, with matching conditions.
  const sharedKeys: string[] = [];
  const excluded: ExcludedCheck[] = [];
  for (const [k, r] of subjectMap) {
    const missing = included.filter((s) => !maps.get(s.key)!.has(k)).map((s) => s.key);
    if (missing.length) {
      excluded.push({ comparabilityKey: k, title: r.title, category: r.category, reason: "not_scored_for_all", siteKeys: missing });
      continue;
    }
    const mismatched = included.filter((s) => maps.get(s.key)!.get(k)!.conditions !== r.conditions).map((s) => s.key);
    if (mismatched.length) {
      excluded.push({ comparabilityKey: k, title: r.title, category: r.category, reason: "condition_mismatch", siteKeys: mismatched });
      continue;
    }
    sharedKeys.push(k);
  }
  sharedKeys.sort((a, b) => {
    const ra = subjectMap.get(a)!;
    const rb = subjectMap.get(b)!;
    return CATEGORY_IDS.indexOf(ra.category) - CATEGORY_IDS.indexOf(rb.category) || (ra.ruleId < rb.ruleId ? -1 : 1);
  });

  // 3. Rows.
  const rows: ComparisonRow[] = sharedKeys.map((k) => {
    const sr = subjectMap.get(k)!;
    const cells: Record<string, ComparisonCell> = {};
    for (const s of included) {
      const r = maps.get(s.key)!.get(k)!;
      cells[s.key] = { score: r.score as number, measuredLabel: r.measuredLabel ?? "", confidence: r.confidence ?? 0, severity: r.severity };
    }
    const best = Math.max(...Object.values(cells).map((c) => c.score));
    const leaderKeys = Object.entries(cells).filter(([, c]) => best - c.score <= eps).map(([sk]) => sk);
    const bestPeer = Math.max(...Object.entries(cells).filter(([sk]) => sk !== subject.key).map(([, c]) => c.score), -Infinity);
    const subjectScore = cells[subject.key].score;
    const delta = Number.isFinite(bestPeer) ? subjectScore - bestPeer : 0;
    const rank = 1 + Object.entries(cells).filter(([sk, c]) => sk !== subject.key && c.score - subjectScore > eps).length;
    return {
      comparabilityKey: k,
      ruleId: sr.ruleId,
      title: sr.title,
      category: sr.category,
      group: sr.group,
      weight: sr.weight,
      observation: observationOf(sr.signalFamily, sr.ruleId),
      conditions: sr.conditions,
      cells,
      leaderKeys,
      subjectDelta: delta,
      subjectOutcome: delta > eps ? "leads" : delta < -eps ? "trails" : "ties",
      subjectRank: rank,
    };
  });

  // 4. Like-for-like category and overall scores, same weights for everyone. The same minimum-coverage rule that
  // withholds a site's own score applies here: a category built from a couple of shared checks, or an overall built
  // from too little of the weight, is not published, because a number that looks complete would mislead.
  const applicableWeight = (cat: CategoryId) => subject.score.rules.filter((r) => r.category === cat && (r.status === "scored" || r.status === "unavailable")).reduce((s, r) => s + r.weight, 0);
  const sharedCoverage = (cat: CategoryId): number => {
    const total = applicableWeight(cat);
    return total > 0 ? rows.filter((r) => r.category === cat).reduce((s, r) => s + r.weight, 0) / total : 0;
  };
  const catScore = (siteKey: string, cat: CategoryId): number | null => {
    const rs = rows.filter((r) => r.category === cat);
    const w = rs.reduce((s, r) => s + r.weight, 0);
    if (!w || sharedCoverage(cat) < METHODOLOGY.minCategoryCoverage) return null;
    return Math.round((100 * rs.reduce((s, r) => s + r.weight * r.cells[siteKey].score, 0)) / w * 10) / 10;
  };
  // Share of the profile's weight that the published categories carry, each scaled by its own coverage.
  const weightTotal = CATEGORY_IDS.reduce((sum, c) => sum + opts.profile.categoryWeights[c], 0);
  const overallCoverage = weightTotal > 0 ? CATEGORY_IDS.filter((c) => sharedCoverage(c) >= METHODOLOGY.minCategoryCoverage).reduce((sum, c) => sum + opts.profile.categoryWeights[c] * Math.min(1, sharedCoverage(c)), 0) / weightTotal : 0;
  const overallPublishable = overallCoverage >= METHODOLOGY.minOverallCoverage;
  const categoryComparison = Object.fromEntries(
    CATEGORY_IDS.map((c) => {
      const missing = new Map<string, number>();
      const mismatched = new Map<string, number>();
      for (const x of excluded) {
        if (x.category !== c) continue;
        const into = x.reason === "not_scored_for_all" ? missing : mismatched;
        for (const sk of x.siteKeys) into.set(sk, (into.get(sk) ?? 0) + 1);
      }
      const mostFirst = (m: Map<string, number>) => [...m.entries()].map(([siteKey, checks]) => ({ siteKey, checks })).sort((a, b) => b.checks - a.checks || (a.siteKey < b.siteKey ? -1 : 1));
      const entry: CategoryComparison = {
        sharedChecks: rows.filter((r) => r.category === c).length,
        applicableChecks: subject.score.rules.filter((r) => r.category === c && (r.status === "scored" || r.status === "unavailable")).length,
        coverage: Math.round(sharedCoverage(c) * 1000) / 1000,
        compared: sharedCoverage(c) >= METHODOLOGY.minCategoryCoverage && rows.some((r) => r.category === c),
        missingOn: mostFirst(missing),
        mismatchedOn: mostFirst(mismatched),
      };
      return [c, entry] as const;
    }),
  ) as Record<CategoryId, CategoryComparison>;
  const comparedSites: ComparedSite[] = sites.map((s) => {
    const inc = !notComparable.has(s.key);
    const categories = Object.fromEntries(CATEGORY_IDS.map((c) => [c, inc ? catScore(s.key, c) : null])) as Record<CategoryId, number | null>;
    const present = CATEGORY_IDS.filter((c) => categories[c] !== null);
    const w = present.reduce((sum, c) => sum + opts.profile.categoryWeights[c], 0);
    const overall = inc && overallPublishable && w > 0 ? Math.round(present.reduce((sum, c) => sum + opts.profile.categoryWeights[c] * (categories[c] as number), 0) / w) : null;
    return {
      key: s.key,
      label: s.label,
      role: s.role,
      included: inc,
      exclusionReason: notComparable.get(s.key) ?? null,
      sharedRules: inc ? sharedKeys.length : 0,
      overall,
      band: overall === null ? null : bandFor(overall, METHODOLOGY),
      categories,
      ownOverall: s.score.overall,
      rank: null,
    };
  });
  const ranked = comparedSites.filter((c) => c.overall !== null).sort((a, b) => (b.overall as number) - (a.overall as number));
  ranked.forEach((c, i) => {
    c.rank = i > 0 && c.overall === ranked[i - 1].overall ? ranked[i - 1].rank : i + 1;
  });
  const strongestPeer = ranked.find((c) => c.role === "peer");
  const distinct = distinctObservations(rows);

  return {
    methodologyVersion: subject.score.methodologyVersion,
    profileId: opts.profile.id,
    sites: comparedSites,
    rows,
    excluded,
    categories: categoryComparison,
    sharedRuleCount: sharedKeys.length,
    sharedObservationCount: distinct.length,
    subjectRuleCount: subjectMap.size,
    sharedCoverage: Math.round(overallCoverage * 1000) / 1000,
    overallPublishable,
    strongestPeerKey: strongestPeer?.key ?? null,
    summary: {
      subjectLeads: distinct.filter((r) => r.subjectOutcome === "leads").length,
      subjectTrails: distinct.filter((r) => r.subjectOutcome === "trails").length,
      ties: distinct.filter((r) => r.subjectOutcome === "ties").length,
    },
  };
}
