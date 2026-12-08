import { describe, expect, it } from "vitest";
import type { Evidence } from "@/engine/core/evidence-kinds";
import { DESIGN_CRITERIA, EK } from "@/engine/core/evidence-kinds";
import { profileFor, INDUSTRY_PROFILES } from "@/engine/industry/profiles";
import { AEO_METHODOLOGY_NOTE, AEO_RULES } from "@/engine/rules/aeo";
import { CONVERSION_RULES } from "@/engine/rules/conversion";
import { ASSESSOR_CONFIDENCE, DESIGN_RULES, DESIGN_RULE_CRITERIA, DESIGN_RULE_KIND, UNREVIEWED_CONFIDENCE_CAP, designCriterionCoverage } from "@/engine/rules/design";
import { GEO_RULES } from "@/engine/rules/geo";
import { NO_AI_TESTS_REASON, clean, conditionKey, isRealProfileUrl, parsePrice } from "@/engine/rules/shared-b";
import { compareSites } from "@/engine/scoring/compare";
import { scoreSite, validateProfile, validateRegistry } from "@/engine/scoring/engine";
import { ALL_RULES as FULL_REGISTRY } from "@/engine/rules";
import type { RuleContext } from "@/engine/scoring/types";
import { FIXTURE_NOW, labEv, makePage, pageEv } from "./fixtures/evidence";
import {
  ALL_RULES,
  AI_AGENTS,
  DASH_PATTERN,
  EM_DASH,
  EN_DASH,
  FIGURE_DASH,
  HORIZONTAL_BAR,
  U,
  aiAnswer,
  aiEv,
  assessment,
  assessmentEv,
  byId,
  collectStrings,
  commerce,
  contact,
  ctxOf,
  forms,
  journeyEv,
  mention,
  outcomeOf,
  policyPage,
  prompts,
  question,
  questionEv,
  resultOf,
  restaurantSite,
  robotsEv,
  scoredOf,
  serviceSite,
  sitemapEv,
  strongHome,
  strongProduct,
  structured,
  weakProduct,
} from "./fixtures/rule-helpers-b";

const CATEGORY_PREFIX: Record<string, string> = { aeo: "aeo.", geo: "geo.", design: "design.", conversion: "conversion." };
const FAMILY_PREFIX: Record<string, string> = { aeo: "aeo:", geo: "geo:", design: "design:", conversion: "conv:" };

/* ------------------------------ registry ------------------------------ */

describe("registry shape", () => {
  it("passes validateRegistry with all four rule sets together", () => {
    expect(() => validateRegistry([...AEO_RULES, ...GEO_RULES, ...DESIGN_RULES, ...CONVERSION_RULES])).not.toThrow();
  });

  it("has the planned number of rules per category", () => {
    expect(AEO_RULES).toHaveLength(7);
    expect(GEO_RULES).toHaveLength(10);
    expect(DESIGN_RULES).toHaveLength(12);
    expect(CONVERSION_RULES).toHaveLength(17);
  });

  it("has unique ids, each prefixed with its own category", () => {
    const ids = ALL_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of ALL_RULES) {
      expect(r.id.startsWith(CATEGORY_PREFIX[r.category]), r.id).toBe(true);
      expect(r.id.split(".").length, r.id).toBeGreaterThanOrEqual(3);
      expect(r.id, r.id).toMatch(/^[a-z0-9.-]+$/);
    }
  });

  it("prefixes every signal family with its category and never shares a family across categories", () => {
    const owner = new Map<string, string>();
    for (const r of ALL_RULES) {
      expect(r.signalFamily.startsWith(FAMILY_PREFIX[r.category]), r.id).toBe(true);
      const seen = owner.get(r.signalFamily);
      if (seen) expect(seen).toBe(r.category);
      owner.set(r.signalFamily, r.category);
    }
  });

  it("gives every rule a methodology, source, needs, positive weight and a recommendation", () => {
    for (const r of ALL_RULES) {
      expect(r.methodology.trim().length, r.id).toBeGreaterThan(40);
      expect(r.source.trim().length, r.id).toBeGreaterThan(0);
      expect(r.needs.length, r.id).toBeGreaterThan(0);
      expect(r.weight, r.id).toBeGreaterThan(0);
      expect(["minor", "moderate", "major"]).toContain(r.impact);
      // Version 2 marks a rule whose behaviour was corrected after the first pilot review (see the methodology history).
      expect([1, 2]).toContain(r.version);
      const text = r.recommend({ status: "scored", score: 0.4, measured: 0.4, measuredLabel: "x", evidenceIds: [], affectedUrls: [], confidence: 1 });
      expect(typeof text, r.id).toBe("string");
      expect(text.trim().length, r.id).toBeGreaterThan(20);
    }
  });

  it("puts each rule in a sensible group", () => {
    for (const r of AEO_RULES) expect(["readiness", "visibility"]).toContain(r.group);
    expect(byId("aeo.competitors.answer-gap").group).toBe("visibility");
    for (const r of DESIGN_RULES) expect(r.group).toBe("readiness");
    for (const r of CONVERSION_RULES) expect(r.group).toBe("commercial");
    expect(byId("geo.access.ai-crawlers").group).toBe("readiness");
    for (const r of GEO_RULES.filter((x) => !["geo.access.ai-crawlers", "geo.entity.consistency"].includes(x.id))) expect(r.group, r.id).toBe("visibility");
  });

  it("never uses an em dash or en dash in any rule text", () => {
    for (const r of ALL_RULES) {
      const text = [r.id, r.title, r.methodology, r.source, r.signalFamily, r.recommend({ status: "scored", score: 0.3, measured: 0.3, measuredLabel: "label", evidenceIds: [], affectedUrls: [], confidence: 1 })];
      for (const s of text) expect(DASH_PATTERN.test(s), `${r.id}: ${s.slice(0, 60)}`).toBe(false);
    }
  });

  it("does not claim that any tactic ensures AI citation, and does not score llms.txt", () => {
    for (const r of ALL_RULES) {
      const text = collectStrings([r.id, r.title, r.methodology, r.source, r.recommend({ status: "scored", score: 0.3, measured: 0.3, measuredLabel: "x", evidenceIds: [], affectedUrls: [], confidence: 1 })]).join(" ");
      expect(text, r.id).not.toMatch(/guarantee/i);
      expect(text, r.id).not.toMatch(/llms\.?txt/i);
    }
  });
});

/* ------------------------------ per-rule table ------------------------------ */

type Case = {
  id: string;
  strong: () => RuleContext;
  weak: () => RuleContext;
  /** A context where the evidence the rule needs is absent: must be unavailable, never zero. */
  missing?: () => RuleContext;
  /** A context where the rule does not apply. */
  na?: () => RuleContext;
};

const emptyStore = () => ctxOf();
const emptyService = () => ctxOf([], serviceSite);
const specificHeadings = [
  "How long does shipping to Canada take?",
  "Can I return a worn jacket for a refund?",
  "Which fabrics are safe to tumble dry?",
  "Do you restock sold out sizes?",
  "What is the warranty on zippers?",
  "How do I find my correct size?",
  "Can I change my delivery address later?",
  "Which payment methods do you accept?",
];

