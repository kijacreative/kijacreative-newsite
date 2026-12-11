import { describe, expect, it } from "vitest";
import { EvidenceBundle } from "@/engine/core/evidence";
import type { Evidence } from "@/engine/core/evidence-kinds";
import { EK } from "@/engine/core/evidence-kinds";
import { BASE_WEIGHTS, METHODOLOGY } from "@/engine/scoring/methodology";
import { RegistryError, bandFor, scoreSite, severityFor, validateProfile, validateRegistry } from "@/engine/scoring/engine";
import { compareSites } from "@/engine/scoring/compare";
import { CATEGORY_IDS, type IndustryProfile, type RuleDef, type SiteContext } from "@/engine/scoring/types";

const NOW = "2026-12-07T12:00:00.000Z";
const site = (key: string): SiteContext => ({ siteKey: key, label: key, domain: `${key}.test`, industry: "ecommerce_apparel", businessModel: "national_ecommerce" });
const profile: IndustryProfile = { id: "ecommerce_apparel", label: "t", version: "1", categoryWeights: { ...BASE_WEIGHTS }, rationale: "test" };

function rule(over: Partial<RuleDef> & Pick<RuleDef, "id" | "category">, score: number | "na" | "unavailable" = 1, extra: { conditions?: string; evidenceIds?: string[] } = {}): RuleDef {
  return {
    version: 1,
    group: "readiness",
    title: over.id,
    weight: 1,
    impact: "moderate",
    signalFamily: over.id,
    methodology: "test method",
    source: "test",
    needs: [],
    recommend: () => `fix ${over.id}`,
    evaluate: () =>
      score === "na"
        ? { status: "not_applicable", reason: "n/a here" }
        : score === "unavailable"
          ? { status: "unavailable", reason: "no data" }
          : { status: "scored", score, measured: score, measuredLabel: `m=${score}`, evidenceIds: extra.evidenceIds ?? [], affectedUrls: [], confidence: 1, conditions: extra.conditions },
    ...over,
  } as RuleDef;
}
const bundle = (records: Evidence[] = []) => new EvidenceBundle(records);

/** One scored rule per category so every category has data. */
const fullRules = (score: number): RuleDef[] => CATEGORY_IDS.map((c) => rule({ id: `${c}.x`, category: c }, score));

describe("registry validation", () => {
  it("rejects duplicate ids", () => {
    expect(() => validateRegistry([rule({ id: "a", category: "seo" }), rule({ id: "a", category: "seo" })])).toThrow(RegistryError);
  });
  it("rejects a signal family claimed by two categories (double counting)", () => {
    const a = rule({ id: "seo.title", category: "seo", signalFamily: "title" });
    const b = rule({ id: "aeo.title", category: "aeo", signalFamily: "title" });
    expect(() => validateRegistry([a, b])).toThrow(/double count/);
  });
  it("allows several rules of one family inside one category", () => {
    expect(() => validateRegistry([rule({ id: "seo.t1", category: "seo", signalFamily: "t" }), rule({ id: "seo.t2", category: "seo", signalFamily: "t" })])).not.toThrow();
  });
  it("rejects rules without methodology and source", () => {
    expect(() => validateRegistry([rule({ id: "x", category: "seo", methodology: " " })])).toThrow();
  });
  it("profile weights must sum to 100 and may not reference unknown rules", () => {
    const rules = [rule({ id: "seo.a", category: "seo" })];
    expect(() => validateProfile({ ...profile, categoryWeights: { ...BASE_WEIGHTS, seo: 30 } }, rules)).toThrow(/sum/);
    expect(() => validateProfile({ ...profile, ruleWeightMultipliers: { nope: 2 } }, rules)).toThrow(/unknown/);
    expect(() => validateProfile({ ...profile, ruleWeightMultipliers: { "seo.a": 0 } }, rules)).toThrow(/> 0/);
    expect(() => validateProfile(profile, rules)).not.toThrow();
  });
});

