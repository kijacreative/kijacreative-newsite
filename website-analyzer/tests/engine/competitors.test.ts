import { describe, expect, it } from "vitest";
import { buildBusinessProfile, tokenize, type BusinessProfile } from "@/engine/competitors/profile";
import { DEFAULT_WEIGHTS, NATIONAL_ECOMMERCE_WEIGHTS, scoreRelevance, weightsFor } from "@/engine/competitors/relevance";
import { classifyPeer, explainSelection, isAggregator, selectPeers, type ScoredCandidate } from "@/engine/competitors/peers";
import { addPeer, MAX_PEERS, OverrideError, removePeer, replacePeer, acceptedPeers, type PeerSet } from "@/engine/competitors/override";
import { candidatesFromSerp, generateDiscoveryQueries, productPhrases } from "@/engine/competitors/discover";
import type { IndustryClassification, SerpObservation } from "@/engine/core/evidence-kinds";
import { makePage } from "./fixtures/evidence";

const terms = (...words: string[]) => Object.fromEntries(words.map((w, i) => [w, 10 - i]));
function profile(domain: string, over: Partial<BusinessProfile> = {}): BusinessProfile {
  return {
    key: domain, name: domain.split(".")[0], url: `https://${domain}`, domain, industry: "ecommerce_apparel", businessModel: "national_ecommerce", geo: { region: "TX", country: "US" },
    terms: terms("graphic tee", "western", "tee", "hat", "rodeo"), audience: ["western", "original"], priceMedian: 32, productCount: 80, sitemapUrls: 150, pagesRead: 8, ...over,
  };
}
const subject = profile("punchycowboy.com", { name: "Punchy Cowboy" });

function candidate(domain: string, over: Partial<BusinessProfile> = {}, extra: Partial<ScoredCandidate> = {}, opts: { intent?: number | null } = {}): ScoredCandidate {
  const p = profile(domain, over);
  const relevance = scoreRelevance(subject, p, { serp: opts.intent === undefined ? { appearances: 2, queriesSampled: 4 } : opts.intent === null ? null : { appearances: Math.round(opts.intent * 4), queriesSampled: 4 } });
  const intent = relevance.components.find((c) => c.id === "intent")?.score ?? null;
  return { profile: p, relevance, classification: classifyPeer({ subject, cand: p, relevance, intentOverlap: intent }), growthScore: null, origin: "auto", sources: [{ url: `https://${domain}`, retrievedAt: "2026-12-07T00:00:00Z", kind: "serp" }], ...extra };
}

describe("buildBusinessProfile", () => {
  const cls: IndustryClassification = { industry: "ecommerce_apparel", confidence: 0.8, candidates: [], evidence: [], method: "rules", businessModel: "national_ecommerce" };
  it("extracts product vocabulary, drops the brand's own name, and takes the median product price", () => {
    const pages = [
      makePage({ pageType: "home", title: "Steel and Saddle | Western Graphic Tees", h1s: ["Western graphic tees"], links: { ...makePage().links, internal: [{ href: "/collections/hats", text: "Western Hats" }] } }),
      makePage({ url: "https://s.test/products/a", pageType: "product", title: "Rodeo Tee", commerce: { ...makePage().commerce, visiblePrices: ["$28.00"] } }),
      makePage({ url: "https://s.test/products/b", pageType: "product", title: "Bronc Tee", commerce: { ...makePage().commerce, visiblePrices: ["$34.00"] } }),
      makePage({ url: "https://s.test/products/c", pageType: "product", title: "Lasso Tee", commerce: { ...makePage().commerce, visiblePrices: ["$40.00"] } }),
      makePage({ url: "https://s.test/products/d", pageType: "product", title: "Spur Tee", commerce: { ...makePage().commerce, visiblePrices: ["$34.00"] } }),
    ];
    const p = buildBusinessProfile({ url: "https://steelandsaddle.com", name: "Steel and Saddle", pages, classification: cls, sitemap: { totalUrls: 120, urlsByType: { product: 60 } } });
    expect(p.domain).toBe("steelandsaddle.com");
    expect(p.terms["western"]).toBeGreaterThan(0);
    expect(p.terms["graphic tee"]).toBeGreaterThan(0);
    expect(p.terms["steel"]).toBeUndefined();
    expect(p.priceMedian).toBe(34);
    expect(p.audience).toContain("western");
    expect(p.productCount).toBe(60);
  });
  it("leaves price null when none was visible rather than guessing", () => {
    const p = buildBusinessProfile({ url: "https://x.test", pages: [makePage({ pageType: "home", title: "Hi" })], classification: cls });
    expect(p.priceMedian).toBeNull();
  });
});

