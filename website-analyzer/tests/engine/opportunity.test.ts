import { describe, expect, it } from "vitest";
import { EvidenceBundle } from "@/engine/core/evidence";
import { BASE_WEIGHTS } from "@/engine/scoring/methodology";
import { scoreSite } from "@/engine/scoring/engine";
import { compareSites } from "@/engine/scoring/compare";
import { CATEGORY_IDS, type CategoryId, type IndustryProfile, type RuleDef, type SiteContext } from "@/engine/scoring/types";
import { bucketFor, buildRoadmap, deriveOpportunities, fullRebuildJustified, type DeriveInput } from "@/engine/opportunity/derive";
import { effortFor } from "@/engine/opportunity/effort";

const NOW = "2026-12-07T12:00:00.000Z";
const site = (key: string): SiteContext => ({ siteKey: key, label: key, domain: `${key}.test`, industry: "ecommerce_apparel", businessModel: "national_ecommerce" });
const profile: IndustryProfile = { id: "ecommerce_apparel", label: "t", version: "1", categoryWeights: { ...BASE_WEIGHTS }, rationale: "test" };

function rule(id: string, category: CategoryId, score: number, over: Partial<RuleDef> = {}): RuleDef {
  return {
    id, version: 1, category, group: "readiness", title: id, weight: 1, impact: "moderate", signalFamily: id, methodology: "m", source: "s", needs: [],
    recommend: () => `fix ${id}`,
    evaluate: () => ({ status: "scored", score, measured: score, measuredLabel: `m=${score}`, evidenceIds: [`evd_${id}`], affectedUrls: [], confidence: 1 }),
    ...over,
  } as RuleDef;
}
const score = (key: string, scores: Record<string, number>, over: Record<string, Partial<RuleDef>> = {}) =>
  scoreSite({ rules: Object.entries(scores).map(([id, s]) => rule(id, id.split(".")[0] as CategoryId, s, over[id])), bundle: new EvidenceBundle([]), site: site(key), profile, now: NOW });

function input(scores: Record<string, number>, extra: Partial<DeriveInput> = {}): DeriveInput {
  return { score: score("subject", scores), profile, subjectKey: "subject", peerLabels: {}, packages: [], ...extra };
}
const base = (n: number, v: number) => Object.fromEntries(CATEGORY_IDS.flatMap((c) => Array.from({ length: n }, (_, i) => [`${c}.r${i}`, v])));