describe("base methodology", () => {
  it("weights are the specified 25/15/10/10/15/15/10 and sum to 100", () => {
    expect(BASE_WEIGHTS).toEqual({ seo: 25, technical: 15, aeo: 10, geo: 10, design: 15, conversion: 15, authority: 10 });
    expect(Object.values(BASE_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
  });
  it("bands match the published thresholds", () => {
    expect(bandFor(100).id).toBe("exceptional");
    expect(bandFor(90).id).toBe("exceptional");
    expect(bandFor(89).id).toBe("strong");
    expect(bandFor(80).id).toBe("strong");
    expect(bandFor(79).id).toBe("competitive");
    expect(bandFor(65).id).toBe("competitive");
    expect(bandFor(64).id).toBe("significant_opportunities");
    expect(bandFor(50).id).toBe("significant_opportunities");
    expect(bandFor(49).id).toBe("substantial_weaknesses");
    expect(bandFor(0).label).toBe("Substantial digital weaknesses");
  });
});

describe("deterministic scoring", () => {
  it("is a pure function: identical inputs give identical output", () => {
    const rules = fullRules(0.73);
    const a = scoreSite({ rules, bundle: bundle(), site: site("a"), profile, now: NOW });
    const b = scoreSite({ rules, bundle: bundle(), site: site("a"), profile, now: NOW });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(a.overall).toBe(73);
    expect(a.methodologyVersion).toBe(METHODOLOGY.version);
    expect(a.band?.id).toBe("competitive");
  });

  it("applies industry weights to categories", () => {
    const rules = [
      ...CATEGORY_IDS.filter((c) => c !== "seo" && c !== "design").map((c) => rule({ id: `${c}.x`, category: c }, 0.5)),
      rule({ id: "seo.x", category: "seo" }, 1),
      rule({ id: "design.x", category: "design" }, 0),
    ];
    const base = scoreSite({ rules, bundle: bundle(), site: site("a"), profile, now: NOW });
    const designHeavy = scoreSite({ rules, bundle: bundle(), site: site("a"), profile: { ...profile, categoryWeights: { ...BASE_WEIGHTS, seo: 10, design: 30 } }, now: NOW });
    expect(designHeavy.overall).toBeLessThan(base.overall as number);
  });

  it("applies rule weight multipliers inside a category", () => {
    const rules = [rule({ id: "seo.a", category: "seo" }, 1), rule({ id: "seo.b", category: "seo" }, 0)];
    const even = scoreSite({ rules, bundle: bundle(), site: site("a"), profile, now: NOW });
    const tilted = scoreSite({ rules, bundle: bundle(), site: site("a"), profile: { ...profile, ruleWeightMultipliers: { "seo.a": 3 } }, now: NOW });
    expect(even.categories[0].score).toBe(50);
    expect(tilted.categories[0].score).toBe(75);
  });

  it("missing data is unavailable, not zero", () => {
    const rules = [...fullRules(0.8).slice(0, 6), rule({ id: "authority.x", category: "authority" }, "unavailable")];
    const s = scoreSite({ rules, bundle: bundle(), site: site("a"), profile, now: NOW });
    const auth = s.categories.find((c) => c.id === "authority")!;
    expect(auth.score).toBeNull();
    expect(auth.suppressedReason).toMatch(/could be measured/);
    // the other six categories are all 80, so the overall must stay 80 rather than being dragged down by a zero
    expect(s.overall).toBe(80);
    expect(s.partial).toBe(true);
    expect(s.rules.find((r) => r.ruleId === "authority.x")!.score).toBeNull();
  });

  it("excludes not-applicable checks from the denominator and reports them", () => {
    const rules = [rule({ id: "seo.a", category: "seo" }, 1), rule({ id: "seo.b", category: "seo" }, "na")];
    const s = scoreSite({ rules, bundle: bundle(), site: site("a"), profile, now: NOW });
    const seo = s.categories[0];
    expect(seo.score).toBe(100);
    expect(seo.notApplicableCount).toBe(1);
    expect(s.rules.find((r) => r.ruleId === "seo.b")).toMatchObject({ status: "not_applicable", applicable: false, reason: "n/a here" });
  });

  it("a category whose rules are all not applicable leaves the denominator instead of scoring zero", () => {
    const rules = [...CATEGORY_IDS.filter((c) => c !== "geo").map((c) => rule({ id: `${c}.x`, category: c }, 0.9)), rule({ id: "geo.x", category: "geo" }, "na")];
    const s = scoreSite({ rules, bundle: bundle(), site: site("a"), profile, now: NOW });
    expect(s.overall).toBe(90);
    expect(s.partial).toBe(false);
  });

  it("industry profiles can mark a rule not applicable", () => {
    const rules = [rule({ id: "seo.a", category: "seo" }, 1), rule({ id: "seo.menu", category: "seo" }, 0)];
    const s = scoreSite({ rules, bundle: bundle(), site: site("a"), profile: { ...profile, disabledRules: { "seo.menu": "Menus do not apply to this industry" } }, now: NOW });
    expect(s.categories[0].score).toBe(100);
    expect(s.rules.find((r) => r.ruleId === "seo.menu")!.reason).toMatch(/do not apply/);
  });

  it("suppresses the overall score when coverage is too low", () => {
    const rules = [rule({ id: "seo.x", category: "seo" }, 0.9), ...CATEGORY_IDS.filter((c) => c !== "seo").map((c) => rule({ id: `${c}.x`, category: c }, "unavailable"))];
    const s = scoreSite({ rules, bundle: bundle(), site: site("a"), profile, now: NOW });
    expect(s.overall).toBeNull();
    expect(s.band).toBeNull();
    expect(s.overallSuppressedReason).toMatch(/no overall score/);
    expect(s.confidence).toBeNull();
  });

  it("reports coverage and a confidence label", () => {
    const s = scoreSite({ rules: fullRules(0.9), bundle: bundle(), site: site("a"), profile, now: NOW });
    expect(s.coverage).toBe(1);
    expect(s.confidence).toBe(1);
    expect(s.confidenceLabel).toBe("high");
  });

  it("a throwing rule becomes unavailable and never fabricates a score", () => {
    const boom = rule({ id: "seo.boom", category: "seo", evaluate: () => { throw new Error("kaput"); } });
    const s = scoreSite({ rules: [boom, rule({ id: "seo.ok", category: "seo" }, 1)], bundle: bundle(), site: site("a"), profile, now: NOW });
    const r = s.rules.find((x) => x.ruleId === "seo.boom")!;
    expect(r.status).toBe("unavailable");
    expect(r.reason).toMatch(/kaput/);
  });

  it("clamps out-of-range scores and rejects NaN", () => {
    const hi = rule({ id: "seo.hi", category: "seo", evaluate: () => ({ status: "scored", score: 7, measured: 1, measuredLabel: "x", evidenceIds: [], affectedUrls: [], confidence: 9 }) });
    const nan = rule({ id: "seo.nan", category: "seo", evaluate: () => ({ status: "scored", score: NaN, measured: 1, measuredLabel: "x", evidenceIds: [], affectedUrls: [], confidence: 1 }) });
    const s = scoreSite({ rules: [hi, nan], bundle: bundle(), site: site("a"), profile, now: NOW });
    expect(s.rules.find((r) => r.ruleId === "seo.hi")).toMatchObject({ score: 1, confidence: 1 });
    expect(s.rules.find((r) => r.ruleId === "seo.nan")!.status).toBe("unavailable");
  });

  it("every scored result carries the full audit metadata", () => {
    const s = scoreSite({ rules: [rule({ id: "seo.a", category: "seo", group: "visibility", weight: 3 }, 0.4)], bundle: bundle(), site: site("a"), profile, now: NOW });
    const r = s.rules[0];
    expect(r).toMatchObject({
      ruleId: "seo.a",
      category: "seo",
      group: "visibility",
      weight: 3,
      status: "scored",
      methodology: "test method",
      source: "test",
      timestamp: NOW,
      applicable: true,
      recommendation: "fix seo.a",
    });
    expect(r.severity).toBe("high"); // gap 0.6 * moderate factor 0.85 = 0.51, which crosses the 0.5 threshold
  });

  it("keeps readiness, visibility and commercial as separate groups", () => {
    const rules = [rule({ id: "seo.a", category: "seo", group: "readiness" }, 1), rule({ id: "seo.b", category: "seo", group: "visibility" }, 0.2), rule({ id: "conversion.a", category: "conversion", group: "commercial" }, 0.6)];
    const s = scoreSite({ rules, bundle: bundle(), site: site("a"), profile, now: NOW });
    const g = Object.fromEntries(s.groups.map((x) => [x.id, x.score]));
    expect(g).toEqual({ readiness: 100, visibility: 20, commercial: 60 });
  });
});

describe("demo data can never pass as live", () => {
  const demoEvidence: Evidence = {
    id: "evd_demo",
    kind: EK.ANALYST_NOTE,
    siteKey: "a",
    payload: { topic: "t", text: "t", sources: [], analyst: "x" },
    provenance: { mode: "demo", provider: "fixture", collectedAt: NOW },
  };
  it("marks the score not live and zeroes confidence for rules resting on demo evidence", () => {
    const rules = [...fullRules(0.9).slice(0, 6), rule({ id: "authority.x", category: "authority" }, 0.9, { evidenceIds: ["evd_demo"] })];
    const s = scoreSite({ rules, bundle: bundle([demoEvidence]), site: site("a"), profile, now: NOW });
    expect(s.isLive).toBe(false);
    expect(s.dataModes).toContain("demo");
    expect(s.rules.find((r) => r.ruleId === "authority.x")!.confidence).toBe(0);
    // one demo rule among seven must still keep the whole score out of "high" confidence
    expect(s.confidenceLabel).toBe("low");
    expect(s.confidence).toBeLessThanOrEqual(0.4);
  });
  it("live evidence keeps isLive true", () => {
    const live: Evidence = { ...demoEvidence, id: "evd_live", provenance: { mode: "live", provider: "crawler", collectedAt: NOW } };
    const s = scoreSite({ rules: [rule({ id: "seo.x", category: "seo" }, 1, { evidenceIds: ["evd_live"] })], bundle: bundle([live]), site: site("a"), profile, now: NOW });
    expect(s.isLive).toBe(true);
  });
});

describe("severity", () => {
  it("is info for near-perfect and grows with the gap and impact", () => {
    expect(severityFor(0.95, "major")).toBe("info");
    expect(severityFor(0.5, "minor")).toBe("medium"); // 0.5*0.6=0.3
    expect(severityFor(0.5, "major")).toBe("high"); // 0.5
    expect(severityFor(0, "major")).toBe("critical");
    expect(severityFor(0, "minor")).toBe("high"); // 0.6
    // Critical is for a major-impact rule that almost entirely fails, never a moderate one.
    expect(severityFor(0, "moderate")).toBe("high"); // 0.85
    expect(severityFor(0.1, "major")).toBe("critical"); // 0.9
    expect(severityFor(0.2, "major")).toBe("high"); // 0.8
  });
});

describe("like-for-like comparison", () => {
  const mk = (k: string, scores: Record<string, number | "unavailable">, conditions: Record<string, string> = {}) => {
    const rules = Object.entries(scores).map(([id, s]) => rule({ id, category: id.split(".")[0] as never }, s, { conditions: conditions[id] }));
    return { key: k, label: k, score: scoreSite({ rules, bundle: bundle(), site: site(k), profile, now: NOW }) };
  };
  const ids = (n: number, cat: string) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${cat}.r${i}`, 0.5]));

  it("compares only checks measured on every included site and lists the rest as excluded", () => {
    const base = { ...ids(5, "seo"), ...ids(5, "technical") };
    const subject = mk("subject", base);
    const peer = mk("peer", { ...base, "seo.r0": "unavailable" });
    const c = compareSites([{ ...subject, role: "subject" }, { ...peer, role: "peer" }], { profile, minSharedRules: 5 });
    expect(c.sharedRuleCount).toBe(9);
    expect(c.excluded).toEqual([{ comparabilityKey: "seo.r0", title: "seo.r0", category: "seo", reason: "not_scored_for_all", siteKeys: ["peer"] }]);
  });

  it("tells a category too thin to compare apart from one that was not measured, and names who lacked the checks", () => {
    // Technical was measured for the subject, but the peer lacks most of it, so the comparison has too little to say.
    const subjectScores = { ...ids(6, "seo"), ...ids(10, "technical") };
    const peerScores = { ...ids(6, "seo"), ...Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`technical.r${i}`, 0.5])), ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`technical.r${i + 4}`, "unavailable" as const])) };
    const c = compareSites([{ ...mk("subject", subjectScores), role: "subject" }, { ...mk("peer", peerScores), role: "peer" }], { profile, minSharedRules: 5 });
    expect(c.categories.technical).toMatchObject({ sharedChecks: 4, applicableChecks: 10, compared: false });
    expect(c.categories.technical.missingOn).toEqual([{ siteKey: "peer", checks: 6 }]);
    expect(c.categories.technical.mismatchedOn).toEqual([]);
    expect(c.categories.seo).toMatchObject({ sharedChecks: 6, applicableChecks: 6, compared: true, missingOn: [], mismatchedOn: [] });
    // The subject's own technical score exists; only the comparison withholds it.
    expect(c.sites.find((x) => x.key === "subject")!.categories.technical).toBeNull();
    expect(c.sites.find((x) => x.key === "subject")!.ownOverall).not.toBeUndefined();
  });

  it("does not say a site lacked a measurement when it was scored under different conditions", () => {
    const base = { ...ids(6, "seo"), ...ids(5, "geo") };
    const subjectConditions = Object.fromEntries(Object.keys(ids(5, "geo")).map((id) => [id, "ai|api_simulated"]));
    const peerConditions = { ...subjectConditions, "geo.r0": "ai|consumer", "geo.r1": "ai|consumer", "geo.r2": "ai|consumer" };
    const c = compareSites([{ ...mk("subject", base, subjectConditions), role: "subject" }, { ...mk("peer", base, peerConditions), role: "peer" }], { profile, minSharedRules: 5 });
    expect(c.categories.geo).toMatchObject({ sharedChecks: 2, applicableChecks: 5, compared: false, missingOn: [] });
    expect(c.categories.geo.mismatchedOn).toEqual([{ siteKey: "peer", checks: 3 }]);
    expect(c.excluded.filter((x) => x.category === "geo").every((x) => x.reason === "condition_mismatch")).toBe(true);
  });

  it("counts a thing observed from two categories once when tallying leads, trails and ties", () => {
    // Reviews are looked at by a conversion rule and an authority rule: one missing widget, not two gaps.
    const build = (k: string, reviews: number) => {
      const rules = [
        ...Object.entries({ ...ids(5, "seo"), ...ids(5, "technical") }).map(([id, s]) => rule({ id, category: id.split(".")[0] as never }, s)),
        rule({ id: "conversion.proof.reviews", category: "conversion", signalFamily: "conv:reviews" }, reviews),
        rule({ id: "authority.reviews.signals", category: "authority", signalFamily: "auth:reviews" }, reviews),
      ];
      return { key: k, label: k, score: scoreSite({ rules, bundle: bundle(), site: site(k), profile, now: NOW }) };
    };
    const subject = build("subject", 0);
    const peer = build("peer", 1);
    const c = compareSites([{ ...subject, role: "subject" }, { ...peer, role: "peer" }], { profile, minSharedRules: 5 });
    expect(c.sharedRuleCount).toBe(12);
    expect(c.sharedObservationCount).toBe(11);
    expect(c.summary.subjectTrails).toBe(1);
    expect(c.summary.subjectLeads + c.summary.subjectTrails + c.summary.ties).toBe(11);
    // Every rule is still a row, so the scores keep the weights the methodology gives each rule.
    expect(c.rows.filter((r) => r.observation === c.rows.find((x) => x.ruleId === "conversion.proof.reviews")!.observation)).toHaveLength(2);
  });

  it("does not merge two rules that merely share a signal family", () => {
    const rules = (k: string, s: number) => [
      ...Object.entries({ ...ids(5, "seo"), ...ids(5, "technical") }).map(([id, v]) => rule({ id, category: id.split(".")[0] as never }, v)),
      rule({ id: "seo.x1", category: "seo", signalFamily: "seo:shared" }, s),
      rule({ id: "seo.x2", category: "seo", signalFamily: "seo:shared" }, s),
    ];
    const mkSite = (k: string, s: number) => ({ key: k, label: k, score: scoreSite({ rules: rules(k, s), bundle: bundle(), site: site(k), profile, now: NOW }) });
    const c = compareSites([{ ...mkSite("subject", 0), role: "subject" }, { ...mkSite("peer", 1), role: "peer" }], { profile, minSharedRules: 5 });
    expect(c.sharedObservationCount).toBe(c.sharedRuleCount);
    expect(c.summary.subjectTrails).toBe(2);
  });

  it("refuses to compare checks measured under different conditions", () => {
    const base = { ...ids(6, "seo"), ...ids(6, "technical") };
    const subject = mk("subject", base, { "technical.r0": "mobile|slow4g" });
    const peer = mk("peer", base, { "technical.r0": "desktop|none" });
    const c = compareSites([{ ...subject, role: "subject" }, { ...peer, role: "peer" }], { profile, minSharedRules: 5 });
    expect(c.excluded.find((e) => e.comparabilityKey === "technical.r0")!.reason).toBe("condition_mismatch");
    expect(c.rows.find((r) => r.comparabilityKey === "technical.r0")).toBeUndefined();
  });

  it("lists a barely measurable peer as not comparable instead of scoring it on a thin slice", () => {
    const base = { ...ids(10, "seo"), ...ids(10, "technical") };
    const subject = mk("subject", base);
    const thin = mk("blocked-shop", { "seo.r0": 1, "seo.r1": 1 });
    const good = mk("good", base);
    const c = compareSites([{ ...subject, role: "subject" }, { ...thin, role: "peer" }, { ...good, role: "peer" }], { profile });
    const t = c.sites.find((s) => s.key === "blocked-shop")!;
    expect(t.included).toBe(false);
    expect(t.overall).toBeNull();
    expect(t.exclusionReason).toMatch(/fair comparison is not possible/);
    // the thin peer does not shrink the comparison for everyone else
    expect(c.sharedRuleCount).toBe(20);
  });

  it("applies the same weights to every site and ranks by like-for-like overall", () => {
    // Design and conversion are measured on both and equal, so the shared set covers enough of the weight to publish.
    const shared = { "design.a": 0.5, "design.b": 0.5, "conversion.a": 0.5, "conversion.b": 0.5 };
    const subject = mk("subject", { "seo.a": 0.9, "seo.b": 0.9, "technical.a": 0.2, "technical.b": 0.2, ...shared });
    const peer = mk("peer", { "seo.a": 0.4, "seo.b": 0.4, "technical.a": 0.8, "technical.b": 0.8, ...shared });
    const c = compareSites([{ ...subject, role: "subject" }, { ...peer, role: "peer" }], { profile, minSharedRules: 4, minSharedRatio: 0.5 });
    const s = c.sites.find((x) => x.key === "subject")!;
    const p = c.sites.find((x) => x.key === "peer")!;
    // seo 25, technical 15, design 15, conversion 15: subject = (25*90 + 15*20 + 15*50 + 15*50)/70 = 57.86 -> 58 ; peer = (25*40 + 15*80 + 15*50 + 15*50)/70 = 52.86 -> 53
    expect(s.overall).toBe(58);
    expect(p.overall).toBe(53);
    expect(s.rank).toBe(1);
    expect(c.strongestPeerKey).toBe("peer");
    expect(c.overallPublishable).toBe(true);
  });

  it("does not publish a comparison category or overall built from too little of the weight", () => {
    // Two shared checks in seo and two in technical are 40 of 100 weight: not enough for an overall figure.
    const subject = mk("subject", { "seo.a": 0.9, "seo.b": 0.9, "technical.a": 0.2, "technical.b": 0.2 });
    const peer = mk("peer", { "seo.a": 0.4, "seo.b": 0.4, "technical.a": 0.8, "technical.b": 0.8 });
    const c = compareSites([{ ...subject, role: "subject" }, { ...peer, role: "peer" }], { profile, minSharedRules: 4, minSharedRatio: 0.5 });
    expect(c.overallPublishable).toBe(false);
    expect(c.sites.every((x) => x.overall === null && x.rank === null)).toBe(true);
    expect(c.strongestPeerKey).toBeNull();
    // The rows still say where the subject leads and trails: the per-check comparison needs no overall.
    expect(c.rows).toHaveLength(4);
  });

  it("withholds a category when the shared checks cover less than half of its measurable weight", () => {
    // Subject has 6 seo checks and 6 technical; the peer shares all seo checks but only 2 of 6 technical ones.
    const rest = { ...ids(6, "design"), ...ids(6, "conversion"), ...ids(6, "aeo"), ...ids(6, "authority") };
    const subject = mk("subject", { ...ids(6, "seo"), ...ids(6, "technical"), ...rest });
    const peer = mk("peer", { ...ids(6, "seo"), "technical.r0": 1, "technical.r1": 1, ...rest });
    const c = compareSites([{ ...subject, role: "subject" }, { ...peer, role: "peer" }], { profile, minSharedRules: 4, minSharedRatio: 0.5 });
    const s = c.sites.find((x) => x.key === "subject")!;
    expect(s.categories.technical).toBeNull();
    expect(s.categories.seo).not.toBeNull();
    expect(s.overall).not.toBeNull();
  });

  it("flags where the subject leads, trails or ties, so the report can show strengths honestly", () => {
    const subject = mk("subject", { "seo.a": 1, "seo.b": 0.2, "seo.c": 0.5, "seo.d": 0.5 });
    const peer = mk("peer", { "seo.a": 0.3, "seo.b": 0.9, "seo.c": 0.52, "seo.d": 0.5 });
    const c = compareSites([{ ...subject, role: "subject" }, { ...peer, role: "peer" }], { profile, minSharedRules: 4, minSharedRatio: 0.5 });
    const out = Object.fromEntries(c.rows.map((r) => [r.ruleId, r.subjectOutcome]));
    expect(out).toEqual({ "seo.a": "leads", "seo.b": "trails", "seo.c": "ties", "seo.d": "ties" });
    expect(c.summary).toEqual({ subjectLeads: 1, subjectTrails: 1, ties: 2 });
  });
});
