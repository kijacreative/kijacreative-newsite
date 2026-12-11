/**
 * Industry profiles: how the seven category weights shift for each kind of business.
 * Weights start from the base methodology (25/15/10/10/15/15/10) and move only where
 * the way customers find and choose that kind of business justifies it. Every weight
 * is a whole number from 5 to 30 and each profile sums to exactly 100.
 *
 * Rule-level multipliers and disabled rules live in tuning.ts, each with a stated reason,
 * and are validated against the assembled rule registry in rules/index.ts.
 */
import type { IndustryId } from "../core/evidence-kinds";
import { BASE_WEIGHTS } from "../scoring/methodology";
import type { CategoryId, IndustryProfile } from "../scoring/types";
import { applyTuning } from "./tuning";

const VERSION = "1.0.0";

type Weights = [seo: number, technical: number, aeo: number, geo: number, design: number, conversion: number, authority: number];

const weights = ([seo, technical, aeo, geo, design, conversion, authority]: Weights): Record<CategoryId, number> => ({ seo, technical, aeo, geo, design, conversion, authority });

function profile(id: IndustryId, label: string, w: Weights, rationale: string): IndustryProfile {
  return { id, label, version: VERSION, categoryWeights: weights(w), ruleWeightMultipliers: {}, disabledRules: {}, rationale };
}

const BASE_PROFILES: Record<IndustryId, IndustryProfile> = {
  general: {
    id: "general",
    label: "General business",
    version: VERSION,
    categoryWeights: { ...BASE_WEIGHTS },
    ruleWeightMultipliers: {},
    disabledRules: {},
    rationale: "The base weighting, used when the industry is unknown or does not fit a more specific profile. Search visibility carries the most weight because it is how new customers usually arrive, with technical health, design and conversion next.",
  },
  restaurants_hospitality: profile(
    "restaurants_hospitality",
    "Restaurants and hospitality",
    [28, 10, 8, 10, 16, 18, 10],
    "Diners choose by local search, photos and how easily they can book or order, so search visibility (local) and conversion (reservations, ordering) rise while technical health and answer readiness carry slightly less. Local AI recommendations stay at the base weight because people ask for places to eat by area.",
  ),
  ecommerce_apparel: profile(
    "ecommerce_apparel",
    "Apparel e-commerce",
    [22, 15, 8, 8, 20, 20, 7],
    "Fashion shoppers judge by imagery and presentation and then by how smooth buying is (sizing, shipping, returns, checkout), so design and conversion rise to 20 each. Search visibility, answer readiness, AI discovery and authority give a little of their weight to fund this, and technical health stays at the base because speed affects buying.",
  ),
  fitness_wellness: profile(
    "fitness_wellness",
    "Fitness and wellness",
    [22, 12, 8, 8, 18, 20, 12],
    "Members sign up through bookings and trial offers, so conversion rises. Atmosphere and brand matter in this category, which lifts design, and reviews and credentials lift authority. Technical health and answer readiness carry slightly less.",
  ),
  professional_services: profile(
    "professional_services",
    "Professional services",
    [22, 12, 12, 10, 12, 14, 18],
    "Clients hire on expertise and trust, so authority rises to 18 and answer readiness rises as people research questions before contacting a firm. Design and technical health carry less than the base because a credible, clear site matters more than a showy one.",
  ),
  home_services: profile(
    "home_services",
    "Home services",
    [30, 10, 8, 8, 10, 16, 18],
    "Most customers search locally at the moment they need a tradesperson, so local search visibility is the largest weight in any profile at 30, and reviews and local trust lift authority to 18. Conversion (calls and quote requests) stays strong, while design, technical health and AI discovery carry less.",
  ),
  automotive: profile(
    "automotive",
    "Automotive",
    [26, 14, 8, 8, 14, 18, 12],
    "Car buyers and service customers search locally, compare inventory and prices, and decide on calls, bookings and test drives, so search visibility and conversion rise. Reviews and reputation lift authority above the base, while design and AI discovery carry slightly less.",
  ),
  medical_dental: profile(
    "medical_dental",
    "Medical and dental",
    [24, 18, 10, 8, 12, 12, 16],
    "Patients choose on trust, credentials and reviews, so authority rises to 16, and technical health rises to 18 because security, privacy and accessible, reliable pages matter for health decisions. Local search stays strong, while design and conversion carry slightly less than the base.",
  ),
  retail: profile(
    "retail",
    "Retail",
    [25, 14, 8, 8, 16, 18, 11],
    "Shoppers look for products and stores by search and then decide on presentation, price and availability, so conversion rises slightly and search visibility stays at the base. Answer readiness and AI discovery carry a little less, and authority carries slightly more for reviews and local reputation.",
  ),
  manufacturing: profile(
    "manufacturing",
    "Manufacturing",
    [26, 16, 12, 10, 10, 10, 16],
    "Buyers are engineers and procurement teams who search for specifications, capabilities and suppliers, and who rely on credentials and references, so answer readiness and authority rise and technical health rises for documentation-heavy sites. Design and online conversion carry less because most deals close offline.",
  ),
  nonprofit: profile(
    "nonprofit",
    "Nonprofit",
    [20, 14, 10, 8, 20, 12, 16],
    "Supporters are moved by a clear story and credible stewardship, so design rises to 20 and authority (transparency, partners, coverage) rises to 16. Search visibility carries less than the base because awareness often comes through campaigns and community, and conversion (donating, volunteering) carries slightly less because giving is driven more by trust than by site mechanics.",
  ),
  personal_brand: profile(
    "personal_brand",
    "Personal brand",
    [20, 12, 10, 12, 22, 14, 10],
    "A personal brand is the person's identity, so design and distinctiveness rise to 22 and AI discovery rises to 12 because people ask AI systems who a person is and what they do. Search visibility and technical health carry less than the base, and the other weights stay close to the base.",
  ),
  b2b: profile(
    "b2b",
    "B2B",
    [22, 14, 14, 12, 10, 12, 16],
    "Business buyers research with detailed questions and rely on proof, so answer readiness rises to 14, AI discovery rises to 12 and authority rises to 16. Design and conversion carry less because a long sales process, not a checkout, closes the deal, and search visibility is slightly below the base.",
  ),
};

/** Base weights plus the reasoned rule-level tuning in tuning.ts. */
export const INDUSTRY_PROFILES: Record<IndustryId, IndustryProfile> = Object.fromEntries(Object.entries(BASE_PROFILES).map(([k, v]) => [k, applyTuning(v)])) as Record<IndustryId, IndustryProfile>;

const HAS = Object.prototype.hasOwnProperty;

/** The profile for an industry, or the general profile when the industry is unknown. */
export function profileFor(industry: IndustryId | string | null | undefined): IndustryProfile {
  return industry && HAS.call(INDUSTRY_PROFILES, industry) ? INDUSTRY_PROFILES[industry as IndustryId] : INDUSTRY_PROFILES.general;
}

export const INDUSTRY_IDS = Object.keys(INDUSTRY_PROFILES) as IndustryId[];
