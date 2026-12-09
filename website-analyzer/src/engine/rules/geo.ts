/**
 * GEO: AI discovery. Observed AI answers about the business, plus two readiness
 * checks (crawler access, entity consistency). Every rule that reads AI answers is
 * `unavailable` when no tests were run: missing tests are never a zero.
 *
 * Observations carry their test conditions (platform, mode, location). API
 * simulations, consumer captures and analyst research are different measurements
 * and are never compared as equal.
 */
import { EK, type AiAnswer } from "../core/evidence-kinds";
import { linear, pct, plural } from "../scoring/helpers";
import type { RuleContext, RuleDef, RuleOutcome } from "../scoring/types";
import {
  NO_AI_TESTS_REASON,
  aiConfidence,
  clean,
  conditionsOf,
  confidenceOf,
  domainMatches,
  isRealProfileUrl,
  mean,
  normaliseName,
  pageUrls,
  promptUnits,
  ratio,
  scoredOutcome,
  subjectMentioned,
  subjectRecommended,
  sum,
  unavailable,
  unique,
  type AiEv,
  type PromptUnit,
} from "./shared-b";

export const GEO_METHODOLOGY_NOTE =
  "Google states that no special markup is required for AI Overviews or AI Mode; normal Search eligibility and helpful, people-first content apply. Results are samples of AI answers under stated test conditions (platform, mode and location), not a ranking, and no tactic ensures a mention or a citation. Results from different modes (API simulation, consumer capture, analyst research) are never compared as equal. Confidence by mode: consumer observed 0.9, API simulated 0.7, analyst research 0.6, manual import 0.6; fewer than 3 distinct prompts lowers it further. Repeats of one prompt count as a single prompt.";

const GEO_SOURCE = "Kija heuristic over observed AI answers; context: Google Search Central, AI features and your website";

type Intent = AiAnswer["promptIntent"];
const NON_BRAND: Intent[] = ["discovery", "comparison", "product", "local"];

/** Share of answers in a prompt unit that satisfy a test. */
const frac = (u: PromptUnit, test: (a: AiAnswer) => boolean): number => ratio(u.answers.filter((e) => test(e.payload)).length, u.answers.length);

function aiAnswers(ctx: RuleContext): AiEv[] {
  return ctx.bundle.all(EK.AI_ANSWER);
}

type RateSpec = {
  intents: Intent[];
  /** 0..1 per prompt unit. */
  unit: (u: PromptUnit) => number;
  /** The rate at or above which the rule scores 1. */
  target: number;
  none: string;
  describe: (rate: number, units: PromptUnit[]) => string;
};

function rateOutcome(ctx: RuleContext, spec: RateSpec): RuleOutcome {
  const all = aiAnswers(ctx);
  if (!all.length) return unavailable(NO_AI_TESTS_REASON);
  const evs = all.filter((e) => spec.intents.includes(e.payload.promptIntent));
  if (!evs.length) return unavailable(spec.none);
  const units = promptUnits(evs);
  const rate = mean(units.map(spec.unit)) ?? 0;
  return scoredOutcome({
    score: Math.min(1, rate / spec.target),
    measured: rate,
    label: spec.describe(rate, units),
    evidence: evs,
    confidence: aiConfidence(evs, units.length),
    conditions: conditionsOf(evs),
  });
}

/* ------------------------------ 1. AI crawler access (readiness) ------------------------------ */

const CRAWLER_WEIGHT: Record<string, number> = { gptbot: 1, "google-extended": 1, perplexitybot: 1, claudebot: 1, ccbot: 0.5 };

