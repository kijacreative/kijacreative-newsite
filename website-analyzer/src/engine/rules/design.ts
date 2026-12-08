/**
 * Design and brand. Ten judged rules group the 16 rubric criteria of a visual
 * assessment, and two measured proxies read page data. Judged and measured
 * readings are kept in separate rules.
 *
 * Every rule measures clarity, hierarchy, consistency, usability and fit to
 * audience, never fashion. Accessibility contrast and automated accessibility
 * checks belong to Technical and are not scored here.
 */
import { DESIGN_CRITERIA, EK, type DesignCriterion, type DesignCriterionId, type Evidence } from "../core/evidence-kinds";
import { pct, plural } from "../scoring/helpers";
import type { Impact, RuleDef } from "../scoring/types";
import {
  brandKeys,
  clean,
  confidenceOf,
  containsBrand,
  mean,
  observationCeiling,
  pageUrls,
  scoredOutcome,
  unavailable,
  unique,
} from "./shared-b";

export const DESIGN_METHODOLOGY_NOTE =
  "This rule measures clarity, hierarchy, consistency, usability and fit to audience, not fashion. An older aesthetic, or not following current trends, is never penalised. Accessibility contrast and automated accessibility checks are scored under Technical, not here.";

const NO_ASSESSMENT = "Visual assessment has not been run";

/** Confidence by who made the judgement. */
export const ASSESSOR_CONFIDENCE: Record<DesignCriterion["assessor"], number> = { measured: 0.9, creative_director: 0.9, analyst: 0.75, ai: 0.6 };
/** An assessment nobody has reviewed is never trusted above this. */
export const UNREVIEWED_CONFIDENCE_CAP = 0.65;

const CRITERION_LABEL: Record<DesignCriterionId, string> = {
  first_impression_clarity: "First impression",
  brand_distinctiveness: "Brand distinctiveness",
  typography_hierarchy: "Typography and hierarchy",
  colour_and_contrast: "Colour palette",
  imagery_quality: "Imagery",
  layout_and_spacing: "Layout and spacing",
  navigation_clarity: "Navigation",
  mobile_experience: "Mobile experience",
  trust_signals: "Trust signals",
  calls_to_action: "Calls to action",
  product_presentation: "Product presentation",
  storytelling: "Brand story",
  consistency: "Consistency",
  content_scannability: "Scannability",
  visual_polish: "Visual polish",
  brand_to_audience_fit: "Fit to audience",
};

type JudgedSpec = {
  id: string;
  title: string;
  weight: number;
  impact: Impact;
  family: string;
  criteria: DesignCriterionId[];
  what: string;
  advice: string;
};

type AssessmentEv = Evidence<typeof EK.DESIGN_ASSESSMENT>;