const cases: Case[] = [
  /* ---- AEO ---- */
  {
    id: "aeo.questions.coverage",
    strong: () => ctxOf(Array.from({ length: 10 }, () => questionEv())),
    weak: () => ctxOf([...Array.from({ length: 3 }, () => questionEv({ answerQuality: "buried" })), ...Array.from({ length: 7 }, () => questionEv({ answeredOnSite: false, answerQuality: "none" }))]),
    missing: emptyStore,
  },
  {
    id: "aeo.answers.directness",
    strong: () =>
      ctxOf(
        Array.from({ length: 4 }, (_, i) =>
          pageEv({ url: U(`/services/s${i}`), pageType: "service", h2s: ["What does a service call cost?", "How long does a repair take?", "Do you offer emergency repairs?"], wordCount: 500 }),
        ),
      ),
    weak: () =>
      ctxOf([
        pageEv({ url: U("/a"), pageType: "service", h2s: ["What does it cost?"], wordCount: 40 }),
        ...Array.from({ length: 4 }, (_, i) => pageEv({ url: U(`/b${i}`), pageType: "service", h2s: ["Our services"], wordCount: 300 })),
      ]),
    missing: emptyStore,
  },
  {
    id: "aeo.faq.quality",
    strong: () =>
      ctxOf([
        strongHome(),
        pageEv({ url: U("/faq"), pageType: "faq", h2s: specificHeadings, wordCount: 900, structuredData: structured([{ type: ["FAQPage"], props: [], faq: 8 }]) }),
      ]),
    weak: () => ctxOf([pageEv({ url: U("/faq"), pageType: "other", h2s: Array.from({ length: 20 }, () => "Why choose us?"), wordCount: 300 })]),
    missing: emptyStore,
  },
  {
    id: "aeo.entity.clarity",
    strong: () => ctxOf([strongHome()]),
    weak: () => ctxOf([strongHome({ textSample: "Welcome. Click here to read more about things." })]),
    missing: emptyStore,
  },
  {
    id: "aeo.content.product-service-answers",
    strong: () => ctxOf([strongProduct(1), strongProduct(2)]),
    weak: () => ctxOf([weakProduct(1), weakProduct(2)]),
    missing: emptyStore,
    na: () => ctxOf([], { industry: "nonprofit", businessModel: "online_service" }),
  },
  {
    id: "aeo.content.decision-guides",
    strong: () =>
      ctxOf(Array.from({ length: 3 }, (_, i) => pageEv({ url: U(`/guides/g${i}`), pageType: "article", title: "How to choose a rain jacket: a buying guide", h1s: ["How to choose a rain jacket"], wordCount: 800 }))),
    weak: () => ctxOf([pageEv({ url: U("/guides/g"), pageType: "article", title: "Buying guide", wordCount: 100 })]),
    missing: emptyStore,
    na: () => ctxOf([], restaurantSite),
  },
  {
    id: "aeo.competitors.answer-gap",
    strong: () => ctxOf(Array.from({ length: 10 }, () => questionEv({ competitorAnswersBetter: null }))),
    weak: () => ctxOf(Array.from({ length: 10 }, (_, i) => questionEv({ competitorAnswersBetter: i < 8 ? { domain: "rival.test" } : null }))),
    missing: () => ctxOf(Array.from({ length: 10 }, () => questionEv())),
  },

  /* ---- GEO ---- */
  {
    id: "geo.access.ai-crawlers",
    strong: () => ctxOf([robotsEv([])]),
    weak: () => ctxOf([robotsEv(["GPTBot", "Google-Extended", "PerplexityBot", "ClaudeBot"])]),
    missing: emptyStore,
  },
  {
    id: "geo.visibility.mention-rate",
    strong: () => ctxOf(prompts(6)),
    weak: () => ctxOf(prompts(6, "discovery", (i) => (i === 0 ? {} : { mentions: [] }))),
    missing: emptyStore,
  },
  {
    id: "geo.visibility.recommendation-rate",
    strong: () => ctxOf(prompts(6)),
    weak: () => ctxOf(prompts(6, "discovery", () => ({ mentions: [mention({ recommended: false })] }))),
    missing: emptyStore,
  },
  {
    id: "geo.visibility.citation-rate",
    strong: () => ctxOf(prompts(6, "discovery", () => ({ citations: [{ url: "https://www.example.test/guide", domain: "www.example.test" }] }))),
    weak: () => ctxOf(prompts(6, "discovery", () => ({ citations: [{ url: "https://other.test/x", domain: "other.test" }] }))),
    missing: () => ctxOf(prompts(4)),
  },
  {
    id: "geo.visibility.share-of-voice",
    strong: () => ctxOf(prompts(6)),
    weak: () =>
      ctxOf(
        prompts(6, "discovery", () => ({
          mentions: [mention(), ...Array.from({ length: 7 }, (_, k) => mention({ entity: `Rival ${k}`, isSubject: false, domain: `rival${k}.test`, recommended: false }))],
        })),
      ),
    missing: emptyStore,
  },
  {
    id: "geo.accuracy.claims",
    strong: () => ctxOf(prompts(6, "discovery", () => ({ mentions: [mention({ accurate: true })] }))),
    weak: () => ctxOf(prompts(6, "discovery", (i) => ({ mentions: [mention({ accurate: i === 0 })] }))),
    missing: () => ctxOf(prompts(4)),
  },
  {
    id: "geo.brand.prompt-performance",
    strong: () => ctxOf(prompts(4, "brand", () => ({ mentions: [mention({ accurate: true })], citations: [{ url: U("/"), domain: "example.test" }] }))),
    weak: () => ctxOf(prompts(4, "brand", () => ({ mentions: [], citations: [{ url: "https://other.test/", domain: "other.test" }] }))),
    missing: emptyStore,
  },
  {
    id: "geo.entity.consistency",
    strong: () =>
      ctxOf([
        strongHome({
          structuredData: structured([
            { type: ["Organization"], props: [], name: "Example Store", sameAs: ["https://www.facebook.com/examplestore", "https://www.instagram.com/examplestore", "https://www.linkedin.com/company/examplestore"] },
          ]),
        }),
        pageEv({ url: U("/about"), pageType: "about", structuredData: structured([{ type: ["Organization"], props: [], name: "Example Store, Inc." }]) }),
      ]),
    weak: () =>
      ctxOf([
        strongHome({ structuredData: structured([{ type: ["Organization"], props: [], name: "Example Store", sameAs: ["https://facebook.com/", "https://example.test/profile"] }]) }),
        pageEv({ url: U("/about"), pageType: "about", structuredData: structured([{ type: ["Organization"], props: [], name: "Totally Different Co" }]) }),
      ]),
    missing: emptyStore,
  },
  {
    id: "geo.local.ai-presence",
    strong: () => ctxOf(prompts(4, "local"), serviceSite),
    weak: () => ctxOf(prompts(4, "local", () => ({ mentions: [] })), serviceSite),
    missing: emptyService,
    na: () => ctxOf(prompts(4, "local")),
  },
  {
    id: "geo.stability.agreement",
    strong: () => ctxOf([0, 1, 2].flatMap((p) => [0, 1, 2].map((r) => aiEv({ prompt: `p${p}`, repeatIndex: r })))),
    weak: () => ctxOf([0, 1, 2].flatMap((p) => [aiEv({ prompt: `p${p}`, repeatIndex: 0 }), aiEv({ prompt: `p${p}`, repeatIndex: 1, mentions: [] })])),
    missing: () => ctxOf(prompts(4)),
  },

  /* ---- DESIGN: ten judged rules ---- */
  ...DESIGN_RULES.filter((r) => DESIGN_RULE_KIND[r.id] === "judged").map(
    (r): Case => ({ id: r.id, strong: () => ctxOf([assessmentEv(4)]), weak: () => ctxOf([assessmentEv(1)]), missing: emptyStore }),
  ),
  /* ---- DESIGN: measured proxies ---- */
  {
    id: "design.brand.presence-consistency",
    strong: () =>
      ctxOf([
        strongHome(),
        pageEv({ url: U("/about"), pageType: "about", title: "About | Example Store", og: { image: U("/og.png") } }),
        pageEv({ url: U("/contact"), pageType: "contact", title: "Contact | Example Store", og: { image: U("/og.png") } }),
      ]),
    weak: () => ctxOf([pageEv({ url: U("/"), pageType: "home", title: "Welcome", favicon: false }), pageEv({ url: U("/about"), title: "About", favicon: false })]),
    missing: emptyStore,
  },
  {
    id: "design.imagery.hero-delivery",
    strong: () => ctxOf([strongHome(), labEv("desktop", { lcpElement: { kind: "image" } })]),
    weak: () => ctxOf([pageEv({ url: U("/"), pageType: "home" }), labEv("mobile", { lcpElement: { kind: "text" } })]),
    missing: emptyStore,
  },

  /* ---- CONVERSION: commerce ---- */
  { id: "conversion.cart.add-to-cart-clarity", strong: () => ctxOf([strongProduct(1), strongProduct(2)]), weak: () => ctxOf([weakProduct(1), weakProduct(2)]), missing: emptyStore, na: () => ctxOf([], restaurantSite) },
  { id: "conversion.price.visibility-consistency", strong: () => ctxOf([strongProduct(1), strongProduct(2)]), weak: () => ctxOf([weakProduct(1)]), missing: emptyStore, na: () => ctxOf([], restaurantSite) },
  {
    id: "conversion.variants.selection",
    strong: () => ctxOf([strongProduct(1), strongProduct(2)]),
    weak: () => ctxOf([weakProduct(1), weakProduct(2)]),
    missing: emptyStore,
    na: () => ctxOf([strongProduct(1)], { industry: "retail", businessModel: "local_physical" }),
  },
  {
    id: "conversion.size-guide.availability",
    strong: () => ctxOf([strongProduct(1), strongProduct(2)]),
    weak: () => ctxOf([weakProduct(1), weakProduct(2)]),
    missing: emptyStore,
    na: () => ctxOf([strongProduct(1)], { industry: "retail", businessModel: "local_physical" }),
  },
  {
    id: "conversion.shipping.info-discoverable",
    strong: () => ctxOf([policyPage(), strongProduct(1)]),
    weak: () => ctxOf([weakProduct(1)]),
    missing: emptyStore,
    na: () => ctxOf([], restaurantSite),
  },
  {
    id: "conversion.returns.info-discoverable",
    strong: () => ctxOf([policyPage(), strongProduct(1)]),
    weak: () => ctxOf([weakProduct(1)]),
    missing: emptyStore,
    na: () => ctxOf([], restaurantSite),
  },
  { id: "conversion.proof.reviews", strong: () => ctxOf([strongProduct(1), strongProduct(2)]), weak: () => ctxOf([weakProduct(1)]), missing: emptyStore, na: () => ctxOf([], restaurantSite) },
  { id: "conversion.product.completeness", strong: () => ctxOf([strongProduct(1), strongProduct(2)]), weak: () => ctxOf([weakProduct(1)]), missing: emptyStore, na: () => ctxOf([], restaurantSite) },
  {
    id: "conversion.collection.navigation",
    strong: () => ctxOf([pageEv({ url: U("/collections/all"), pageType: "collection", commerce: commerce({ productGridItems: 24, filterControls: 5, paginationLinks: 3 }) })]),
    weak: () => ctxOf([pageEv({ url: U("/collections/all"), pageType: "collection", commerce: commerce({ productGridItems: 60 }) })]),
    missing: () => ctxOf([strongProduct(1)]),
    na: () => ctxOf([], restaurantSite),
  },
  {
    id: "conversion.search.site-search",
    strong: () => ctxOf([sitemapEv({ urlsByType: { product: 200 } }), strongHome({ forms: forms({ count: 1, search: true, fieldCounts: [1] }) })]),
    weak: () => ctxOf([sitemapEv({ urlsByType: { product: 200 } }), strongHome()]),
    missing: emptyStore,
    na: () => ctxOf([sitemapEv({ urlsByType: { product: 10 } }), strongHome()]),
  },
  {
    id: "conversion.checkout.trust",
    strong: () => ctxOf([pageEv({ url: U("/cart"), pageType: "cart", commerce: commerce({ paymentBadges: ["visa", "mastercard", "paypal"], guestCheckoutHint: true }) }), strongProduct(1)]),
    weak: () => ctxOf([pageEv({ url: U("/cart"), pageType: "cart", commerce: commerce({ paymentBadges: [] }) }), weakProduct(1)]),
    missing: () => ctxOf([strongHome()]),
    na: () => ctxOf([], restaurantSite),
  },
  { id: "conversion.mobile.purchase-path", strong: () => ctxOf([strongProduct(1), strongProduct(2)]), weak: () => ctxOf([weakProduct(1), weakProduct(2)]), missing: emptyStore, na: () => ctxOf([], restaurantSite) },
  { id: "conversion.journey.friction", strong: () => ctxOf([journeyEv()]), weak: () => ctxOf([journeyEv({ frictionCount: 6 })]), missing: emptyStore },

  /* ---- CONVERSION: service and local ---- */
  {
    id: "conversion.contact.primary-action",
    strong: () => ctxOf([pageEv({ url: U("/"), pageType: "home", contact: contact({ tel: ["+15551234567"], contactFormPresent: true }) })], serviceSite),
    weak: () => ctxOf([pageEv({ url: U("/"), pageType: "home" }), pageEv({ url: U("/contact"), pageType: "contact", contact: contact({ tel: ["+15551234567"] }) })], serviceSite),
    missing: emptyService,
    na: () => ctxOf([strongProduct(1)]),
  },
  {
    id: "conversion.contact.form-friction",
    strong: () => ctxOf([pageEv({ url: U("/contact"), pageType: "contact", contact: contact({ contactFormPresent: true }), forms: forms({ count: 1, fieldCounts: [4] }) })], serviceSite),
    weak: () => ctxOf([pageEv({ url: U("/contact"), pageType: "contact", contact: contact({ contactFormPresent: true }), forms: forms({ count: 1, fieldCounts: [14] }) })], serviceSite),
    na: () => ctxOf([pageEv({ url: U("/"), pageType: "home" })], serviceSite),
  },
  {
    id: "conversion.local.hours-address",
    strong: () => ctxOf([pageEv({ url: U("/contact"), pageType: "contact", contact: contact({ addressText: "1 Main Street, Austin TX", hoursText: "Mon to Fri 8am to 5pm" }) })], serviceSite),
    weak: () => ctxOf([pageEv({ url: U("/"), pageType: "home" })], serviceSite),
    missing: emptyService,
    na: () => ctxOf([pageEv({ url: U("/"), pageType: "home" })]),
  },
  {
    id: "conversion.booking.path",
    strong: () => ctxOf([pageEv({ url: U("/"), pageType: "home", contact: contact({ bookingLinks: ["https://acmeplumbing.test/book"] }) })], serviceSite),
    weak: () => ctxOf([pageEv({ url: U("/"), pageType: "home" })], serviceSite),
    missing: emptyService,
    na: () => ctxOf([pageEv({ url: U("/"), pageType: "home" })], { industry: "nonprofit", businessModel: "online_service" }),
  },
];