const crawlerAccess: RuleDef = {
  id: "geo.access.ai-crawlers",
  version: 1,
  category: "geo",
  group: "readiness",
  title: "Content is available to AI crawlers",
  weight: 2,
  impact: "moderate",
  signalFamily: "geo:crawler-access",
  methodology: `Reads robots.txt rules for GPTBot, Google-Extended, PerplexityBot, ClaudeBot and CCBot (CCBot counts half). The score is the weighted share that are not blocked, read as "visibility available to AI systems". Blocking can be an intentional business choice, for example to protect paid content, so a lower score is a statement about availability, not a fault. Google-Extended is a separate control from Googlebot and does not change Search eligibility. If there is no robots.txt, nothing is restricted. ${GEO_METHODOLOGY_NOTE}`,
  source: "Kija heuristic; robots.txt rules as published by each crawler operator",
  needs: [EK.ROBOTS],
  evaluate: (ctx) => {
    const robots = ctx.bundle.first(EK.ROBOTS);
    if (!robots) return unavailable("robots.txt was not fetched for this site");
    const rules = robots.payload.aiCrawlerRules;
    if (!rules.length) {
      if (!robots.payload.present) {
        return scoredOutcome({ score: 1, measured: 0, label: "No robots.txt found, so AI crawlers are not restricted", evidence: [robots], confidence: confidenceOf([robots], 0.95) });
      }
      return unavailable("robots.txt was found but AI crawler rules were not evaluated");
    }
    const weight = (agent: string) => CRAWLER_WEIGHT[agent.toLowerCase()] ?? 1;
    const total = sum(rules.map((r) => weight(r.agent)));
    const open = sum(rules.filter((r) => !r.blocked).map((r) => weight(r.agent)));
    const blocked = rules.filter((r) => r.blocked).map((r) => clean(r.agent, 40));
    return scoredOutcome({
      score: open / total,
      measured: blocked.length,
      label: `${rules.length - blocked.length} of ${plural(rules.length, "AI crawler")} can access the site${blocked.length ? ` (blocked: ${blocked.join(", ")})` : ""}. Blocking can be a deliberate choice`,
      evidence: [robots],
      confidence: confidenceOf([robots], 0.95),
    });
  },
  recommend: (o) => {
    const blocked = o.measuredLabel.match(/blocked: ([^)]+)\)/)?.[1];
    return `If you want AI systems to be able to read and reference your public pages, allow ${blocked ?? "the blocked AI crawlers"} in robots.txt; if blocking is your deliberate policy, record it as a decision and leave it as is.`;
  },
};

/* ------------------------------ 2 to 4. mention, recommendation, citation ------------------------------ */

const mentionRate: RuleDef = {
  id: "geo.visibility.mention-rate",
  version: 1,
  category: "geo",
  group: "visibility",
  title: "Named in AI answers to discovery and comparison prompts",
  weight: 3,
  impact: "major",
  signalFamily: "geo:mention",
  methodology: `Share of discovery and comparison prompts where the business is named in the AI answer. A mention rate of 60% or more scores 1, linear from zero. Repeats of a prompt are averaged into one prompt. ${GEO_METHODOLOGY_NOTE}`,
  source: GEO_SOURCE,
  needs: [EK.AI_ANSWER],
  evaluate: (ctx) =>
    rateOutcome(ctx, {
      intents: ["discovery", "comparison"],
      unit: (u) => frac(u, subjectMentioned),
      target: 0.6,
      none: "No discovery or comparison prompts were tested",
      describe: (rate, units) => `Named in ${pct(rate)} of ${plural(units.length, "discovery or comparison prompt")}`,
    }),
  recommend: (o) =>
    `The business is named in ${pct(Number(o.measured))} of tested prompts. Make sure the pages that answer these questions state plainly what the business offers, where, and for whom, and earn independent coverage that describes it, since AI answers draw on what is publicly written.`,
};

const recommendationRate: RuleDef = {
  id: "geo.visibility.recommendation-rate",
  version: 1,
  category: "geo",
  group: "visibility",
  title: "Recommended in AI answers",
  weight: 3,
  impact: "major",
  signalFamily: "geo:recommendation",
  methodology: `Share of discovery and comparison prompts where the business is both named and recommended in the AI answer. A rate of 40% or more scores 1, linear from zero. Repeats of a prompt are averaged into one prompt. ${GEO_METHODOLOGY_NOTE}`,
  source: GEO_SOURCE,
  needs: [EK.AI_ANSWER],
  evaluate: (ctx) =>
    rateOutcome(ctx, {
      intents: ["discovery", "comparison"],
      unit: (u) => frac(u, subjectRecommended),
      target: 0.4,
      none: "No discovery or comparison prompts were tested",
      describe: (rate, units) => `Recommended in ${pct(rate)} of ${plural(units.length, "discovery or comparison prompt")}`,
    }),
  recommend: (o) =>
    `The business is recommended in ${pct(Number(o.measured))} of tested prompts. Publish clear evidence of what makes it a fit for each audience (specific services, results, reviews and comparisons) so an answer has something concrete to recommend.`,
};