describe("opportunity derivation", () => {
  it("creates no opportunity for checks that already perform well", () => {
    expect(deriveOpportunities(input(base(2, 0.95)))).toEqual([]);
  });

  it("never turns unavailable or not applicable checks into opportunities", () => {
    const rules = [rule("seo.a", "seo", 0.1), rule("seo.b", "seo", 0, { evaluate: () => ({ status: "unavailable", reason: "no data" }) }), rule("seo.c", "seo", 0, { evaluate: () => ({ status: "not_applicable", reason: "n/a" }) })];
    const s = scoreSite({ rules, bundle: new EvidenceBundle([]), site: site("subject"), profile, now: NOW });
    const o = deriveOpportunities({ score: s, profile, subjectKey: "subject", peerLabels: {}, packages: [] });
    expect(o.map((x) => x.key)).toEqual(["seo.a"]);
  });

  it("ranks larger gaps in heavier categories higher, and is deterministic", () => {
    const scores = { ...base(2, 0.9), "seo.r0": 0.1, "authority.r0": 0.1 };
    const a = deriveOpportunities(input(scores));
    const b = deriveOpportunities(input(scores));
    expect(a).toEqual(b);
    const keys = a.map((o) => o.key);
    expect(keys.indexOf("seo.r0")).toBeLessThan(keys.indexOf("authority.r0"));
    for (const o of a) {
      for (const v of [o.relevance, o.differentiation, o.impact, o.feasibility, o.priority]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
  });

  it("groups rules of one signal family into a single opportunity so a gap is not counted twice", () => {
    const rules = [rule("seo.t1", "seo", 0.2, { signalFamily: "title" }), rule("seo.t2", "seo", 0.4, { signalFamily: "title" }), rule("seo.z", "seo", 1)];
    const s = scoreSite({ rules, bundle: new EvidenceBundle([]), site: site("subject"), profile, now: NOW });
    const o = deriveOpportunities({ score: s, profile, subjectKey: "subject", peerLabels: {}, packages: [] });
    expect(o).toHaveLength(1);
    expect(o[0].ruleIds).toEqual(["seo.t1", "seo.t2"]);
    expect(o[0].worst.ruleId).toBe("seo.t1");
  });

  it("raises differentiation where peers are also weak and where peers are ahead, from like-for-like rows only", () => {
    const ids = base(2, 0.9);
    const subject = score("subject", { ...ids, "seo.r0": 0.3, "seo.r1": 0.3 });
    const peerA = score("peer-a", { ...ids, "seo.r0": 0.9, "seo.r1": 0.1 });
    const peerB = score("peer-b", { ...ids, "seo.r0": 0.9, "seo.r1": 0.1 });
    const comparison = compareSites(
      [{ key: "subject", label: "S", role: "subject", score: subject }, { key: "peer-a", label: "A", role: "peer", score: peerA }, { key: "peer-b", label: "B", role: "peer", score: peerB }],
      { profile },
    );
    const o = deriveOpportunities({ score: subject, profile, comparison, subjectKey: "subject", peerLabels: { "peer-a": "A", "peer-b": "B" }, packages: [] });
    const catchUp = o.find((x) => x.key === "seo.r0")!; // peers 0.9, subject 0.3: catch-up
    const open = o.find((x) => x.key === "seo.r1")!; // peers 0.1 too: open space
    expect(catchUp.basis).toMatch(/best peer reaches 90%/);
    expect(open.basis).toMatch(/Peers average 10%/);
    expect(open.differentiation).toBeCloseTo(0.9, 2); // open space
    expect(catchUp.differentiation).toBeCloseTo(0.6, 2); // catch-up gap to the best peer
    expect(open.differentiation).toBeGreaterThan(0.5);
  });

  it("says so when no compared business does the thing well, instead of reporting 0% against 0%", () => {
    const ids = base(2, 0.9);
    const subject = score("subject", { ...ids, "seo.r0": 0, "seo.r1": 0.3 });
    const peer = score("peer", { ...ids, "seo.r0": 0, "seo.r1": 0.9 });
    const comparison = compareSites([{ key: "subject", label: "S", role: "subject", score: subject }, { key: "peer", label: "P", role: "peer", score: peer }], { profile });
    const o = deriveOpportunities({ score: subject, profile, comparison, subjectKey: "subject", peerLabels: { peer: "P" }, packages: [] });
    const nobody = o.find((x) => x.key === "seo.r0")!;
    expect(nobody.basis).toMatch(/None of the compared businesses does this well either/);
    expect(nobody.basis).not.toMatch(/0% against 0%/);
    expect(o.find((x) => x.key === "seo.r1")!.basis).toMatch(/best peer reaches 90%/);
  });

  it("says plainly when no comparison exists instead of inventing differentiation", () => {
    const [o] = deriveOpportunities(input({ ...base(2, 0.9), "seo.r0": 0.2 }));
    expect(o.differentiation).toBe(0.5);
    expect(o.basis).toMatch(/No peer comparison/);
  });
});

describe("effort", () => {
  it("is a visible heuristic with administrator overrides", () => {
    expect(effortFor("seo.title.missing", "seo")).toBe("small");
    expect(effortFor("design.hierarchy", "design")).toBe("large");
    expect(effortFor("technical.lcp", "technical")).toBe("medium");
    expect(effortFor("seo.title.missing", "seo", { "seo.title.missing": "large" })).toBe("large");
  });
});

describe("roadmap", () => {
  it("puts small, evidenced fixes first and keeps long-term authority work last", () => {
    expect(bucketFor({ category: "seo", effort: "small", worst: { severity: "high" } })).toBe("immediate");
    expect(bucketFor({ category: "authority", effort: "large", worst: { severity: "high" } })).toBe("long_term");
    expect(bucketFor({ category: "conversion", effort: "medium", worst: { severity: "medium" } })).toBe("conversion");
    expect(bucketFor({ category: "design", effort: "large", worst: { severity: "high" } })).toBe("website_brand");
  });

  it("gives every recommendation the specified fields and a re-test success measure", () => {
    const i = input({ ...base(2, 0.9), "seo.r0": 0.2 });
    const r = buildRoadmap(i, deriveOpportunities(i));
    const item = r.buckets.flatMap((b) => b.items)[0];
    expect(item).toMatchObject({ title: expect.any(String), whatIsWrong: expect.any(String), whyItMatters: expect.any(String), solution: expect.any(String), expectedBenefit: expect.any(String), successMeasure: expect.stringMatching(/Re-test/) });
    expect(item.confidence).toBeGreaterThan(0);
    expect(item.confidence).toBeLessThanOrEqual(1);
    expect(item.evidence.length).toBeGreaterThan(0);
  });

  it("maps to an active configured service package and never to an inactive one", () => {
    const packages = [
      { key: "seo_tune", name: "Search tune-up", publicDescription: "Fix titles and metadata.", addresses: { categories: ["seo" as const], ruleIds: [] }, active: false },
      { key: "seo_pro", name: "Search foundation", publicDescription: "Structured search work.", addresses: { categories: ["seo" as const], ruleIds: [] }, active: true },
    ];
    const i = input({ ...base(2, 0.9), "seo.r0": 0.2 }, { packages });
    const item = buildRoadmap(i, deriveOpportunities(i)).buckets.flatMap((b) => b.items)[0];
    expect(item.servicePackage?.key).toBe("seo_pro");
  });

  it("does not recommend a rebuild when targeted fixes suffice", () => {
    const i = input({ ...base(2, 0.9), "design.r0": 0.3 });
    const r = buildRoadmap(i, deriveOpportunities(i));
    expect(r.fullRebuildJustified).toBe(false);
    expect(r.rebuildNote).toMatch(/targeted improvements/);
    expect(r.buckets.flatMap((b) => b.items).every((x) => x.targetedFix)).toBe(true);
  });

  it("recommends considering a rebuild only when design, technical and conversion are all weak and the total is very low", () => {
    const weak = score("subject", base(2, 0.2));
    expect(fullRebuildJustified(weak)).toBe(true);
    const mixed = score("subject", { ...base(2, 0.2), "design.r0": 0.9, "design.r1": 0.9 });
    expect(fullRebuildJustified(mixed)).toBe(false);
  });

  it("names the peer that does better, and says so when peers are level", () => {
    const ids = base(2, 0.9);
    const subject = score("subject", { ...ids, "seo.r0": 0.3, "seo.r1": 0.3 });
    const peer = score("peer", { ...ids, "seo.r0": 0.9, "seo.r1": 0.32 });
    const comparison = compareSites([{ key: "subject", label: "S", role: "subject", score: subject }, { key: "peer", label: "P", role: "peer", score: peer }], { profile, minSharedRules: 4 });
    const i: DeriveInput = { score: subject, profile, comparison, subjectKey: "subject", peerLabels: { peer: "Peer Co" }, packages: [] };
    const items = buildRoadmap(i, deriveOpportunities(i)).buckets.flatMap((b) => b.items);
    expect(items.find((x) => x.title === "seo.r0")!.competitorComparison).toMatch(/Peer Co scores 90%/);
    expect(items.find((x) => x.title === "seo.r1")!.competitorComparison).toMatch(/about the same/);
  });

  it("quotes the peer on the check the card is about, not on whichever check of the same family comes first", () => {
    // Two checks look at the same observation. The card is about the worse one (t1), where the peer is level; the
    // other (t2) is one where the peer is far ahead. The card must not borrow t2's gap for t1's finding.
    const ids = base(2, 0.9);
    const family = { "seo.t1": { signalFamily: "title" }, "seo.t2": { signalFamily: "title" } };
    const subject = score("subject", { ...ids, "seo.t1": 0.2, "seo.t2": 0.4 }, family);
    const peer = score("peer", { ...ids, "seo.t1": 0.22, "seo.t2": 0.95 }, family);
    const comparison = compareSites([{ key: "subject", label: "S", role: "subject", score: subject }, { key: "peer", label: "P", role: "peer", score: peer }], { profile, minSharedRules: 4 });
    const i: DeriveInput = { score: subject, profile, comparison, subjectKey: "subject", peerLabels: { peer: "Peer Co" }, packages: [] };
    const card = buildRoadmap(i, deriveOpportunities(i)).buckets.flatMap((b) => b.items).find((x) => x.title === "seo.t1")!;
    expect(card.competitorComparison).toMatch(/about the same/);
    expect(card.competitorComparison).not.toMatch(/95%/);
  });

  it("shows one of two checks that look at the same thing, the one the tables show, and quotes only that row", () => {
    // Reviews are judged under Conversion (lighter) and Authority (heavier). The Authority id sorts first, but the card
    // must follow the heavier check the comparison table shows, not id order, and must not borrow the other check's peer score.
    const ids = base(2, 0.9);
    const twins = {
      "conversion.proof": { signalFamily: "conv:reviews", weight: 2.5 },
      "authority.reviews": { signalFamily: "auth:reviews", weight: 3 },
    };
    const subject = score("subject", { ...ids, "conversion.proof": 0, "authority.reviews": 0 }, twins);
    const peer = score("peer", { ...ids, "conversion.proof": 1, "authority.reviews": 0.6 }, twins);
    const comparison = compareSites([{ key: "subject", label: "S", role: "subject", score: subject }, { key: "peer", label: "P", role: "peer", score: peer }], { profile, minSharedRules: 4 });
    const i: DeriveInput = { score: subject, profile, comparison, subjectKey: "subject", peerLabels: { peer: "Peer Co" }, packages: [] };
    const opps = deriveOpportunities(i);
    const reviews = opps.filter((o) => o.ruleIds.includes("authority.reviews"));
    expect(reviews).toHaveLength(1);
    expect(reviews[0].ruleIds).toEqual(["authority.reviews", "conversion.proof"]);
    expect(reviews[0].worst.ruleId).toBe("authority.reviews");
    // The peer numbers come from the shown row (0.6), not pooled with the hidden twin (1.0).
    expect(reviews[0].basis).toMatch(/best peer reaches 60%/);
    expect(reviews[0].basis).not.toMatch(/100%/);
    const card = buildRoadmap(i, opps).buckets.flatMap((b) => b.items).find((x) => x.title === "authority.reviews")!;
    expect(card.competitorComparison).toMatch(/Peer Co scores 60%/);
  });

  it("rates a fix that serves two categories by the more relevant of them", () => {
    const ids = base(2, 0.9);
    const twins = { "authority.reviews": { signalFamily: "auth:reviews", weight: 3 }, "conversion.proof": { signalFamily: "conv:reviews", weight: 2.5 } };
    const scores = { ...ids, "authority.reviews": 0, "conversion.proof": 0 };
    const merged = deriveOpportunities(input(scores, { score: score("subject", scores, twins) })).find((o) => o.ruleIds.includes("authority.reviews"))!;
    const authorityOnly = deriveOpportunities({ ...input(scores), score: score("subject", { ...ids, "authority.reviews": 0 }, twins) }).find((o) => o.key === "auth:reviews" || o.ruleIds.includes("authority.reviews"))!;
    // Authority alone is the lighter category; the merged card is at least as relevant as either on its own.
    expect(merged.relevance).toBeGreaterThanOrEqual(authorityOnly.relevance);
  });

  it("gives a failed check its nominal weight even when its category was left out of the score for too little data", () => {
    // AI discovery has five applicable checks and only one could be measured, so the category is withheld; the one
    // measured failure must still count, and for its own fifth of the category, not for the whole category.
    const unavailable = { evaluate: () => ({ status: "unavailable" as const, reason: "no provider" }) };
    const rules = [
      rule("geo.measured", "geo", 0),
      ...["a", "b", "c", "d"].map((x) => rule(`geo.${x}`, "geo", 0, unavailable)),
      ...Array.from({ length: 4 }, (_, i) => rule(`seo.r${i}`, "seo", 1)),
      ...Array.from({ length: 4 }, (_, i) => rule(`conversion.r${i}`, "conversion", 1)),
    ];
    const s = scoreSite({ rules, bundle: new EvidenceBundle([]), site: site("subject"), profile, now: NOW });
    expect(s.categories.find((c) => c.id === "geo")!.score).toBeNull();
    const o = deriveOpportunities({ score: s, profile, subjectKey: "subject", peerLabels: {}, packages: [] }).find((x) => x.key === "geo.measured")!;
    expect(o.pointsAtStake).toBeCloseTo((profile.categoryWeights.geo / 5), 1);
    expect(o.impact).toBeGreaterThan(0);
  });

  it("does not describe the stake as part of a score the report withholds", () => {
    const unavailable = { evaluate: () => ({ status: "unavailable" as const, reason: "no provider" }) };
    const rules = [
      rule("seo.a", "seo", 0),
      rule("seo.b", "seo", 1),
      rule("seo.c", "seo", 1),
      ...(["design", "conversion", "authority", "technical"] as const).flatMap((c) => [rule(`${c}.a`, c, 0, unavailable), rule(`${c}.b`, c, 0, unavailable)]),
    ];
    const s = scoreSite({ rules, bundle: new EvidenceBundle([]), site: site("subject"), profile, now: NOW });
    expect(s.overall).toBeNull();
    const o = deriveOpportunities({ score: s, profile, subjectKey: "subject", peerLabels: {}, packages: [] })[0];
    expect(o.basis).toMatch(/of the 100 points in the published weights, used here only to rank the work because the overall score is withheld/);
    expect(o.basis).not.toMatch(/of the measured part of the score/);
  });

  it("does not offer a monthly service for a small one-off fix", () => {
    const packages = [
      { key: "ongoing-marketing", name: "Ongoing Marketing", publicDescription: "monthly", addresses: { categories: ["seo" as CategoryId], ruleIds: [] }, active: true },
    ];
    const scores = { ...base(2, 0.9), "seo.meta.title": 0.1 };
    const small = { score: score("subject", scores), profile, subjectKey: "subject", peerLabels: {}, packages, effortOverrides: { "seo.meta.title": "small" as const } };
    const large = { ...small, effortOverrides: { "seo.meta.title": "large" as const } };
    const cardOf = (i: DeriveInput) => buildRoadmap(i, deriveOpportunities(i)).buckets.flatMap((b) => b.items).find((x) => x.title === "seo.meta.title")!;
    expect(cardOf(small).servicePackage).toBeUndefined();
    expect(cardOf(large).servicePackage?.key).toBe("ongoing-marketing");
  });
});