describe("every rule is covered by the table", () => {
  it("has a case for each rule id and no stray cases", () => {
    expect(cases.map((c) => c.id).sort()).toEqual(ALL_RULES.map((r) => r.id).sort());
  });
});

describe.each(cases)("$id", (c) => {
  const rule = byId(c.id);

  it("scores strong evidence high and weak evidence lower", () => {
    const strong = scoredOf(rule, c.strong());
    const weak = scoredOf(rule, c.weak());
    expect(strong.score).toBeGreaterThanOrEqual(0.8);
    expect(weak.score).toBeLessThan(strong.score);
    expect(weak.score).toBeLessThan(0.8);
  });

  it("returns well-formed outcomes: bounded numbers, real evidence ids, specific labels and a recommendation", () => {
    for (const make of [c.strong, c.weak]) {
      const ctx = make();
      const o = scoredOf(rule, ctx);
      expect(o.score).toBeGreaterThanOrEqual(0);
      expect(o.score).toBeLessThanOrEqual(1);
      expect(o.confidence).toBeGreaterThan(0);
      expect(o.confidence).toBeLessThanOrEqual(1);
      expect(o.measuredLabel.trim().length).toBeGreaterThan(8);
      expect(o.evidenceIds.length).toBeGreaterThan(0);
      const known = new Set(ctx.bundle.records.map((r) => r.id));
      for (const id of o.evidenceIds) expect(known.has(id), `${rule.id} cites unknown evidence ${id}`).toBe(true);
      expect(Array.isArray(o.affectedUrls)).toBe(true);
    }
    const weak = scoredOf(rule, c.weak());
    const rec = rule.recommend(weak);
    expect(typeof rec).toBe("string");
    expect(rec.trim().length).toBeGreaterThan(20);
    expect(rec).not.toMatch(/guarantee/i);
  });

  it("never emits an em dash or en dash and never throws through the engine", () => {
    for (const make of [c.strong, c.weak, c.missing, c.na].filter((m): m is () => RuleContext => !!m)) {
      const ctx = make();
      const result = resultOf(rule, ctx);
      expect(result.reason ?? "", rule.id).not.toMatch(/^Rule error/);
      for (const s of collectStrings(result)) expect(DASH_PATTERN.test(s), `${rule.id}: ${s.slice(0, 80)}`).toBe(false);
    }
  });

  it("is deterministic", () => {
    const ctx = c.strong();
    expect(JSON.stringify(scoredOf(rule, ctx))).toBe(JSON.stringify(scoredOf(rule, ctx)));
  });

  if (c.missing) {
    it("is unavailable, never zero, when the evidence is missing", () => {
      const ctx = c.missing!();
      const o = outcomeOf(rule, ctx);
      expect(o.status).toBe("unavailable");
      if (o.status === "unavailable") expect(o.reason.trim().length).toBeGreaterThan(10);
      const result = resultOf(rule, ctx);
      expect(result.status).toBe("unavailable");
      expect(result.score).toBeNull();
      expect(result.points).toBeNull();
    });
  }

  if (c.na) {
    it("is not applicable, with a reason, where it does not apply", () => {
      const o = outcomeOf(rule, c.na!());
      expect(o.status).toBe("not_applicable");
      if (o.status === "not_applicable") expect(o.reason.trim().length).toBeGreaterThan(10);
      expect(resultOf(rule, c.na!()).applicable).toBe(false);
    });
  }
});

/* ------------------------------ AEO specifics ------------------------------ */

describe("AEO", () => {
  it("states in every methodology that AEO is not a universal ranking formula", () => {
    expect(AEO_METHODOLOGY_NOTE).toMatch(/AEO is not a universal ranking formula/);
    for (const r of AEO_RULES) expect(r.methodology, r.id).toMatch(/AEO is not a universal ranking formula/);
  });

  it("does not read structured data validity, titles or meta descriptions as a score input", () => {
    for (const r of AEO_RULES) expect(r.methodology, r.id).toMatch(/Search visibility/);
  });

  it("weights question answer quality: direct 1, partial 0.6, buried 0.3, none 0", () => {
    const ctx = ctxOf([
      questionEv({ answerQuality: "direct" }),
      questionEv({ answerQuality: "partial" }),
      questionEv({ answerQuality: "buried" }),
      questionEv({ answeredOnSite: false, answerQuality: "none" }),
    ]);
    expect(scoredOf(byId("aeo.questions.coverage"), ctx).score).toBeCloseTo((1 + 0.6 + 0.3 + 0) / 4, 5);
  });

  it("treats a question as unanswered when it is not answered on site, whatever the stored quality", () => {
    const ctx = ctxOf([questionEv({ answeredOnSite: false, answerQuality: "direct" })]);
    expect(scoredOf(byId("aeo.questions.coverage"), ctx).score).toBe(0);
  });

  describe("FAQ quality", () => {
    const faq = byId("aeo.faq.quality");
    const visible = (extra: Partial<Parameters<typeof makePage>[0]> = {}) =>
      pageEv({ url: U("/help"), pageType: "other", h2s: specificHeadings.slice(0, 2), wordCount: 300, ...extra });

    it("gives FAQPage markup no credit when it does not match visible content", () => {
      const noSchema = scoredOf(faq, ctxOf([visible()]));
      const mismatched = scoredOf(faq, ctxOf([visible({ structuredData: structured([{ type: ["FAQPage"], props: [], faq: 6 }]) })]));
      const matched = scoredOf(faq, ctxOf([visible({ structuredData: structured([{ type: ["FAQPage"], props: [], faq: 2 }]) })]));
      expect(mismatched.score).toBeCloseTo(noSchema.score, 10);
      expect(matched.score).toBeGreaterThan(noSchema.score);
      expect(mismatched.measuredLabel).toMatch(/no credit/);
      expect(matched.measuredLabel).toMatch(/matches visible content/);
    });

    it("gives markup alone, with nothing visible, no credit at all", () => {
      const markupOnly = scoredOf(faq, ctxOf([pageEv({ url: U("/"), pageType: "home", wordCount: 300, structuredData: structured([{ type: ["FAQPage"], props: [], faq: 10 }]) })]));
      const nothing = scoredOf(faq, ctxOf([pageEv({ url: U("/"), pageType: "home", wordCount: 300 })]));
      expect(markupOnly.score).toBe(0);
      expect(nothing.score).toBe(0);
      expect(faq.recommend(markupOnly)).toMatch(/visible/);
    });

    it("accepts markup on an FAQ page whose questions are H3 headings that can be read", () => {
      const h3s = specificHeadings.slice(0, 6);
      const o = scoredOf(faq, ctxOf([pageEv({ url: U("/faq"), pageType: "faq", wordCount: 600, h3Count: 6, h3s, structuredData: structured([{ type: ["FAQPage"], props: [], faq: 6 }]) })]));
      expect(o.measuredLabel).toMatch(/matches visible content/);
    });

    it("does not invent questions from word and heading counts on a page whose headings are not questions", () => {
      const categories = ["Orders", "Shipping", "Returns", "Sizing", "Care", "Contact us", "Gift cards"];
      const page = pageEv({ url: U("/pages/help-center"), pageType: "faq", wordCount: 87, h3Count: 7, h3s: categories });
      const o = scoredOf(faq, ctxOf([page]));
      expect(o.score).toBe(0);
      const marked = scoredOf(faq, ctxOf([pageEv({ url: U("/faq"), pageType: "faq", wordCount: 2500, h3Count: 35, h3s: categories, structuredData: structured([{ type: ["FAQPage"], props: [], faq: 35 }]) })]));
      expect(marked.measuredLabel).not.toMatch(/matches visible content/);
    });

    it("penalises FAQ stuffing: many generic questions over thin content", () => {
      const healthy = scoredOf(faq, ctxOf([visible({ h2s: specificHeadings.slice(0, 6), wordCount: 700 })]));
      const stuffed = scoredOf(faq, ctxOf([visible({ h2s: Array.from({ length: 24 }, (_, i) => (i % 2 ? "Why choose us?" : "What do we do?")), wordCount: 320 })]));
      expect(stuffed.score).toBeLessThan(healthy.score);
      expect(stuffed.measuredLabel).toMatch(/stuffed/);
    });

    it("counts question labels on accordion buttons as visible FAQ content", () => {
      const qs = ["What material is this item made of?", "What USA ship methods are available?", "What is the Return/Exchange policy?"];
      const o = scoredOf(faq, ctxOf([visible({ h2s: ["Mug FAQ"], accordionQuestions: qs })]));
      expect(o.measuredLabel).toMatch(/3 visible questions/);
      expect(o.score).toBeGreaterThan(0);
    });

    it("says where FAQ content is when it sits only on pages marked noindex", () => {
      const qs = ["What material is this item made of?", "What USA ship methods are available?", "What is the Return/Exchange policy?"];
      const o = scoredOf(faq, ctxOf([pageEv({ url: U("/"), pageType: "home", wordCount: 300 }), visible({ url: U("/products/a"), pageType: "product", noindex: true, h2s: ["Mug FAQ"], accordionQuestions: qs })]));
      expect(o.measuredLabel).toMatch(/No FAQ content on the 1 indexable page read; 1 other page has FAQ content but is marked noindex/);
    });

    it("rewards specific questions over boilerplate ones", () => {
      const specific = scoredOf(faq, ctxOf([visible({ h2s: specificHeadings.slice(0, 6), wordCount: 700 })]));
      const generic = scoredOf(faq, ctxOf([visible({ h2s: ["Why choose us?", "Who are we?", "What do we do?", "How can we help?", "Why work with us?", "What makes us different?"], wordCount: 700 })]));
      expect(generic.score).toBeLessThan(specific.score);
    });
  });

  it("requires a place for local businesses but not for national stores", () => {
    const entity = byId("aeo.entity.clarity");
    const noPlace = strongHome({ textSample: "Acme Plumbing is a plumbing company that offers drain cleaning and water heater repair." });
    const withPlace = strongHome({ textSample: "Acme Plumbing is a plumbing company serving Austin that offers drain cleaning and water heater repair." });
    const local = scoredOf(entity, ctxOf([noPlace], serviceSite));
    expect(local.score).toBeCloseTo(2 / 3, 5);
    expect(local.measuredLabel).toMatch(/missing: where/);
    expect(scoredOf(entity, ctxOf([withPlace], serviceSite)).score).toBe(1);
    const national = scoredOf(entity, ctxOf([noPlace], { label: "Acme Plumbing", industry: "home_services", businessModel: "online_service" }));
    expect(national.score).toBe(1);
  });

  it("reports entity clarity as unavailable when no home text was captured", () => {
    expect(outcomeOf(byId("aeo.entity.clarity"), ctxOf([strongHome({ textSample: "" })])).status).toBe("unavailable");
  });

  it("checks local service answers in text: hours, area, pricing basis and booking", () => {
    const rule = byId("aeo.content.product-service-answers");
    const rich = ctxOf(
      [
        pageEv({ url: U("/"), pageType: "home", textSample: "Serving Austin. Free quote on every job. Book an appointment online.", contact: contact({ hoursText: "Mon to Fri 8 to 5", addressText: "1 Main St" }) }),
      ],
      serviceSite,
    );
    const poor = ctxOf([pageEv({ url: U("/"), pageType: "home", textSample: "Welcome to our website." })], serviceSite);
    expect(scoredOf(rule, rich).score).toBe(1);
    const p = scoredOf(rule, poor);
    expect(p.score).toBe(0);
    expect(p.measuredLabel).toMatch(/missing: hours, area served or address, pricing basis, how to book or enquire/);
  });

  it("names the competitor and ignores questions that were never compared", () => {
    const o = scoredOf(
      byId("aeo.competitors.answer-gap"),
      ctxOf([questionEv({ competitorAnswersBetter: { domain: "rival.test" } }), questionEv({ competitorAnswersBetter: null }), questionEv()]),
    );
    expect(o.score).toBe(0.5);
    expect(o.measuredLabel).toMatch(/rival\.test/);
    expect(o.measuredLabel).toMatch(/1 of 2 compared questions/);
  });

  it("caps confidence so generated questions never read as a hard measurement", () => {
    const o = scoredOf(byId("aeo.questions.coverage"), ctxOf(Array.from({ length: 10 }, () => questionEv())));
    expect(o.confidence).toBeLessThanOrEqual(0.85);
    const few = scoredOf(byId("aeo.questions.coverage"), ctxOf([questionEv(), questionEv()]));
    expect(few.confidence).toBeLessThan(o.confidence);
  });

  it("zeroes confidence when the evidence is demo data", () => {
    const demo: Evidence = { ...questionEv(), provenance: { mode: "demo", provider: "fixture", collectedAt: FIXTURE_NOW } };
    expect(scoredOf(byId("aeo.questions.coverage"), ctxOf([demo])).confidence).toBe(0);
  });

  it("builds the question fixture with every field a rule can read", () => {
    expect(question().answerQuality).toBe("direct");
  });
});