const citationRate: RuleDef = {
  id: "geo.visibility.citation-rate",
  version: 1,
  category: "geo",
  group: "visibility",
  title: "Site cited in AI answers",
  weight: 2,
  impact: "moderate",
  signalFamily: "geo:citation",
  methodology: `Among non-brand answers that include citations, the share that cite the business's own domain. A rate of 30% or more scores 1, linear from zero. Answers without citations are left out, because many surfaces do not show sources and that is not evidence the site is not used. If no answer included citations the rule is unavailable. Repeats of a prompt are averaged into one prompt. ${GEO_METHODOLOGY_NOTE}`,
  source: GEO_SOURCE,
  needs: [EK.AI_ANSWER],
  evaluate: (ctx) => {
    const all = aiAnswers(ctx);
    if (!all.length) return unavailable(NO_AI_TESTS_REASON);
    const nonBrand = all.filter((e) => NON_BRAND.includes(e.payload.promptIntent));
    if (!nonBrand.length) return unavailable("No non-brand prompts were tested");
    const withCitations = nonBrand.filter((e) => e.payload.citations.length > 0);
    if (!withCitations.length) return unavailable("None of the tested answers included citations, so citation rate cannot be measured");
    const cites = (a: AiAnswer) => a.citations.some((c) => domainMatches(c.domain, ctx.site.domain) || domainMatches(c.url, ctx.site.domain));
    const units = promptUnits(withCitations);
    const rate = mean(units.map((u) => frac(u, cites))) ?? 0;
    return scoredOutcome({
      score: Math.min(1, rate / 0.3),
      measured: rate,
      label: `Site domain cited in ${pct(rate)} of ${plural(units.length, "answer set")} that showed citations`,
      evidence: withCitations,
      confidence: aiConfidence(withCitations, units.length),
      conditions: conditionsOf(withCitations),
    });
  },
  recommend: () =>
    "Publish pages that directly answer the questions customers ask, with specific facts, prices or policies that a source would be quoted for, and keep them crawlable so they are eligible to be cited.",
};

/* ------------------------------ 5. share of voice ------------------------------ */

const shareOfVoice: RuleDef = {
  id: "geo.visibility.share-of-voice",
  version: 1,
  category: "geo",
  group: "visibility",
  title: "Share of voice among brands named",
  weight: 2,
  impact: "moderate",
  signalFamily: "geo:share-of-voice",
  methodology: `Across non-brand prompts, the share of all brand mentions that are the business rather than a competitor named in the same answers, averaged per prompt (prompts that name no brand are left out). A share of 25% or more scores 1, linear from zero. ${GEO_METHODOLOGY_NOTE}`,
  source: GEO_SOURCE,
  needs: [EK.AI_ANSWER],
  evaluate: (ctx) => {
    const all = aiAnswers(ctx);
    if (!all.length) return unavailable(NO_AI_TESTS_REASON);
    const evs = all.filter((e) => NON_BRAND.includes(e.payload.promptIntent));
    if (!evs.length) return unavailable("No non-brand prompts were tested");
    const units = promptUnits(evs);
    const shares: number[] = [];
    const rivals = new Map<string, { name: string; n: number }>();
    for (const u of units) {
      const mentions = u.answers.flatMap((e) => e.payload.mentions);
      if (!mentions.length) continue;
      shares.push(ratio(mentions.filter((m) => m.isSubject).length, mentions.length));
      for (const m of mentions.filter((x) => !x.isSubject)) {
        const key = normaliseName(m.entity);
        if (!key) continue;
        const cur = rivals.get(key);
        if (cur) cur.n += 1;
        else rivals.set(key, { name: clean(m.entity, 40), n: 1 });
      }
    }
    if (!shares.length) return unavailable("No brands were named in the tested answers, so share of voice cannot be measured");
    const share = mean(shares) ?? 0;
    const top = [...rivals.values()].sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1)).slice(0, 3);
    return scoredOutcome({
      score: Math.min(1, share / 0.25),
      measured: share,
      label: `The business is ${pct(share)} of brand mentions across ${plural(shares.length, "prompt")} that named brands${top.length ? `; most named competitors: ${top.map((t) => t.name).join(", ")}` : ""}`,
      evidence: evs,
      confidence: aiConfidence(evs, units.length),
      conditions: conditionsOf(evs),
    });
  },
  recommend: () =>
    "Look at the competitors named most often and add the comparison, pricing, location or specialism detail that explains when your business is the better choice, on pages and in third-party listings.",
};