describe("tokenize", () => {
  it("folds short plurals so vocabulary matches across sites, without mangling words that end in s", () => {
    expect(tokenize("Graphic Tees and Hats")).toEqual(["graphic", "tee", "hat"]);
    expect(tokenize("Boots, shoes and accessories")).toEqual(["boot", "shoe", "accessory"]);
    expect(tokenize("dress glass bonus")).toEqual(["dress", "glass", "bonus"]);
  });
  it("drops stop words, numbers and very short tokens", () => {
    expect(tokenize("Shop the new 2026 collection of tees")).toEqual(["tee"]);
  });
});

describe("relevance score", () => {
  it("uses the specified weights, and shifts weight away from geography for national ecommerce", () => {
    expect(Object.values(DEFAULT_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
    expect(Object.values(NATIONAL_ECOMMERCE_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
    expect(DEFAULT_WEIGHTS).toEqual({ product: 30, geography: 20, model: 20, customer: 15, intent: 15 });
    expect(weightsFor(subject)).toBe(NATIONAL_ECOMMERCE_WEIGHTS);
    expect(weightsFor(profile("a.com", { businessModel: "local_physical" }))).toBe(DEFAULT_WEIGHTS);
  });

  it("scores a near-identical business high and an unrelated one low", () => {
    const near = scoreRelevance(subject, profile("steelandsaddle.com", { priceMedian: 34 }), { serp: { appearances: 3, queriesSampled: 4 } });
    const far = scoreRelevance(subject, profile("acmeplumbing.com", { industry: "home_services", businessModel: "local_service", terms: terms("plumbing", "drain", "water heater"), audience: ["homeowners"], priceMedian: null }), { serp: { appearances: 0, queriesSampled: 4 } });
    expect(near.total).toBeGreaterThan(0.8);
    expect(far.total).toBeLessThan(0.3);
  });

  it("leaves unmeasured components out, renormalises, and flags low confidence instead of scoring them zero", () => {
    const r = scoreRelevance(subject, profile("x.com", { priceMedian: null, audience: [] }), { serp: null });
    const intent = r.components.find((c) => c.id === "intent")!;
    expect(intent.score).toBeNull();
    expect(intent.note).toMatch(/not measured/);
    expect(r.intentMeasured).toBe(false);
    expect(r.coverage).toBeLessThan(1);
    // product 35 + geography 5 + model 20 measured out of 100 (customer and intent missing)
    expect(r.coverage).toBeCloseTo(0.6, 5);
  });

  it("is independent of how well the candidate performs", () => {
    const a = scoreRelevance(subject, profile("a.com"));
    const b = scoreRelevance(subject, { ...profile("a.com") });
    expect(a).toEqual(b);
    expect(Object.keys(a)).not.toContain("growthScore");
  });

  it("matches local businesses by city, region and country", () => {
    const local = profile("shop-a.com", { businessModel: "local_physical", geo: { city: "Austin", region: "TX", country: "US" } });
    const sameCity = scoreRelevance(local, profile("shop-b.com", { businessModel: "local_physical", geo: { city: "Austin", region: "TX", country: "US" } }));
    const otherState = scoreRelevance(local, profile("shop-c.com", { businessModel: "local_physical", geo: { city: "Denver", region: "CO", country: "US" } }));
    expect(sameCity.components.find((c) => c.id === "geography")!.score).toBe(1);
    expect(otherState.components.find((c) => c.id === "geography")!.score).toBe(0.4);
  });
});

describe("peer classification", () => {
  it("never treats marketplaces or directories as peers", () => {
    for (const d of ["etsy.com", "teepublic.com", "amazon.com", "yelp.com"]) {
      expect(isAggregator(d)).toBe(true);
      expect(candidate(d).classification.class).toBe("excluded");
    }
  });
  it("keeps a large national chain out of the direct peers, listing it as a search competitor when it shares the searches", () => {
    const withOverlap = candidate("bootbarn.com", { sitemapUrls: 90_000 }, {}, { intent: 1 });
    expect(withOverlap.classification.class).toBe("search");
    expect(withOverlap.classification.reason).toMatch(/large national retailer/);
    const noOverlap = candidate("cavenders.com", {}, {}, { intent: 0 });
    expect(noOverlap.classification.class).toBe("excluded");
  });
  it("treats a site many times larger than the subject as a scale mismatch even if unknown by name", () => {
    expect(candidate("bigapparel.com", { sitemapUrls: 150 * 20 }, {}, { intent: 1 }).classification.class).toBe("search");
  });
  it("accepts a similar independent business as a direct peer", () => {
    expect(candidate("steelandsaddle.com", { priceMedian: 34 }).classification.class).toBe("direct");
  });
  it("calls weakly similar businesses search competitors, and clearly different ones excluded", () => {
    const weak = candidate("generaltees.com", { terms: terms("tee", "design", "gift"), audience: [], businessModel: "regional", geo: { region: "CA", country: "US" } }, {}, { intent: 0.6 });
    expect(["search", "direct"]).toContain(weak.classification.class);
    const none = candidate("acmeplumbing.com", { industry: "home_services", businessModel: "local_service", terms: terms("plumbing"), audience: [], geo: { city: "Austin", region: "TX", country: "US" } }, {}, { intent: 0 });
    expect(none.classification.class).toBe("excluded");
  });
});

describe("peer selection", () => {
  const direct = (d: string, rel: number, growth: number | null = null): ScoredCandidate => {
    const c = candidate(d, { priceMedian: 33 });
    return { ...c, relevance: { ...c.relevance, total: rel }, classification: { class: "direct", reason: "Comparable", needsJustification: false }, growthScore: growth };
  };

  it("selects three to five, most relevant first, and explains every choice", () => {
    const r = selectPeers(subject, [direct("a.com", 0.9), direct("b.com", 0.8), direct("c.com", 0.7), direct("d.com", 0.65), direct("e.com", 0.6), direct("f.com", 0.58)]);
    expect(r.selected.map((s) => s.profile.domain)).toEqual(["a.com", "b.com", "c.com", "d.com", "e.com"]);
    expect(r.selected.every((s) => s.rationale.length > 20)).toBe(true);
    expect(r.rejected.map((x) => x.domain)).toContain("f.com");
  });

  it("holds a slot each for one search competitor and one aspirational reference, which needs a written justification", () => {
    const search = candidate("bootbarn.com", { sitemapUrls: 90_000 }, {}, { intent: 1 });
    const aspirational = { ...candidate("senderoprovisions.com", {}, { origin: "analyst", justification: "Premium Texas western brand with the storytelling Punchy Cowboy is moving toward" }), classification: { class: "aspirational" as const, reason: "Marked as an aspirational reference", needsJustification: true } };
    const r = selectPeers(subject, [direct("a.com", 0.9), direct("b.com", 0.8), direct("c.com", 0.7), direct("d.com", 0.65), search, aspirational]);
    expect(r.selected).toHaveLength(5);
    expect(r.selected.filter((s) => s.class === "direct")).toHaveLength(3);
    expect(r.selected.map((s) => s.class).sort()).toEqual(["aspirational", "direct", "direct", "direct", "search"]);
    expect(r.selected.find((s) => s.class === "aspirational")!.rationale).toMatch(/Included because/);
  });

  const aspirationalPick = (domain: string, rel: number): ScoredCandidate => {
    const c = candidate(domain, { sitemapUrls: 5000 }, { origin: "analyst", justification: "A larger western brand that shows what a mature store in this market looks like" });
    return { ...c, relevance: { ...c.relevance, total: rel }, classification: { class: "aspirational", reason: "Marked as an aspirational reference", needsJustification: true } };
  };

  it("fills free slots with the next most relevant references instead of leaving them empty, up to two aspirational", () => {
    const search = candidate("bootbarn.com", { sitemapUrls: 90_000 }, {}, { intent: 1 });
    const r = selectPeers(subject, [search, aspirationalPick("a-big.com", 0.53), aspirationalPick("b-big.com", 0.52), aspirationalPick("c-big.com", 0.49)]);
    expect(r.selected.map((s) => s.profile.domain)).toEqual(["bootbarn.com", "a-big.com", "b-big.com"]);
    expect(r.selected.filter((s) => s.class === "aspirational")).toHaveLength(2);
  });

  it("gives each rejected candidate its true reason, never claiming a limit that was not reached", () => {
    const r = selectPeers(subject, [aspirationalPick("a-big.com", 0.53), aspirationalPick("b-big.com", 0.52), aspirationalPick("c-big.com", 0.49)]);
    expect(r.selected).toHaveLength(2);
    const c = r.rejected.find((x) => x.domain === "c-big.com")!;
    expect(c.reason).toMatch(/at most 2 aspirational references/);
    expect(c.reason).not.toMatch(/limited to five/);
    // And when the five-business limit really is the cause, it says so.
    const many = selectPeers(subject, [direct("a.com", 0.9), direct("b.com", 0.8), direct("c.com", 0.7), direct("d.com", 0.65), direct("e.com", 0.6), direct("f.com", 0.58)]);
    expect(many.rejected.find((x) => x.domain === "f.com")!.reason).toMatch(/limited to 5 businesses/);
  });

  it("rejects an aspirational pick with no justification and says why", () => {
    const bad = { ...candidate("senderoprovisions.com"), classification: { class: "aspirational" as const, reason: "x", needsJustification: true } };
    const r = selectPeers(subject, [direct("a.com", 0.9), bad]);
    expect(r.selected.map((s) => s.profile.domain)).not.toContain("senderoprovisions.com");
    expect(r.rejected.find((x) => x.domain === "senderoprovisions.com")!.reason).toMatch(/justification/);
  });

  it("does not pad a thin market with businesses that are not like for like", () => {
    const r = selectPeers(subject, [direct("a.com", 0.8), candidate("etsy.com"), candidate("acmeplumbing.com", { industry: "home_services", businessModel: "local_service", terms: terms("plumbing"), audience: [] }, {}, { intent: 0 })]);
    expect(r.selected).toHaveLength(1);
    expect(r.notes.join(" ")).toMatch(/Only 1 of the 3 businesses reviewed met the bar for a direct peer/);
    expect(r.rejected.map((x) => x.domain)).toEqual(expect.arrayContaining(["etsy.com", "acmeplumbing.com"]));
  });

  it("keeps the comparison representative when every selected peer outscores the subject", () => {
    const peers = [direct("a.com", 0.9, 90), direct("b.com", 0.85, 88), direct("c.com", 0.8, 86), direct("d.com", 0.7, 84), direct("e.com", 0.68, 82), direct("weak.com", 0.6, 45), direct("mid.com", 0.52, 50)];
    const r = selectPeers(subject, peers, { subjectScore: 55 });
    const domains = r.selected.map((s) => s.profile.domain);
    expect(domains).toContain("weak.com");
    expect(r.notes.join(" ")).toMatch(/representative peer/);
    expect(r.strongestKey).toBe("a.com");
  });

  it("says so, rather than hiding it, when no lower-scoring comparable peer exists", () => {
    const r = selectPeers(subject, [direct("a.com", 0.9, 90), direct("b.com", 0.85, 88), direct("c.com", 0.8, 86)], { subjectScore: 40 });
    expect(r.notes.join(" ")).toMatch(/Every selected direct peer scores above the subject/);
  });

  it("flags the strongest comparable performer among direct peers only", () => {
    const search = { ...candidate("bootbarn.com", { sitemapUrls: 90_000 }, { growthScore: 99 }, { intent: 1 }) };
    const r = selectPeers(subject, [direct("a.com", 0.9, 61), direct("b.com", 0.8, 74), direct("c.com", 0.7, 55), search]);
    expect(r.strongestKey).toBe("b.com");
    expect(r.selected.find((s) => s.profile.domain === "b.com")!.strongestComparable).toBe(true);
    expect(r.selected.find((s) => s.profile.domain === "bootbarn.com")!.strongestComparable).toBe(false);
  });

  it("never includes the subject or duplicates", () => {
    const r = selectPeers(subject, [direct("punchycowboy.com", 1), direct("a.com", 0.8), direct("a.com", 0.7)]);
    expect(r.selected.map((s) => s.profile.domain)).toEqual(["a.com"]);
  });

  it("is deterministic regardless of input order", () => {
    const set = [direct("a.com", 0.8), direct("b.com", 0.8), direct("c.com", 0.7)];
    const x = selectPeers(subject, set);
    const y = selectPeers(subject, [...set].reverse());
    expect(x.selected.map((s) => s.profile.domain)).toEqual(y.selected.map((s) => s.profile.domain));
  });

  it("explains a selection in plain language", () => {
    const c = candidate("steelandsaddle.com");
    const text = explainSelection(subject, c, "direct");
    expect(text).toMatch(/^Direct peer:/);
    expect(text).not.toMatch(new RegExp(`${String.fromCharCode(0x2014)}|${String.fromCharCode(0x2013)}`));
  });
});

describe("staff overrides", () => {
  const start = (): PeerSet => ({ subject, peers: [], log: [] });
  const meta = { by: "usr_1", at: "2026-12-07T12:00:00Z" };
  const c = (d: string) => candidate(d);

  it("adds, removes and replaces with a log of who, when and why", () => {
    let s = addPeer(start(), c("a.com"), { ...meta, class: "direct" });
    s = addPeer(s, c("b.com"), { ...meta, class: "direct" });
    s = removePeer(s, "a.com", { ...meta, reason: "Closed down" });
    expect(acceptedPeers(s).map((p) => p.candidate.profile.domain)).toEqual(["b.com"]);
    s = replacePeer(s, "b.com", c("c.com"), { ...meta, class: "direct", reason: "Better match" });
    expect(acceptedPeers(s).map((p) => p.candidate.profile.domain)).toEqual(["c.com"]);
    expect(s.peers.find((p) => p.candidate.profile.domain === "b.com")).toMatchObject({ status: "replaced", replacedBy: "c.com" });
    expect(s.log.map((l) => l.action)).toEqual(["add", "add", "remove", "replace"]);
    expect(s.log.at(-1)).toMatchObject({ domain: "b.com", with: "c.com", reason: "Better match", by: "usr_1" });
  });

  it("requires a reason to remove or replace", () => {
    const s = addPeer(start(), c("a.com"), { ...meta, class: "direct" });
    expect(() => removePeer(s, "a.com", { ...meta, reason: "  " })).toThrow(OverrideError);
    expect(() => replacePeer(s, "a.com", c("b.com"), { ...meta, class: "direct", reason: "" })).toThrow(OverrideError);
  });

  it("requires a written justification for aspirational picks, marketplaces and very different scale", () => {
    expect(() => addPeer(start(), c("senderoprovisions.com"), { ...meta, class: "aspirational" })).toThrow(/justification/);
    expect(() => addPeer(start(), c("etsy.com"), { ...meta, class: "search" })).toThrow(/marketplace/);
    expect(() => addPeer(start(), candidate("bootbarn.com", { sitemapUrls: 90_000 }), { ...meta, class: "direct" })).toThrow(/large national retailer/);
    const ok = addPeer(start(), candidate("bootbarn.com", { sitemapUrls: 90_000 }), { ...meta, class: "direct", justification: "Owner specifically asked to be measured against Boot Barn's product pages" });
    expect(acceptedPeers(ok)).toHaveLength(1);
    expect(ok.log[0].reason).toMatch(/Owner specifically/);
  });

  it("caps the set, refuses duplicates and the subject itself", () => {
    let s = start();
    for (let i = 0; i < MAX_PEERS; i++) s = addPeer(s, c(`p${i}.com`), { ...meta, class: "direct" });
    expect(() => addPeer(s, c("extra.com"), { ...meta, class: "direct" })).toThrow(/limited to 5/);
    expect(() => addPeer(s, c("p0.com"), { ...meta, class: "direct" })).toThrow(/already/);
    expect(() => addPeer(start(), c("punchycowboy.com"), { ...meta, class: "direct" })).toThrow(/own competitor/);
  });

  it("does not mutate the previous state", () => {
    const s0 = start();
    addPeer(s0, c("a.com"), { ...meta, class: "direct" });
    expect(s0.peers).toHaveLength(0);
    expect(s0.log).toHaveLength(0);
  });
});

describe("discovery", () => {
  it("builds discovery queries from the business's own vocabulary, with a branded query kept separate", () => {
    const qs = generateDiscoveryQueries(subject);
    expect(qs.length).toBeGreaterThanOrEqual(4);
    expect(qs.length).toBeLessThanOrEqual(8);
    expect(qs.some((q) => /graphic tee/.test(q.query))).toBe(true);
    const branded = qs.filter((q) => q.branded);
    expect(branded).toHaveLength(1);
    expect(branded[0].query).toBe("Punchy Cowboy");
    expect(new Set(qs.map((q) => q.query)).size).toBe(qs.length);
  });
  it("uses near-me and town queries for local businesses and not for national ecommerce", () => {
    const local = profile("casaverde.com", { name: "Casa Verde", businessModel: "local_physical", industry: "restaurants_hospitality", terms: terms("mexican restaurant", "tacos", "brunch"), geo: { city: "Austin", region: "TX", country: "US" } });
    const lq = generateDiscoveryQueries(local).map((q) => q.query);
    expect(lq.some((q) => /near me/.test(q))).toBe(true);
    expect(lq.some((q) => /Austin TX/.test(q))).toBe(true);
    expect(generateDiscoveryQueries(subject).some((q) => /near me/.test(q.query))).toBe(false);
  });
  it("is deterministic", () => {
    expect(generateDiscoveryQueries(subject)).toEqual(generateDiscoveryQueries(subject));
    expect(productPhrases(subject, 3)).toEqual(productPhrases(subject, 3));
  });

  const serp = (query: string, domains: string[], intent: SerpObservation["intent"] = "commercial"): SerpObservation => ({
    query, intent, engine: "google", location: "United States", language: "en", device: "mobile", depth: 20, fetchedAt: "2026-12-07T00:00:00Z", features: [],
    items: domains.map((d, i) => ({ rank: i + 1, type: "organic" as const, url: `https://www.${d}/page`, domain: `www.${d}`, title: `${d} title` })),
    subject: { rank: null, inSampledDepth: false }, note: "Absence within the sampled depth does not mean the page is not indexed.",
  });

  it("collects candidates only from observed results, splits out marketplaces, drops the subject, and ignores branded queries", () => {
    const r = candidatesFromSerp(
      [serp("graphic tees", ["etsy.com", "steelandsaddle.com", "punchycowboy.com", "bootbarn.com"]), serp("western tees", ["steelandsaddle.com", "teepublic.com", "doubler.com"]), serp("Punchy Cowboy", ["punchycowboy.com", "other.com"], "branded")],
      "punchycowboy.com",
    );
    expect(r.queriesSampled).toBe(2);
    // equal appearances are ordered by best rank: doubler.com ranked 3rd, bootbarn.com 4th
    expect(r.candidates.map((c) => c.domain)).toEqual(["steelandsaddle.com", "doubler.com", "bootbarn.com"]);
    expect(r.candidates[0]).toMatchObject({ appearances: 2, bestRank: 1 });
    expect(r.marketplaces.map((m) => m.domain).sort()).toEqual(["etsy.com", "teepublic.com"]);
    expect(r.candidates.find((c) => c.domain === "other.com")).toBeUndefined();
  });
  it("counts a domain once per query even if it occupies several positions", () => {
    const r = candidatesFromSerp([serp("tees", ["a.com", "a.com", "a.com"])], "x.com");
    expect(r.candidates[0].appearances).toBe(1);
  });
});

describe("explainSelection wording", () => {
  it("does not list a word next to the longer phrase that contains it", () => {
    const terms = { "long sleeve": 3, long: 2, "t-shirt": 2 };
    const subj = { ...subject, terms };
    const c = candidate("steelandsaddle.com");
    const text = explainSelection(subj, { ...c, profile: { ...c.profile, terms: { ...terms, "t-shirt": 1 } } }, "search");
    expect(text).toMatch(/Both feature (long sleeve, t-shirt|t-shirt, long sleeve)\./);
    expect(text).not.toMatch(/, long[,.]|feature long,/);
  });
});