/* ------------------------------ GEO specifics ------------------------------ */

describe("GEO", () => {
  const aiRules = GEO_RULES.filter((r) => r.needs.includes(EK.AI_ANSWER));

  it("is unavailable with the exact reason, never zero, when no AI tests were run", () => {
    expect(aiRules).toHaveLength(8);
    for (const r of aiRules) {
      const ctx = r.id === "geo.local.ai-presence" ? ctxOf([], serviceSite) : ctxOf();
      const o = outcomeOf(r, ctx);
      expect(o, r.id).toEqual({ status: "unavailable", reason: NO_AI_TESTS_REASON });
      expect(resultOf(r, ctx).score).toBeNull();
    }
    expect(NO_AI_TESTS_REASON).toBe("No AI visibility tests were run for this site");
  });

  it("states the Google guidance and the comparability rule in every methodology", () => {
    for (const r of GEO_RULES) {
      expect(r.methodology, r.id).toMatch(/no special markup is required for AI Overviews or AI Mode/);
      expect(r.methodology, r.id).toMatch(/normal Search eligibility/);
      expect(r.methodology, r.id).toMatch(/never compared as equal/);
    }
  });

  describe("conditions", () => {
    const rule = byId("geo.visibility.mention-rate");
    const conditionsFor = (over: NonNullable<Parameters<typeof aiAnswer>[0]>) => scoredOf(rule, ctxOf(prompts(3, "discovery", () => over))).conditions;

    it("records platform, mode and geo in a readable string", () => {
      expect(conditionsFor({})).toBe("ai|chatgpt|api_simulated|US");
      expect(conditionKey(aiAnswer({ platform: "perplexity", mode: "consumer_observed", geo: "GB" }))).toBe("ai|perplexity|consumer_observed|GB");
      expect(conditionKey(aiAnswer({ geo: undefined }))).toBe("ai|chatgpt|api_simulated|unspecified");
    });

    it("gives API-simulated and consumer-observed results different conditions", () => {
      const api = conditionsFor({ mode: "api_simulated" });
      const consumer = conditionsFor({ mode: "consumer_observed" });
      const analyst = conditionsFor({ mode: "web_search_analyst" });
      const manual = conditionsFor({ mode: "manual_import" });
      expect(new Set([api, consumer, analyst, manual]).size).toBe(4);
    });

    it("also separates platform and location", () => {
      expect(conditionsFor({ platform: "perplexity" })).not.toBe(conditionsFor({ platform: "chatgpt" }));
      expect(conditionsFor({ geo: "GB" })).not.toBe(conditionsFor({ geo: "US" }));
    });

    it("lists every condition when observations mix, in a stable order", () => {
      const mixed = ctxOf([
        ...prompts(2, "discovery", () => ({ mode: "consumer_observed" })),
        ...prompts(2, "comparison", () => ({ mode: "api_simulated" })),
      ]);
      expect(scoredOf(rule, mixed).conditions).toBe("ai|chatgpt|api_simulated|US;ai|chatgpt|consumer_observed|US");
    });

    it("makes like-for-like comparison refuse an API simulation against a consumer capture", () => {
      const profile = INDUSTRY_PROFILES.general;
      const rules = [byId("geo.access.ai-crawlers"), rule];
      const score = (mode: "api_simulated" | "consumer_observed", key: string) => {
        const ctx = ctxOf([robotsEv([]), ...prompts(3, "discovery", () => ({ mode }))]);
        return scoreSite({ rules, bundle: ctx.bundle, site: { ...ctx.site, siteKey: key }, profile, now: FIXTURE_NOW });
      };
      const c = compareSites(
        [
          { key: "subject", label: "subject", role: "subject", score: score("api_simulated", "subject") },
          { key: "peer", label: "peer", role: "peer", score: score("consumer_observed", "peer") },
        ],
        { profile, minSharedRules: 1, minSharedRatio: 0 },
      );
      expect(c.excluded.find((e) => e.comparabilityKey === rule.id)?.reason).toBe("condition_mismatch");
      expect(c.rows.find((r) => r.ruleId === rule.id)).toBeUndefined();
      expect(c.rows.find((r) => r.ruleId === "geo.access.ai-crawlers")).toBeDefined();
    });
  });

  describe("confidence by observation mode", () => {
    const rule = byId("geo.visibility.mention-rate");
    const confidenceFor = (mode: NonNullable<Parameters<typeof aiAnswer>[0]>) => scoredOf(rule, ctxOf(prompts(4, "discovery", () => mode))).confidence;
    it("is 0.7 for API simulation, 0.9 for consumer observed, 0.6 for analyst research and manual import", () => {
      expect(confidenceFor({ mode: "api_simulated" })).toBeCloseTo(0.7, 10);
      expect(confidenceFor({ mode: "consumer_observed" })).toBeCloseTo(0.9, 10);
      expect(confidenceFor({ mode: "web_search_analyst" })).toBeCloseTo(0.6, 10);
      expect(confidenceFor({ mode: "manual_import" })).toBeCloseTo(0.6, 10);
    });
    it("averages when modes mix and drops further for very small samples", () => {
      const mixed = scoredOf(rule, ctxOf([...prompts(2, "discovery", () => ({ mode: "consumer_observed" })), ...prompts(2, "comparison", () => ({ mode: "manual_import" }))])).confidence;
      expect(mixed).toBeCloseTo(0.75, 10);
      const tiny = scoredOf(rule, ctxOf(prompts(2, "discovery", () => ({ mode: "consumer_observed" })))).confidence;
      expect(tiny).toBeLessThan(0.9);
    });
    it("applies to every rule that reads AI answers", () => {
      const rich = (over: Parameters<typeof aiAnswer>[0] = {}) => ({ mode: "consumer_observed" as const, citations: [{ url: U("/"), domain: "example.test" }], mentions: [mention({ accurate: true })], ...over });
      for (const r of aiRules) {
        let ctx: RuleContext;
        if (r.id === "geo.local.ai-presence") ctx = ctxOf(prompts(4, "local", () => rich()), serviceSite);
        else if (r.id === "geo.brand.prompt-performance") ctx = ctxOf(prompts(4, "brand", () => rich()));
        else if (r.id === "geo.stability.agreement") ctx = ctxOf([0, 1, 2].flatMap((p) => [0, 1].map((k) => aiEv({ ...rich(), prompt: `p${p}`, repeatIndex: k }))));
        else ctx = ctxOf(prompts(4, "discovery", () => rich()));
        const o = scoredOf(r, ctx);
        expect(o.confidence, r.id).toBeCloseTo(0.9, 10);
        expect(o.conditions, r.id).toBe("ai|chatgpt|consumer_observed|US");
      }
    });
  });

  it("counts repeats of one prompt as a single prompt", () => {
    const rule = byId("geo.visibility.mention-rate");
    const repeated = ctxOf([0, 1, 2, 3].map((r) => aiEv({ prompt: "same prompt", repeatIndex: r })));
    const o = scoredOf(rule, repeated);
    expect(o.measuredLabel).toMatch(/1 discovery or comparison prompt\b/);
  });

  it("scores crawler access as availability, weights CCBot at half, and says blocking can be intentional", () => {
    const rule = byId("geo.access.ai-crawlers");
    const onlyCc = scoredOf(rule, ctxOf([robotsEv(["CCBot"])]));
    expect(onlyCc.score).toBeCloseTo(4 / 4.5, 5);
    const one = scoredOf(rule, ctxOf([robotsEv(["GPTBot"])]));
    expect(one.score).toBeCloseTo(3.5 / 4.5, 5);
    expect(one.measuredLabel).toMatch(/blocked: GPTBot/);
    expect(one.measuredLabel).toMatch(/deliberate choice/);
    expect(rule.methodology).toMatch(/intentional business choice/);
    expect(rule.recommend(one)).toMatch(/GPTBot/);
    expect(rule.recommend(one)).toMatch(/deliberate policy/);
    expect(AI_AGENTS).toHaveLength(5);
  });

  it("treats a missing robots.txt as nothing restricted, and unevaluated rules as unavailable", () => {
    const rule = byId("geo.access.ai-crawlers");
    expect(scoredOf(rule, ctxOf([robotsEv([], { present: false, status: 404, aiCrawlerRules: [] })])).score).toBe(1);
    expect(outcomeOf(rule, ctxOf([robotsEv([], { aiCrawlerRules: [] })])).status).toBe("unavailable");
  });

  it("measures citation rate only over answers that show citations", () => {
    const rule = byId("geo.visibility.citation-rate");
    const mixed = ctxOf([
      ...prompts(2, "discovery", () => ({ citations: [{ url: U("/a"), domain: "example.test" }] })),
      ...prompts(4, "comparison"),
    ]);
    const o = scoredOf(rule, mixed);
    expect(o.measured).toBe(1);
    expect(outcomeOf(rule, ctxOf(prompts(3))).status).toBe("unavailable");
    const unrelated = scoredOf(rule, ctxOf(prompts(3, "discovery", () => ({ citations: [{ url: "https://notexample.test/", domain: "notexample.test" }] }))));
    expect(unrelated.score).toBe(0);
  });

  it("separates the mention rule from a recommendation: mentioned but not recommended scores zero on recommendation", () => {
    const ctx = ctxOf(prompts(5, "discovery", () => ({ mentions: [mention({ recommended: false })] })));
    expect(scoredOf(byId("geo.visibility.mention-rate"), ctx).score).toBe(1);
    expect(scoredOf(byId("geo.visibility.recommendation-rate"), ctx).score).toBe(0);
  });

  describe("accuracy", () => {
    const rule = byId("geo.accuracy.claims");
    it("lowers the score for inaccurate mentions and excludes unverified ones", () => {
      const ctx = ctxOf([
        ...prompts(2, "discovery", () => ({ mentions: [mention({ accurate: true })] })),
        ...prompts(1, "comparison", () => ({ mentions: [mention({ accurate: false })] })),
        ...prompts(3, "product", () => ({ mentions: [mention({ accurate: null })] })),
      ]);
      const o = scoredOf(rule, ctx);
      expect(o.score).toBeCloseTo(2 / 3, 5);
      expect(o.measuredLabel).toMatch(/2 of 3 verified mentions accurate \(1 inaccurate, 3 unverified\)/);
    });
    it("is unavailable when nothing is verified or the business is never mentioned", () => {
      expect(outcomeOf(rule, ctxOf(prompts(3, "discovery", () => ({ mentions: [mention({ accurate: null })] })))).status).toBe("unavailable");
      expect(outcomeOf(rule, ctxOf(prompts(3, "discovery", () => ({ mentions: [] })))).status).toBe("unavailable");
    });
    it("lowers confidence under three verified mentions", () => {
      const few = scoredOf(rule, ctxOf(prompts(2, "discovery", () => ({ mentions: [mention({ accurate: true })], mode: "consumer_observed" })))).confidence;
      const many = scoredOf(rule, ctxOf(prompts(4, "discovery", () => ({ mentions: [mention({ accurate: true })], mode: "consumer_observed" })))).confidence;
      expect(few).toBeLessThan(many);
    });
  });

  it("shares voice against named competitors and never trusts their names as safe text", () => {
    const dirty = `Rival ${EM_DASH} Best ${EN_DASH} Ever`;
    const ctx = ctxOf(prompts(4, "discovery", () => ({ mentions: [mention(), mention({ entity: dirty, isSubject: false, recommended: false })] })));
    const o = scoredOf(byId("geo.visibility.share-of-voice"), ctx);
    expect(o.measured).toBe(0.5);
    expect(o.score).toBe(1);
    expect(DASH_PATTERN.test(o.measuredLabel)).toBe(false);
    expect(o.measuredLabel).toMatch(/Rival - Best - Ever/);
    expect(outcomeOf(byId("geo.visibility.share-of-voice"), ctxOf(prompts(3, "discovery", () => ({ mentions: [] })))).status).toBe("unavailable");
  });

  it("scores brand prompts on recognition, accuracy and citation, leaving out parts that cannot be judged", () => {
    const rule = byId("geo.brand.prompt-performance");
    const recognisedOnly = scoredOf(rule, ctxOf(prompts(3, "brand", () => ({ mentions: [mention({ accurate: null })] }))));
    expect(recognisedOnly.score).toBe(1);
    const inaccurate = scoredOf(rule, ctxOf(prompts(3, "brand", () => ({ mentions: [mention({ accurate: false })] }))));
    expect(inaccurate.score).toBeCloseTo(0.4 / 0.7, 5);
    expect(outcomeOf(rule, ctxOf(prompts(3, "discovery"))).status).toBe("unavailable");
  });

  describe("entity consistency", () => {
    const rule = byId("geo.entity.consistency");
    it("is the only rule that scores sameAs", () => {
      const readers = ALL_RULES.filter((r) => /sameAs/.test(r.methodology) && r.id !== rule.id);
      expect(readers.map((r) => r.id)).toEqual([]);
    });
    it("recognises real profile URLs and rejects bare domains and placeholders", () => {
      expect(isRealProfileUrl("https://www.facebook.com/examplestore")).toBe(true);
      expect(isRealProfileUrl("https://www.linkedin.com/company/example")).toBe(true);
      expect(isRealProfileUrl("https://www.google.com/maps/place/Example")).toBe(true);
      expect(isRealProfileUrl("https://facebook.com/")).toBe(false);
      expect(isRealProfileUrl("https://example.test/profile")).toBe(false);
      expect(isRealProfileUrl("not a url")).toBe(false);
      expect(isRealProfileUrl("javascript:alert(1)")).toBe(false);
    });
    it("reports the missing markup in plain words and says what to add", () => {
      const o = scoredOf(rule, ctxOf([strongHome(), pageEv({ url: U("/about"), pageType: "about" })]));
      expect(o.score).toBe(0);
      expect(o.measuredLabel).toMatch(/No sameAs profile links/);
      expect(rule.recommend(o)).toMatch(/sameAs/);
    });
    it("does not require name consistency from a single page", () => {
      const o = scoredOf(
        rule,
        ctxOf([
          strongHome({
            structuredData: structured([{ type: ["Organization"], props: [], name: "Example Store", sameAs: ["https://www.facebook.com/a1", "https://www.instagram.com/a1", "https://x.com/a1"] }]),
          }),
        ]),
      );
      expect(o.score).toBe(1);
      expect(o.measuredLabel).toMatch(/could not be checked/);
    });
  });

  it("does not apply local presence to national or online-only businesses", () => {
    const rule = byId("geo.local.ai-presence");
    expect(outcomeOf(rule, ctxOf(prompts(3, "local"), { businessModel: "online_service" })).status).toBe("not_applicable");
    expect(outcomeOf(rule, ctxOf(prompts(3, "local"), { businessModel: "national_ecommerce" })).status).toBe("not_applicable");
    expect(outcomeOf(rule, ctxOf(prompts(3, "local"), { businessModel: "regional" })).status).toBe("scored");
  });

  it("scores local presence 1 for recommended, 0.6 for named only", () => {
    const rule = byId("geo.local.ai-presence");
    const named = scoredOf(rule, ctxOf(prompts(4, "local", () => ({ mentions: [mention({ recommended: false })] })), serviceSite));
    expect(named.measured).toBeCloseTo(0.6, 5);
    expect(named.score).toBeCloseTo(1, 5);
  });

  describe("stability", () => {
    const rule = byId("geo.stability.agreement");
    it("is unavailable unless a prompt was repeated (repeat index above 0)", () => {
      expect(outcomeOf(rule, ctxOf(prompts(5))).status).toBe("unavailable");
      const same = ctxOf([aiEv({ prompt: "p", repeatIndex: 0 }), aiEv({ prompt: "p", repeatIndex: 0 })]);
      expect(outcomeOf(rule, same).status).toBe("unavailable");
    });
    it("does not reward consistent absence", () => {
      const never = ctxOf([0, 1, 2].map((r) => aiEv({ prompt: "p", repeatIndex: r, mentions: [] })));
      const o = outcomeOf(rule, never);
      expect(o.status).toBe("unavailable");
    });
    it("scores a split as unstable and agreement as stable", () => {
      const split = scoredOf(rule, ctxOf([aiEv({ prompt: "p", repeatIndex: 0 }), aiEv({ prompt: "p", repeatIndex: 1, mentions: [] })]));
      expect(split.score).toBe(0);
      const stable = scoredOf(rule, ctxOf([aiEv({ prompt: "p", repeatIndex: 0 }), aiEv({ prompt: "p", repeatIndex: 1 })]));
      expect(stable.score).toBe(1);
    });
  });
});