/* ------------------------------ 6. accuracy ------------------------------ */

const accuracy: RuleDef = {
  id: "geo.accuracy.claims",
  version: 1,
  category: "geo",
  group: "visibility",
  title: "AI answers describe the business accurately",
  weight: 3,
  impact: "major",
  signalFamily: "geo:accuracy",
  methodology: `Among AI mentions of the business that were checked against the facts, the share judged accurate. Mentions marked inaccurate lower the score; unverified mentions are excluded, not counted as accurate or inaccurate. Fewer than 3 verified mentions lowers confidence. ${GEO_METHODOLOGY_NOTE}`,
  source: GEO_SOURCE,
  needs: [EK.AI_ANSWER],
  evaluate: (ctx) => {
    const evs = aiAnswers(ctx);
    if (!evs.length) return unavailable(NO_AI_TESTS_REASON);
    const claims = evs.flatMap((e) => e.payload.mentions.filter((m) => m.isSubject).map((m) => ({ ev: e, accurate: m.accurate })));
    if (!claims.length) return unavailable("The business was not mentioned in any tested answer, so there is nothing to check for accuracy");
    const verified = claims.filter((c) => c.accurate !== null);
    if (!verified.length) return unavailable("No AI mentions of the business have been checked for accuracy yet");
    const accurate = verified.filter((c) => c.accurate === true).length;
    const involved = unique(verified.map((c) => c.ev));
    const units = promptUnits(involved);
    return scoredOutcome({
      score: accurate / verified.length,
      measured: accurate / verified.length,
      label: `${accurate} of ${plural(verified.length, "verified mention")} accurate (${verified.length - accurate} inaccurate, ${claims.length - verified.length} unverified)`,
      evidence: involved,
      confidence: aiConfidence(involved, units.length) * (verified.length < 3 ? 0.8 : 1),
      conditions: conditionsOf(involved),
    });
  },
  recommend: () =>
    "Correct the facts that AI answers get wrong (hours, services, locations, prices) on your own site and in your business listings, using the same wording everywhere, then re-test the same prompts.",
};

/* ------------------------------ 7. brand prompts ------------------------------ */

const brandPrompts: RuleDef = {
  id: "geo.brand.prompt-performance",
  version: 1,
  category: "geo",
  group: "visibility",
  title: "Brand-name prompts are answered correctly and cite the site",
  weight: 2,
  impact: "moderate",
  signalFamily: "geo:brand-prompts",
  methodology: `For prompts that name the business, each answer scores on three parts: the business is recognised (40%), what is said is accurate where checked (30%), and the answer cites the business's own domain where the surface shows citations (30%). Parts that cannot be judged (unverified accuracy, no citations shown) are left out, not scored as failures. ${GEO_METHODOLOGY_NOTE}`,
  source: GEO_SOURCE,
  needs: [EK.AI_ANSWER],
  evaluate: (ctx) => {
    const all = aiAnswers(ctx);
    if (!all.length) return unavailable(NO_AI_TESTS_REASON);
    const evs = all.filter((e) => e.payload.promptIntent === "brand");
    if (!evs.length) return unavailable("No brand-name prompts were tested");
    const cites = (a: AiAnswer) => a.citations.some((c) => domainMatches(c.domain, ctx.site.domain) || domainMatches(c.url, ctx.site.domain));
    const answerScore = (a: AiAnswer): number => {
      const parts: Array<{ w: number; v: number }> = [{ w: 0.4, v: subjectMentioned(a) ? 1 : 0 }];
      const checked = a.mentions.filter((m) => m.isSubject && m.accurate !== null);
      if (checked.length) parts.push({ w: 0.3, v: ratio(checked.filter((m) => m.accurate === true).length, checked.length) });
      if (a.citations.length) parts.push({ w: 0.3, v: cites(a) ? 1 : 0 });
      return sum(parts.map((p) => p.w * p.v)) / sum(parts.map((p) => p.w));
    };
    const units = promptUnits(evs);
    const score = mean(units.map((u) => mean(u.answers.map((e) => answerScore(e.payload))) ?? 0)) ?? 0;
    const recognised = ratio(evs.filter((e) => subjectMentioned(e.payload)).length, evs.length);
    return scoredOutcome({
      score,
      measured: score,
      label: `Across ${plural(units.length, "brand prompt")}, the business was recognised in ${pct(recognised)} of answers; combined accuracy and citation score ${pct(score)}`,
      evidence: evs,
      confidence: aiConfidence(evs, units.length),
      conditions: conditionsOf(evs),
    });
  },
  recommend: () =>
    "Make the home and about pages state the business name, what it does and where in plain text, and keep the same details on your listings so a search for the brand name returns a correct, citable answer.",
};