function judgedRule(spec: JudgedSpec): RuleDef {
  const names = spec.criteria.map((c) => CRITERION_LABEL[c]).join(" and ");
  return {
    id: spec.id,
    version: 1,
    category: "design",
    group: "readiness",
    title: spec.title,
    weight: spec.weight,
    impact: spec.impact,
    signalFamily: spec.family,
    methodology: `Judged reading of a visual assessment: ${spec.what} Each criterion (${names}) is scored 0 to 4 by an assessor against a written rubric, criteria that could not be assessed are left out, and the score is the mean divided by 4. Confidence follows the assessor (measured 0.9, creative director 0.9, analyst 0.75, AI 0.6) and is capped at 0.65 until a person has reviewed the assessment. ${DESIGN_METHODOLOGY_NOTE}`,
    source: "Kija heuristic (rubric-based visual assessment)",
    needs: [EK.DESIGN_ASSESSMENT],
    evaluate: (ctx) => {
      const assessments = ctx.bundle.all(EK.DESIGN_ASSESSMENT);
      if (!assessments.length) return unavailable(NO_ASSESSMENT);
      const entries: Array<{ crit: DesignCriterion; ev: AssessmentEv; conf: number }> = [];
      for (const ev of assessments) {
        for (const crit of ev.payload.criteria) {
          if (!spec.criteria.includes(crit.id) || crit.score === null) continue;
          const conf = Math.min(ASSESSOR_CONFIDENCE[crit.assessor], ev.payload.reviewed ? 1 : UNREVIEWED_CONFIDENCE_CAP, observationCeiling(ev.provenance));
          entries.push({ crit, ev, conf });
        }
      }
      if (!entries.length) return unavailable(`The visual assessment could not score ${names.toLowerCase()}`);

      const perCriterion = spec.criteria
        .map((id) => {
          const own = entries.filter((e) => e.crit.id === id);
          return own.length ? { id, score: mean(own.map((e) => e.crit.score as number)) as number, own } : null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      const meanScore = mean(perCriterion.map((c) => c.score)) as number;
      const detail = perCriterion
        .map((c) => {
          const first = c.own[0].crit;
          return `${CRITERION_LABEL[c.id]} (${first.kind}) ${Number.isInteger(c.score) ? c.score : c.score.toFixed(1)}/4: ${clean(first.rationale, 90)}`;
        })
        .join("; ");
      const involved = unique(entries.map((e) => e.ev));
      const unreviewed = involved.some((e) => !e.payload.reviewed);
      const conditions = unique(involved.map((e) => `design|${clean(e.payload.rubricVersion, 40)}|${e.payload.device}`)).sort().join(";");
      return scoredOutcome({
        score: meanScore / 4,
        measured: meanScore,
        label: `${meanScore.toFixed(1)} of 4. ${detail}${unreviewed ? ". Not yet reviewed by a person" : ""}`,
        evidence: involved,
        urls: involved.map((e) => e.payload.url),
        confidence: mean(entries.map((e) => e.conf)) as number,
        conditions,
      });
    },
    recommend: (o) => `${spec.advice} (assessed ${Number(o.measured).toFixed(1)} of 4).`,
  };
}

const JUDGED_SPECS: JudgedSpec[] = [
  {
    id: "design.first-impression.clarity",
    title: "First impression and clarity",
    weight: 3,
    impact: "major",
    family: "design:first-impression",
    criteria: ["first_impression_clarity"],
    what: "within a few seconds of landing, can a visitor tell who this is, what is offered and what to do next?",
    advice: "Make the top of the home page say what the business offers and for whom in one headline and one supporting line, with a single obvious next step",
  },
  {
    id: "design.brand.distinctiveness",
    title: "Brand distinctiveness and story",
    weight: 2,
    impact: "moderate",
    family: "design:brand",
    criteria: ["brand_distinctiveness", "storytelling"],
    what: "does the site look and sound like one specific business, and does it tell a reason to choose it?",
    advice: "Show what is specific to this business (its people, process, products or point of view) in the imagery and wording, instead of generic stock content",
  },
  {
    id: "design.typography.hierarchy",
    title: "Typography, colour and hierarchy",
    weight: 2.5,
    impact: "moderate",
    family: "design:typography",
    criteria: ["typography_hierarchy", "colour_and_contrast"],
    what: "do type sizes, weights and the colour palette make the order of importance obvious? Colour is judged as palette cohesion and emphasis only.",
    advice: "Use a clear size and weight scale so headings, body text and actions are distinguishable at a glance, and limit the palette to a few consistent colours",
  },
  {
    id: "design.imagery.presentation",
    title: "Imagery and product presentation",
    weight: 2.5,
    impact: "moderate",
    family: "design:imagery",
    criteria: ["imagery_quality", "product_presentation"],
    what: "are images sharp, relevant and consistent, and are products or services shown clearly enough to judge?",
    advice: "Replace weak or generic images with consistent, well-lit photos that show the product or the work from the angles a buyer needs",
  },
  {
    id: "design.layout.spacing",
    title: "Layout, spacing and scannability",
    weight: 2,
    impact: "moderate",
    family: "design:layout",
    criteria: ["layout_and_spacing", "content_scannability"],
    what: "is content grouped and spaced so a visitor can scan it without effort?",
    advice: "Group related content, add consistent spacing between sections, and break long text into short blocks with descriptive subheadings",
  },
  {
    id: "design.navigation.cta",
    title: "Navigation and calls to action",
    weight: 3,
    impact: "major",
    family: "design:navigation-cta",
    criteria: ["navigation_clarity", "calls_to_action"],
    what: "can a visitor find their way around, and is the main action visible on every key page?",
    advice: "Limit the main menu to the few destinations customers use most, and give each key page one visually dominant action with a specific label",
  },
  {
    id: "design.mobile.experience",
    title: "Mobile experience",
    weight: 3,
    impact: "major",
    family: "design:mobile",
    criteria: ["mobile_experience"],
    what: "is the site comfortable to read and use on a phone-sized screen?",
    advice: "Check the key pages on a phone and fix cramped layouts, small tap targets and content that requires sideways scrolling",
  },
  {
    id: "design.trust.presentation",
    title: "Trust signals presentation",
    weight: 2.5,
    impact: "moderate",
    family: "design:trust-presentation",
    criteria: ["trust_signals"],
    what: "are reviews, credentials, warranties, contact details and policies presented where a visitor decides?",
    advice: "Place real reviews, credentials and contact or policy information close to the main action rather than only in the footer",
  },
  {
    id: "design.consistency.polish",
    title: "Consistency and polish",
    weight: 2,
    impact: "moderate",
    family: "design:consistency",
    criteria: ["consistency", "visual_polish"],
    what: "do components, spacing and styles behave the same way across pages, and are details finished?",
    advice: "Standardise buttons, headings and spacing into one set of components and fix the visibly unfinished details, such as misaligned items or broken images",
  },
  {
    id: "design.audience.fit",
    title: "Fit to the audience",
    weight: 2,
    impact: "moderate",
    family: "design:audience-fit",
    criteria: ["brand_to_audience_fit"],
    what: "does the tone, level of detail and visual style suit the people the business wants to serve?",
    advice: "Adjust tone, imagery and level of detail to what the target customer expects, using their own language and the questions they ask",
  },
];

/* ------------------------------ measured proxies ------------------------------ */

const brandPresence: RuleDef = {
  id: "design.brand.presence-consistency",
  version: 1,
  category: "design",
  group: "readiness",
  title: "Brand presence is consistent across pages",
  weight: 1.5,
  impact: "minor",
  signalFamily: "design:brand-presence",
  methodology: `Measured from page data, not judged. On each crawled indexable page, three things are checked: the brand name appears in the page title, a favicon is present, and a social preview image (og:image) is declared. The score is the share of these present across all pages, so a brand that appears on some pages but not others scores lower. Title length, descriptions and image validity are scored under Search visibility, not here. ${DESIGN_METHODOLOGY_NOTE}`,
  source: "Kija heuristic",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const keys = brandKeys(ctx.site);
    const pages = ctx.bundle.pages().filter((p) => !p.payload.noindex).slice(0, 40);
    if (!pages.length) return unavailable("No pages were crawled");
    const title = pages.filter((p) => containsBrand(p.payload.title, keys)).length;
    const icon = pages.filter((p) => p.payload.favicon).length;
    const og = pages.filter((p) => !!p.payload.og.image).length;
    const n = pages.length;
    const score = (title + icon + og) / (3 * n);
    const missing = pages.filter((p) => !containsBrand(p.payload.title, keys) || !p.payload.favicon || !p.payload.og.image);
    return scoredOutcome({
      score,
      measured: score,
      label: `Brand name in the title on ${title} of ${plural(n, "page")}, favicon on ${icon}, social preview image on ${og}`,
      evidence: pages,
      urls: pageUrls(missing),
      confidence: confidenceOf(pages, 0.9) * (n < 3 ? 0.8 : 1),
    });
  },
  recommend: (o) =>
    `Apply one site-wide template so every page title ends with the brand name and every page has the favicon and a social preview image (brand presence is ${pct(o.score)} today).`,
};

const KIND_SCORE: Record<string, number> = { image: 1, video: 0.9, other: 0.6 };

const heroDelivery: RuleDef = {
  id: "design.imagery.hero-delivery",
  version: 2,
  category: "design",
  group: "readiness",
  title: "Hero imagery is delivered as a real image",
  weight: 0.8,
  impact: "minor",
  signalFamily: "design:hero-image",
  methodology: `Measured from the largest element in the first view. When lab data names it, an image scores 1, a video 0.9, another element 0.6, and text 0.5 (0.35 on a page with no images). Without lab data the home page image count is used instead (3 or more images 0.8, 1 or 2 images 0.6, none 0.35) at lower confidence. A text-led page can be perfectly clear, so this check only credits visual presence and carries a low weight. It does not score loading speed. ${DESIGN_METHODOLOGY_NOTE}`,
  source: "Kija heuristic",
  needs: [EK.LAB_PERF, EK.PAGE],
  evaluate: (ctx) => {
    const home = ctx.bundle.home();
    const lab = [...ctx.bundle.labPerf("mobile"), ...ctx.bundle.labPerf("desktop")].filter((l) => !!l.payload.lcpElement?.kind);
    if (lab.length) {
      const hasImages = (home?.payload.images.total ?? 0) > 0;
      const values = lab.map((l) => {
        const kind = l.payload.lcpElement?.kind ?? "other";
        return kind === "text" ? (hasImages ? 0.5 : 0.35) : (KIND_SCORE[kind] ?? 0.6);
      });
      const kinds = unique(lab.map((l) => l.payload.lcpElement?.kind ?? "other"));
      return scoredOutcome({
        score: mean(values) as number,
        measured: kinds.join("+"),
        label: `Largest element in the first view is ${kinds.length === 1 ? `${/^[aeiou]/i.test(kinds[0]) ? "an" : "a"} ${kinds[0]}` : `${kinds.join(" or ")} depending on device`}`,
        evidence: lab,
        urls: unique(lab.map((l) => l.payload.url)),
        confidence: confidenceOf(lab, 0.9),
        // A reading taken from the lab's named element and one estimated from an image count are different
        // measurements, so a comparison only sets them side by side when both sites were read the same way.
        conditions: "basis|lab largest element",
      });
    }
    if (!home) return unavailable("No lab performance data or home page was available to see the hero element");
    const n = home.payload.images.total;
    return scoredOutcome({
      score: n >= 3 ? 0.8 : n >= 1 ? 0.6 : 0.35,
      measured: n,
      label: `Home page has ${plural(n, "image")}; the largest first-view element was not measured`,
      evidence: [home],
      urls: [home.payload.url],
      confidence: confidenceOf([home], 0.5),
      conditions: "basis|home page image count",
    });
  },
  recommend: () =>
    "If the business is visual (products, food, venues, work), lead the first view with one strong real photograph served as an image rather than text on a plain background.",
};

export const DESIGN_RULES: RuleDef[] = [...JUDGED_SPECS.map(judgedRule), brandPresence, heroDelivery];

/** Which design rules are judged by an assessor and which are measured from page data. Kept separate on purpose. */
export const DESIGN_RULE_KIND: Record<string, "judged" | "measured"> = {
  ...Object.fromEntries(JUDGED_SPECS.map((s) => [s.id, "judged" as const])),
  [brandPresence.id]: "measured",
  [heroDelivery.id]: "measured",
};

/** Which rubric criteria each judged rule reads. Every criterion belongs to exactly one rule. */
export const DESIGN_RULE_CRITERIA: Record<string, DesignCriterionId[]> = Object.fromEntries(JUDGED_SPECS.map((s) => [s.id, s.criteria]));

/** How many judged rules read each criterion. Tests assert this is exactly 1 for all 16. */
export const designCriterionCoverage = (): Record<DesignCriterionId, number> => {
  const counts = Object.fromEntries(DESIGN_CRITERIA.map((c) => [c, 0])) as Record<DesignCriterionId, number>;
  for (const s of JUDGED_SPECS) for (const c of s.criteria) counts[c] += 1;
  return counts;
};