/* ------------------------------ design specifics ------------------------------ */

describe("design", () => {
  const judged = DESIGN_RULES.filter((r) => DESIGN_RULE_KIND[r.id] === "judged");
  const measured = DESIGN_RULES.filter((r) => DESIGN_RULE_KIND[r.id] === "measured");

  it("keeps ten judged rules and two measured proxies, separate", () => {
    expect(judged).toHaveLength(10);
    expect(measured.map((r) => r.id).sort()).toEqual(["design.brand.presence-consistency", "design.imagery.hero-delivery"]);
    for (const r of judged) expect(r.needs).toEqual([EK.DESIGN_ASSESSMENT]);
    for (const r of measured) expect(r.needs).not.toContain(EK.DESIGN_ASSESSMENT);
  });

  it("assigns each of the 16 criteria to exactly one judged rule", () => {
    const coverage = designCriterionCoverage();
    for (const c of DESIGN_CRITERIA) expect(coverage[c], c).toBe(1);
    expect(Object.values(DESIGN_RULE_CRITERIA).flat().sort()).toEqual([...DESIGN_CRITERIA].sort());
  });

  it("says in every methodology that it measures clarity and fit, not fashion, and never penalises an older look", () => {
    for (const r of DESIGN_RULES) {
      expect(r.methodology, r.id).toMatch(/measures clarity, hierarchy, consistency, usability and fit to audience, not fashion/);
      expect(r.methodology, r.id).toMatch(/older aesthetic/);
      expect(r.methodology, r.id).toMatch(/Accessibility contrast and automated accessibility checks are scored under Technical/);
    }
  });

  it("does not read accessibility or performance audits", () => {
    for (const r of DESIGN_RULES) {
      expect(r.needs).not.toContain(EK.A11Y);
      expect(r.needs).not.toContain(EK.FIELD_PERF);
    }
  });

  it("is unavailable with the stated reason when no visual assessment exists", () => {
    for (const r of judged) expect(outcomeOf(r, ctxOf())).toEqual({ status: "unavailable", reason: "Visual assessment has not been run" });
  });

  describe("confidence", () => {
    const rule = byId("design.first-impression.clarity");
    const conf = (assessor: "measured" | "ai" | "analyst" | "creative_director", reviewed: boolean) =>
      scoredOf(rule, ctxOf([assessmentEv(3, { reviewed }, { assessor })])).confidence;

    it("follows the assessor when the assessment is reviewed", () => {
      expect(conf("measured", true)).toBeCloseTo(0.9, 10);
      expect(conf("creative_director", true)).toBeCloseTo(0.9, 10);
      expect(conf("analyst", true)).toBeCloseTo(0.75, 10);
      expect(conf("ai", true)).toBeCloseTo(0.6, 10);
      expect(ASSESSOR_CONFIDENCE).toEqual({ measured: 0.9, creative_director: 0.9, analyst: 0.75, ai: 0.6 });
    });

    it("is capped at 0.65 until a person has reviewed it", () => {
      expect(UNREVIEWED_CONFIDENCE_CAP).toBe(0.65);
      expect(conf("creative_director", false)).toBeCloseTo(0.65, 10);
      expect(conf("measured", false)).toBeCloseTo(0.65, 10);
      expect(conf("analyst", false)).toBeCloseTo(0.65, 10);
      expect(conf("ai", false)).toBeCloseTo(0.6, 10);
    });

    it("averages across the criteria of a rule", () => {
      const typography = byId("design.typography.hierarchy");
      const ev = assessmentEv(3);
      const payload = assessment(3, {}, {});
      payload.criteria = payload.criteria.map((c) => (c.id === "typography_hierarchy" ? { ...c, assessor: "analyst" } : c.id === "colour_and_contrast" ? { ...c, assessor: "ai" } : c));
      expect(scoredOf(typography, ctxOf([{ ...ev, payload }])).confidence).toBeCloseTo(0.675, 10);
    });

    it("labels the unreviewed state in the measured label", () => {
      expect(scoredOf(rule, ctxOf([assessmentEv(3, { reviewed: false })])).measuredLabel).toMatch(/Not yet reviewed by a person/);
    });
  });

  describe("scoring and reporting", () => {
    it("scores the mean of the group criteria divided by four and leaves out criteria that could not be assessed", () => {
      const typography = byId("design.typography.hierarchy");
      const payload = assessment(4);
      payload.criteria = payload.criteria.map((c) => (c.id === "typography_hierarchy" ? { ...c, score: 2 } : c.id === "colour_and_contrast" ? { ...c, score: null } : c));
      const o = scoredOf(typography, ctxOf([{ ...assessmentEv(4), payload }]));
      expect(o.score).toBe(0.5);
      expect(o.measured).toBe(2);
      const both = assessment(4);
      both.criteria = both.criteria.map((c) => (c.id === "typography_hierarchy" ? { ...c, score: 2 } : c.id === "colour_and_contrast" ? { ...c, score: 4 } : c));
      expect(scoredOf(typography, ctxOf([{ ...assessmentEv(4), payload: both }])).score).toBeCloseTo(0.75, 10);
    });

    it("is unavailable, not zero, when every criterion of the group is null", () => {
      const payload = assessment(4);
      payload.criteria = payload.criteria.map((c) => (c.id === "mobile_experience" ? { ...c, score: null } : c));
      const rule = byId("design.mobile.experience");
      const o = outcomeOf(rule, ctxOf([{ ...assessmentEv(4), payload }]));
      expect(o.status).toBe("unavailable");
      expect(resultOf(rule, ctxOf([{ ...assessmentEv(4), payload }])).score).toBeNull();
    });

    it("exposes the assessed URL and the rationales, tagged judged or measured", () => {
      const rule = byId("design.brand.distinctiveness");
      const payload = assessment(3, { url: U("/landing") });
      payload.criteria = payload.criteria.map((c) =>
        c.id === "brand_distinctiveness"
          ? { ...c, rationale: `Distinct logo and voice ${EM_DASH} clearly this business`, kind: "measured" as const }
          : c.id === "storytelling"
            ? { ...c, rationale: "Story is easy to follow" }
            : c,
      );
      const o = scoredOf(rule, ctxOf([{ ...assessmentEv(3), payload, url: U("/landing") }]));
      expect(o.affectedUrls).toEqual([U("/landing")]);
      expect(o.measuredLabel).toMatch(/Brand distinctiveness \(measured\) 3\/4: Distinct logo and voice - clearly this business/);
      expect(o.measuredLabel).toMatch(/Brand story \(judged\) 3\/4: Story is easy to follow/);
      expect(DASH_PATTERN.test(o.measuredLabel)).toBe(false);
    });

    it("pools several assessments and keeps different rubric versions and devices apart in conditions", () => {
      const rule = byId("design.mobile.experience");
      const mobile = scoredOf(rule, ctxOf([assessmentEv(4, { device: "mobile" }), assessmentEv(2, { device: "desktop", url: U("/b") })]));
      expect(mobile.score).toBeCloseTo(0.75, 10);
      expect(mobile.affectedUrls.sort()).toEqual([U("/"), U("/b")].sort());
      const a = scoredOf(rule, ctxOf([assessmentEv(3, { device: "mobile" })])).conditions;
      const b = scoredOf(rule, ctxOf([assessmentEv(3, { device: "desktop" })])).conditions;
      const c = scoredOf(rule, ctxOf([assessmentEv(3, { rubricVersion: "rubric-2" })])).conditions;
      expect(new Set([a, b, c]).size).toBe(3);
    });

    it("does not change a score because the rationale describes an older aesthetic", () => {
      const rule = byId("design.layout.spacing");
      const plain = scoredOf(rule, ctxOf([assessmentEv(3)])).score;
      const dated = assessment(3);
      dated.criteria = dated.criteria.map((c) => ({ ...c, rationale: "Looks dated and ignores current trends, but is clear and consistent" }));
      expect(scoredOf(rule, ctxOf([{ ...assessmentEv(3), payload: dated }])).score).toBe(plain);
    });
  });

  describe("measured proxies", () => {
    it("measures brand presence across pages, so a gap on some pages lowers the score", () => {
      const rule = byId("design.brand.presence-consistency");
      const all = scoredOf(rule, ctxOf([strongHome(), pageEv({ url: U("/a"), title: "A | Example Store", og: { image: U("/og.png") } })]));
      const some = scoredOf(rule, ctxOf([strongHome(), pageEv({ url: U("/a"), title: "A" })]));
      expect(all.score).toBe(1);
      expect(some.score).toBeCloseTo((3 + 1) / 6, 5);
      expect(some.affectedUrls).toEqual([U("/a")]);
      expect(some.measuredLabel).toMatch(/Brand name in the title on 1 of 2 pages/);
    });

    it("scores the hero by the largest first-view element and falls back to the page at lower confidence", () => {
      const rule = byId("design.imagery.hero-delivery");
      expect(scoredOf(rule, ctxOf([strongHome(), labEv("mobile", { lcpElement: { kind: "image" } })])).score).toBe(1);
      expect(scoredOf(rule, ctxOf([strongHome(), labEv("mobile", { lcpElement: { kind: "text" } })])).score).toBe(0.5);
      const fallback = scoredOf(rule, ctxOf([strongHome()]));
      expect(fallback.score).toBe(0.8);
      expect(fallback.confidence).toBeLessThanOrEqual(0.5);
    });
  });
});