/* ------------------------------ 8. entity consistency (readiness) ------------------------------ */

const ORG_TYPE = /^(organization|localbusiness|corporation|store|ngo|onlinebusiness|onlinestore|person)$|business$|store$|restaurant|dentist|physician|clinic|gym|hotel|service$/i;

const entityConsistency: RuleDef = {
  id: "geo.entity.consistency",
  version: 1,
  category: "geo",
  group: "readiness",
  title: "Entity links and business name are consistent",
  weight: 2,
  impact: "moderate",
  signalFamily: "geo:entity",
  methodology: `Reads JSON-LD across crawled pages. Profile links (60%): sameAs entries that point to recognised profiles with a real path (social networks, Wikipedia, Wikidata, Crunchbase, review and map profiles); 3 or more real profiles score 1, and placeholder or bare-domain entries reduce the score. Name consistency (40%): the share of pages that declare the most common business name (legal suffixes ignored), measured only when at least two pages declare a name. This is the only rule that scores sameAs. Structured data validity is scored under Search visibility. ${GEO_METHODOLOGY_NOTE}`,
  source: "Schema.org, sameAs property; Kija heuristic for thresholds",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const pages = ctx.bundle.pages();
    if (!pages.length) return unavailable("No pages were crawled");
    const items = pages.flatMap((p) => p.payload.structuredData.items.map((item) => ({ page: p, item })));
    const sameAs = unique(items.flatMap((x) => x.item.sameAs ?? []));
    const real = sameAs.filter(isRealProfileUrl);
    const profile = sameAs.length ? linear(real.length, 0, 3) * ratio(real.length, sameAs.length) : 0;

    const namesByPage = new Map<string, string>();
    for (const x of items) {
      if (x.item.name && x.item.type.some((t) => ORG_TYPE.test(t)) && !namesByPage.has(x.page.payload.url)) {
        const n = normaliseName(x.item.name);
        if (n) namesByPage.set(x.page.payload.url, n);
      }
    }
    const counts = new Map<string, number>();
    for (const n of namesByPage.values()) counts.set(n, (counts.get(n) ?? 0) + 1);
    const nameMeasured = namesByPage.size >= 2;
    const nameScore = nameMeasured ? ratio(Math.max(...counts.values()), namesByPage.size) : null;

    const score = nameScore === null ? profile : 0.6 * profile + 0.4 * nameScore;
    const parts = [
      sameAs.length ? `${real.length} of ${plural(sameAs.length, "sameAs link")} point to real profiles` : "No sameAs profile links found in structured data",
      nameScore === null ? "business name consistency could not be checked (fewer than two pages declare a name)" : `${pct(nameScore)} of ${plural(namesByPage.size, "page")} declare the same business name`,
    ];
    return scoredOutcome({
      score,
      measured: score,
      label: parts.join("; "),
      evidence: pages,
      urls: pageUrls(items.filter((x) => (x.item.sameAs ?? []).length > 0).map((x) => x.page)),
      confidence: confidenceOf(pages, 0.85),
    });
  },
  recommend: (o) =>
    /No sameAs/.test(o.measuredLabel)
      ? "Add Organization or LocalBusiness structured data to the home page with sameAs links to your real social, review and map profiles, and use the exact same business name on every page."
      : "Keep sameAs limited to your real, public profiles with full profile URLs, and use the identical business name in structured data on every page.",
};

/* ------------------------------ 9. local AI presence ------------------------------ */

const localPresence: RuleDef = {
  id: "geo.local.ai-presence",
  version: 1,
  category: "geo",
  group: "visibility",
  title: "Present in AI answers to local-intent prompts",
  weight: 2,
  impact: "moderate",
  signalFamily: "geo:local",
  methodology: `For local-intent prompts (for example "best plumber near me"), each prompt counts 1 when the business is named and recommended, 0.6 when it is named only, and 0 when it is absent, averaged over prompts. A rate of 50% or more scores 1. Applies to local, regional and service-area businesses; it does not apply to national or online-only businesses. ${GEO_METHODOLOGY_NOTE}`,
  source: GEO_SOURCE,
  needs: [EK.AI_ANSWER],
  applicability: (ctx) =>
    ctx.site.businessModel === "national_ecommerce" || ctx.site.businessModel === "online_service"
      ? { applies: false, reason: "Local-intent AI prompts do not apply to a national or online-only business" }
      : { applies: true },
  evaluate: (ctx) =>
    rateOutcome(ctx, {
      intents: ["local"],
      unit: (u) => mean(u.answers.map((e) => (subjectRecommended(e.payload) ? 1 : subjectMentioned(e.payload) ? 0.6 : 0))) ?? 0,
      target: 0.5,
      none: "No local-intent prompts were tested",
      describe: (rate, units) => `Local presence ${pct(rate)} across ${plural(units.length, "local prompt")} (named and recommended counts 1, named only 0.6)`,
    }),
  recommend: () =>
    "Keep the business address, service area, hours and services identical on the site and on your Google Business Profile and other listings, and publish a page for each area you serve.",
};

/* ------------------------------ 10. stability ------------------------------ */

const stability: RuleDef = {
  id: "geo.stability.agreement",
  version: 1,
  category: "geo",
  group: "visibility",
  title: "Stable presence across repeated prompts",
  weight: 1,
  impact: "minor",
  signalFamily: "geo:stability",
  methodology: `Only measured where a prompt was repeated (repeat index above 0). For each repeated prompt where the business appeared at least once, agreement across repeats is scored on two outcomes, named and recommended: unanimous agreement scores 1 and an even split scores 0. Prompts where the business never appeared are left out, so consistent absence is not rewarded. A low score means the picture is noisy and any single result should be read cautiously. ${GEO_METHODOLOGY_NOTE}`,
  source: GEO_SOURCE,
  needs: [EK.AI_ANSWER],
  evaluate: (ctx) => {
    const all = aiAnswers(ctx);
    if (!all.length) return unavailable(NO_AI_TESTS_REASON);
    if (!all.some((e) => e.payload.repeatIndex > 0)) return unavailable("No prompts were repeated, so answer stability cannot be measured");
    const units = promptUnits(all).filter((u) => u.answers.length >= 2 && u.answers.some((e) => subjectMentioned(e.payload)));
    if (!units.length) return unavailable("The business did not appear in any repeated prompt, so stability cannot be assessed");
    const agree = (u: PromptUnit, test: (a: AiAnswer) => boolean) => {
      const k = u.answers.filter((e) => test(e.payload)).length;
      const n = u.answers.length;
      return 2 * (Math.max(k, n - k) / n) - 1;
    };
    const perUnit = units.map((u) => (agree(u, subjectMentioned) + agree(u, subjectRecommended)) / 2);
    const score = mean(perUnit) ?? 0;
    const evs = units.flatMap((u) => u.answers);
    return scoredOutcome({
      score,
      measured: score,
      label: `Agreement across repeats is ${pct(score)} over ${plural(units.length, "repeated prompt")}`,
      evidence: evs,
      confidence: aiConfidence(evs, units.length),
      conditions: conditionsOf(evs),
    });
  },
  recommend: () =>
    "Treat single AI results as samples: re-run the same prompts on a schedule, and focus on the prompts where the business appears only some of the time, since clearer supporting content can make those more consistent.",
};

export const GEO_RULES: RuleDef[] = [
  crawlerAccess,
  mentionRate,
  recommendationRate,
  citationRate,
  shareOfVoice,
  accuracy,
  brandPrompts,
  entityConsistency,
  localPresence,
  stability,
];