/* ------------------------------ conversion specifics ------------------------------ */

describe("conversion", () => {
  const COMMERCE_IDS = CONVERSION_RULES.map((r) => r.id).filter((id) => !/journey|contact|hours-address|booking/.test(id));
  const SERVICE_IDS = ["conversion.contact.primary-action", "conversion.contact.form-friction", "conversion.local.hours-address", "conversion.booking.path"];

  it("splits the 17 rules into 12 commerce rules, the journey rule and 4 service rules", () => {
    expect(COMMERCE_IDS).toHaveLength(12);
    expect(COMMERCE_IDS.every((id) => !SERVICE_IDS.includes(id))).toBe(true);
  });

  it("marks every commerce rule not applicable for a restaurant with no commerce signals", () => {
    const ctx = ctxOf(
      [
        pageEv({ url: "https://cornerbistro.test/", pageType: "home", contact: contact({ tel: ["+15550001111"] }) }),
        pageEv({ url: "https://cornerbistro.test/menu", pageType: "menu", wordCount: 400 }),
      ],
      restaurantSite,
    );
    for (const id of COMMERCE_IDS) {
      const o = outcomeOf(byId(id), ctx);
      expect(o.status, id).toBe("not_applicable");
      if (o.status === "not_applicable") expect(o.reason, id).toMatch(/commerce|apparel|catalogue/i);
    }
    expect(outcomeOf(byId("conversion.contact.primary-action"), ctx).status).toBe("scored");
  });

  it("applies commerce rules when a page of a non-store has product pages or add-to-cart controls", () => {
    const ctx = ctxOf([strongProduct(1)], { industry: "general", businessModel: "unknown" });
    expect(outcomeOf(byId("conversion.cart.add-to-cart-clarity"), ctx).status).toBe("scored");
    const quickAdd = ctxOf([pageEv({ url: U("/x"), pageType: "other", commerce: commerce({ addToCartControls: 1 }) })], { industry: "general", businessModel: "unknown" });
    expect(outcomeOf(byId("conversion.cart.add-to-cart-clarity"), quickAdd).status).toBe("unavailable");
  });

  it("limits variant and size guide checks to apparel", () => {
    const retail = ctxOf([strongProduct(1)], { industry: "retail", businessModel: "local_physical" });
    expect(outcomeOf(byId("conversion.variants.selection"), retail).status).toBe("not_applicable");
    expect(outcomeOf(byId("conversion.size-guide.availability"), retail).status).toBe("not_applicable");
    expect(outcomeOf(byId("conversion.cart.add-to-cart-clarity"), retail).status).toBe("scored");
  });

  it("does not apply service and local rules to a pure online store, but does once contact signals exist", () => {
    const pure = ctxOf([strongProduct(1), strongHome()]);
    for (const id of SERVICE_IDS) expect(outcomeOf(byId(id), pure).status, id).toBe("not_applicable");
    const withContact = ctxOf([strongProduct(1), strongHome({ contact: contact({ tel: ["+15551234567"] }) })], { businessModel: "regional" });
    expect(outcomeOf(byId("conversion.contact.primary-action"), withContact).status).toBe("scored");
    expect(outcomeOf(byId("conversion.booking.path"), withContact).status).toBe("scored");
  });

  describe("price", () => {
    const rule = byId("conversion.price.visibility-consistency");
    it("lowers the score when the visible price disagrees with the markup price", () => {
      const match = scoredOf(rule, ctxOf([strongProduct(1)]));
      const mismatch = scoredOf(rule, ctxOf([strongProduct(1, { commerce: commerce({ priceVisible: true, visiblePrices: ["$39.00"], addToCartControls: 1 }) })]));
      expect(match.score).toBe(1);
      expect(mismatch.score).toBeCloseTo(0.6, 10);
      expect(mismatch.measuredLabel).toMatch(/matches the markup price on 0 of 1/);
    });
    it("accepts a sale price shown next to the regular one", () => {
      const sale = scoredOf(rule, ctxOf([strongProduct(1, { commerce: commerce({ priceVisible: true, visiblePrices: ["$39.00", "$29.00"], addToCartControls: 1 }) })]));
      expect(sale.score).toBe(1);
    });
    it("parses common price formats", () => {
      expect(parsePrice("$1,299.00")).toBe(1299);
      expect(parsePrice("49,99 EUR")).toBe(49.99);
      expect(parsePrice("1.299,00")).toBe(1299);
      expect(parsePrice("1,299")).toBe(1299);
      expect(parsePrice("29")).toBe(29);
      expect(parsePrice("Free")).toBeNull();
    });
  });

  describe("shipping and returns", () => {
    it("scores a dedicated page at the site level and product coverage separately", () => {
      const rule = byId("conversion.shipping.info-discoverable");
      const noProductMention = weakProduct(1);
      const onlyPolicy = scoredOf(rule, ctxOf([policyPage(), noProductMention]));
      expect(onlyPolicy.score).toBeCloseTo(0.5, 10);
      const linked = scoredOf(rule, ctxOf([policyPage(), weakProduct(1, { links: { ...makePage().links, internal: [{ href: "/policies/shipping", text: "Delivery information" }] } })]));
      expect(linked.score).toBe(1);
      const footerOnly = scoredOf(rule, ctxOf([strongProduct(1, { commerce: commerce({ addToCartControls: 1, shippingMention: true }) })]));
      expect(footerOnly.score).toBeCloseTo(0.5 * 0.7 + 0.5, 10);
    });
  });

  describe("site search", () => {
    const rule = byId("conversion.search.site-search");
    it("needs a large catalogue before scoring, and says so otherwise", () => {
      const small = outcomeOf(rule, ctxOf([sitemapEv({ urlsByType: { product: 12 } })]));
      expect(small.status).toBe("not_applicable");
      const bigByGrid = scoredOf(rule, ctxOf([pageEv({ url: U("/collections/all"), pageType: "collection", commerce: commerce({ productGridItems: 30 }) })]));
      expect(bigByGrid.score).toBe(0);
    });
  });

  describe("checkout trust", () => {
    const rule = byId("conversion.checkout.trust");
    it("leaves an unknown guest checkout out rather than counting it as no", () => {
      const unknown = scoredOf(rule, ctxOf([pageEv({ url: U("/cart"), pageType: "cart", commerce: commerce({ paymentBadges: ["visa"] }) })]));
      expect(unknown.score).toBeCloseTo(0.6, 10);
      expect(unknown.measuredLabel).toMatch(/guest checkout unknown/);
      const no = scoredOf(rule, ctxOf([pageEv({ url: U("/cart"), pageType: "cart", commerce: commerce({ paymentBadges: ["visa"], guestCheckoutHint: false }) })]));
      expect(no.score).toBeCloseTo(0.36, 10);
    });

    it("does not score a missing badge on product pages as a failure when the checkout was never examined", () => {
      const o = outcomeOf(rule, ctxOf([weakProduct(1), weakProduct(2)]));
      expect(o.status).toBe("unavailable");
      expect(o.status === "unavailable" ? o.reason : "").toMatch(/checkout were not examined/);
      // A badge that was seen still counts, with the checkout unknown.
      const seen = scoredOf(rule, ctxOf([pageEv({ url: U("/products/a"), pageType: "product", commerce: commerce({ paymentBadges: ["visa", "paypal"] }) })]));
      expect(seen.score).toBe(1);
      expect(rule.recommend(seen)).not.toMatch(/guest checkout/);
    });
  });

  describe("journeys", () => {
    const rule = byId("conversion.journey.friction");
    it("is unavailable without journey evidence", () => {
      expect(outcomeOf(rule, ctxOf())).toEqual({ status: "unavailable", reason: "No journey analysis has been run for this site" });
      expect(outcomeOf(rule, ctxOf([strongProduct(1)])).status).toBe("unavailable");
    });
    it("scores friction per scenario and records device and scenario in conditions", () => {
      const o = scoredOf(rule, ctxOf([journeyEv({ frictionCount: 3 }), journeyEv({ device: "desktop", scenario: "Request a quote", frictionCount: 0 })]));
      expect(o.score).toBeCloseTo(0.75, 10);
      expect(o.measured).toBe(3);
      expect(o.conditions).toBe("journey|desktop|Request a quote;journey|mobile|Find a product and add it to the cart");
      expect(o.measuredLabel).toMatch(/most friction: Find a product and add it to the cart on mobile \(3\)/);
    });
    it("also counts unreachable steps against the journey", () => {
      const steps = [
        { step: "Open product", reached: true, observations: [], friction: [] },
        { step: "Open cart", reached: false, observations: [], friction: [] },
      ];
      expect(scoredOf(rule, ctxOf([journeyEv({ steps, frictionCount: 0 })])).score).toBe(0.5);
    });
    it("states the observation-only guarantee: no submissions, no orders, no invented rates", () => {
      expect(rule.methodology).toMatch(/never submitted|are never submitted/);
      expect(rule.methodology).toMatch(/orders are never placed/);
      expect(rule.methodology).toMatch(/no abandonment or conversion rate is inferred/);
      for (const r of CONVERSION_RULES.filter((x) => x.id !== rule.id)) {
        expect(r.methodology, r.id).toMatch(/never submitted/);
        expect(r.methodology, r.id).toMatch(/No abandonment or conversion rate is estimated/);
      }
    });
    it("keeps mobile journey friction out of the mobile purchase path score, so it is counted once", () => {
      const mobile = byId("conversion.mobile.purchase-path");
      const without = scoredOf(mobile, ctxOf([strongProduct(1)]));
      const withJourney = scoredOf(mobile, ctxOf([strongProduct(1), journeyEv({ frictionCount: 6 })]));
      expect(withJourney.score).toBe(without.score);
      expect(withJourney.measuredLabel).toMatch(/observed \(scored separately\)/);
    });
  });

  describe("service and local", () => {
    it("accepts one action as good and two as complete", () => {
      const rule = byId("conversion.contact.primary-action");
      const one = scoredOf(rule, ctxOf([pageEv({ url: U("/"), pageType: "home", contact: contact({ tel: ["+1555"] }) })], serviceSite));
      expect(one.score).toBe(0.8);
      const emailOnly = scoredOf(rule, ctxOf([pageEv({ url: U("/"), pageType: "home", contact: contact({ email: ["hi@acme.test"] }) })], serviceSite));
      expect(emailOnly.score).toBe(0.5);
    });
    it("scores the contact form by field count, ideal 3 to 6", () => {
      const rule = byId("conversion.contact.form-friction");
      const at = (n: number) => scoredOf(rule, ctxOf([pageEv({ url: U("/contact"), contact: contact({ contactFormPresent: true }), forms: forms({ count: 1, fieldCounts: [n] }) })], serviceSite)).score;
      expect(at(3)).toBe(1);
      expect(at(6)).toBe(1);
      expect(at(10)).toBeCloseTo(0.5, 10);
      expect(at(14)).toBe(0);
      expect(at(1)).toBeCloseTo(1 / 3, 10);
    });
    it("takes the largest form on the page as the contact form, ignoring search boxes", () => {
      const rule = byId("conversion.contact.form-friction");
      const o = scoredOf(rule, ctxOf([pageEv({ url: U("/contact"), contact: contact({ contactFormPresent: true }), forms: forms({ count: 2, search: true, fieldCounts: [1, 4] }) })], serviceSite));
      expect(o.score).toBe(1);
    });
    it("credits address and hours from markup, and a location page for service-area businesses", () => {
      const rule = byId("conversion.local.hours-address");
      const markup = scoredOf(
        rule,
        ctxOf([pageEv({ url: U("/"), pageType: "home", structuredData: structured([{ type: ["LocalBusiness"], props: [], openingHours: true, address: { street: "1 Main St", locality: "Austin" } }]) })], serviceSite),
      );
      expect(markup.score).toBe(1);
      const area = scoredOf(rule, ctxOf([pageEv({ url: U("/austin"), pageType: "location", contact: contact({ hoursText: "Daily 7 to 7" }) })], serviceSite));
      expect(area.score).toBe(1);
      const half = scoredOf(rule, ctxOf([pageEv({ url: U("/"), pageType: "home", contact: contact({ addressText: "1 Main St" }) })], serviceSite));
      expect(half.score).toBe(0.5);
      expect(half.measuredLabel).toMatch(/opening hours/);
    });
    it("ranks booking path: home link, elsewhere, enquiry only, none", () => {
      const rule = byId("conversion.booking.path");
      const home = (c: Partial<ReturnType<typeof contact>>, type: "home" | "contact" = "home") => pageEv({ url: type === "home" ? U("/") : U("/contact"), pageType: type, contact: contact(c) });
      expect(scoredOf(rule, ctxOf([home({ bookingLinks: ["https://x.test/book"] })], serviceSite)).score).toBe(1);
      expect(scoredOf(rule, ctxOf([home({}), home({ bookingLinks: ["https://x.test/book"] }, "contact")], serviceSite)).score).toBe(0.8);
      expect(scoredOf(rule, ctxOf([home({ tel: ["+1555"] }), home({ contactFormPresent: true }, "contact")], serviceSite)).score).toBe(0.4);
      expect(scoredOf(rule, ctxOf([home({})], serviceSite)).score).toBe(0);
    });
  });
});

/* ------------------------------ cross-cutting ------------------------------ */

describe("conversion: product completeness reads the description itself", () => {
  const completeness = byId("conversion.product.completeness");
  const apparelSite = { industry: "ecommerce_apparel" } as const;
  const product = (n: number, over: Parameters<typeof commerce>[0] = {}, pageOver: Record<string, unknown> = {}) =>
    strongProduct(n, { wordCount: 380, commerce: commerce({ addToCartControls: 1, priceVisible: true, visiblePrices: ["$27.00"], variantSelectors: 2, descriptionWords: 2, stockIndicators: false, ...over }), structuredData: structured([]), ...pageOver });

  it("scores a two word description as thin even when the page around it has hundreds of words", () => {
    const o = scoredOf(completeness, ctxOf([product(1)], apparelSite));
    // images 1 + description 2/150 + price 1 + no stock 0 + selector 1 = 3.013 / 5
    expect(o.score).toBeCloseTo((1 + 2 / 150 + 1 + 0 + 1) / 5, 3);
  });

  it("leaves the description out, rather than scoring it from the page word count, when none was found", () => {
    const withoutField = strongProduct(1, { wordCount: 900, commerce: commerce({ addToCartControls: 1, priceVisible: true, variantSelectors: 2, stockIndicators: true }), structuredData: structured([]) });
    const o = scoredOf(completeness, ctxOf([withoutField], apparelSite));
    // images 1, price 1, stock 1, selector 1: four parts, all met
    expect(o.score).toBeCloseTo(1, 5);
  });

  it("does not ask a made-to-order store for a stock status, and still asks any other store", () => {
    const page = product(1, { descriptionWords: 150 });
    const hosted = scoredOf(completeness, ctxOf([page], { ...apparelSite, platform: "dashery" }));
    const open = scoredOf(completeness, ctxOf([page], { ...apparelSite, platform: "shopify" }));
    expect(hosted.score).toBeCloseTo(1, 5);
    expect(open.score).toBeCloseTo(4 / 5, 5);
  });

  it("leaves availability out of the buying-answers checklist for a made-to-order store only", () => {
    const answers = byId("aeo.content.product-service-answers");
    const page = strongProduct(1, { textSample: "Price $27. Free shipping. 30 day returns. Printed on 100% cotton.", commerce: commerce({ addToCartControls: 1, priceVisible: true, visiblePrices: ["$27.00"], shippingMention: true, returnsMention: true, stockIndicators: false }), structuredData: structured([]) });
    const hosted = scoredOf(answers, ctxOf([page], { ...apparelSite, platform: "dashery" }));
    const open = scoredOf(answers, ctxOf([page], { ...apparelSite, platform: "shopify" }));
    expect(hosted.score).toBeGreaterThan(open.score);
    expect(open.measuredLabel).toMatch(/availability/);
    expect(hosted.measuredLabel).not.toMatch(/availability/);
  });

  it("judges size guides on garment pages only, so a mug or a sticker is not missing one", () => {
    const sizeGuide = byId("conversion.size-guide.availability");
    const tee = strongProduct(1, { title: "Ranch Life T-Shirt", url: U("/products/1-ranch-life-t-shirt"), textSample: "A tee.", commerce: commerce({ sizeGuideLink: true }) });
    const mug = strongProduct(2, { title: "Ranch Life Mug", url: U("/products/2-ranch-life-mug"), textSample: "A mug.", commerce: commerce({ sizeGuideLink: false }) });
    const o = scoredOf(sizeGuide, ctxOf([tee, mug], apparelSite));
    expect(o.score).toBe(1);
    expect(o.measuredLabel).toMatch(/^1 of 1 garment page link to a size guide/);
    const noGarment = scoredOf(sizeGuide, ctxOf([mug], apparelSite));
    expect(noGarment.measuredLabel).toMatch(/0 of 1 product page/);
  });

  it("counts a Sort & Filter tray as filtering on a collection page", () => {
    const nav = byId("conversion.collection.navigation");
    const collection = (filterControls: number) =>
      pageEv({ url: U("/t-shirts"), pageType: "collection", commerce: commerce({ productGridItems: 36, paginationLinks: 1, filterControls }) });
    expect(scoredOf(nav, ctxOf([collection(0)], apparelSite)).score).toBeCloseTo(0.6, 5);
    expect(scoredOf(nav, ctxOf([collection(1)], apparelSite)).score).toBeCloseTo(1, 5);
  });
});

describe("untrusted text", () => {
  it("clean() removes dashes and control characters and bounds length", () => {
    expect(clean(`a ${EM_DASH} b ${EN_DASH} c ${FIGURE_DASH} d ${HORIZONTAL_BAR} e`)).toBe("a - b - c - d - e");
    expect(clean("line\none\ttwo\u0000end")).toBe("line one two end");
    expect(clean("x".repeat(500), 50).length).toBe(50);
    expect(clean("x".repeat(500), 50).endsWith("...")).toBe(true);
  });
});

describe("whole registry", () => {
  const richStore = () => [
    strongHome(),
    strongProduct(1),
    strongProduct(2),
    policyPage(),
    pageEv({ url: U("/collections/all"), pageType: "collection", commerce: commerce({ productGridItems: 24, filterControls: 4, paginationLinks: 2 }) }),
    sitemapEv({ urlsByType: { product: 80 } }),
    robotsEv(["CCBot"]),
    assessmentEv(3),
    journeyEv(),
    ...prompts(4),
    ...Array.from({ length: 6 }, () => questionEv()),
  ];

  it("never produces a rule error or a dash for empty, rich-store and rich-service evidence", () => {
    const contexts: RuleContext[] = [
      ctxOf(),
      ctxOf([], serviceSite),
      ctxOf([], restaurantSite),
      ctxOf(richStore()),
      ctxOf([pageEv({ url: U("/"), pageType: "home", contact: contact({ tel: ["+1555"], bookingLinks: ["https://x.test/book"], addressText: "1 Main St", hoursText: "Daily" }) }), ...prompts(3, "local")], serviceSite),
    ];
    for (const ctx of contexts) {
      for (const rule of ALL_RULES) {
        const result = resultOf(rule, ctx);
        expect(result.reason ?? "", rule.id).not.toMatch(/^Rule error/);
        for (const s of collectStrings(result)) expect(DASH_PATTERN.test(s), `${rule.id}: ${s.slice(0, 80)}`).toBe(false);
      }
    }
  });

  it("scores a store end to end under its industry profile and keeps every category in range", () => {
    const ctx = ctxOf(richStore());
    const score = scoreSite({ rules: ALL_RULES, bundle: ctx.bundle, site: ctx.site, profile: profileFor(ctx.site.industry), now: FIXTURE_NOW });
    for (const c of score.categories.filter((x) => ["aeo", "geo", "design", "conversion"].includes(x.id))) {
      if (c.score !== null) {
        expect(c.score).toBeGreaterThanOrEqual(0);
        expect(c.score).toBeLessThanOrEqual(100);
      }
    }
    expect(score.rules.filter((r) => r.status === "not_applicable" && /service|booking|contact/i.test(r.ruleId))).not.toHaveLength(0);
  });

  it("scores a restaurant with the commerce rules not applicable, not zero", () => {
    const ctx = ctxOf(
      [
        pageEv({ url: "https://cornerbistro.test/", pageType: "home", title: "Corner Bistro", textSample: "Corner Bistro is a neighbourhood restaurant in Austin.", contact: contact({ tel: ["+1555"], hoursText: "Daily 11 to 10" }) }),
      ],
      restaurantSite,
    );
    const score = scoreSite({ rules: ALL_RULES, bundle: ctx.bundle, site: ctx.site, profile: profileFor(ctx.site.industry), now: FIXTURE_NOW });
    const cart = score.rules.find((r) => r.ruleId === "conversion.cart.add-to-cart-clarity");
    expect(cart?.status).toBe("not_applicable");
    expect(cart?.score).toBeNull();
    // The rule says "commerce" itself; the restaurant profile now also names it explicitly with its own reason.
    expect(cart?.applicabilityReason).toMatch(/commerce|does not sell goods/);
  });

  it("validates all thirteen profiles against the full registry, including their rule level tuning", () => {
    for (const p of Object.values(INDUSTRY_PROFILES)) expect(() => validateProfile(p, FULL_REGISTRY), p.id).not.toThrow();
  });
});
