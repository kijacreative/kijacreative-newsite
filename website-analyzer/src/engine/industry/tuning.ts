import type { IndustryId } from "../core/evidence-kinds";

/**
 * Rule-level adjustments per industry. Each entry carries the reason it exists, and the reasons are published with the
 * methodology. Multipliers are modest (0.5 to 2): the category weights already carry the large shifts.
 *
 * A rule is DISABLED (reported as not applicable, never as zero) only where it plainly cannot apply to the kind of
 * business, such as cart rules for a law firm. Where a rule might apply (a local pack for a B2B firm) it is
 * down-weighted instead, so an unusual business is not told something is irrelevant when it is not.
 * An operator who corrects a wrongly classified industry gets the right set automatically.
 */

type Up = [ruleId: string, multiplier: number, reason: string];
type Tune = { weight?: Up[]; disable?: Array<[ruleId: string, reason: string]> };

/** Rules about selling goods online. Not applicable to businesses that do not sell goods through the site. */
const COMMERCE_RULES = [
  "conversion.cart.add-to-cart-clarity",
  "conversion.price.visibility-consistency",
  "conversion.variants.selection",
  "conversion.size-guide.availability",
  "conversion.shipping.info-discoverable",
  "conversion.returns.info-discoverable",
  "conversion.product.completeness",
  "conversion.collection.navigation",
  "conversion.search.site-search",
  "conversion.checkout.trust",
  "conversion.mobile.purchase-path",
  "authority.badges.payment-trust",
];
const NO_STORE = "This kind of business does not sell goods through its website, so online store checks do not apply.";
const noStore = (): Array<[string, string]> => COMMERCE_RULES.map((id) => [id, NO_STORE]);

const LOCAL = "Customers find this kind of business through local search, so the local presence checks count for more.";
const NOT_LOCAL = "Customers rarely choose this kind of business by local search, so local presence counts for less.";
const REVIEWS_LESS = "Customers decide on proof other than public star ratings, so review markup counts for less.";

export const RULE_TUNING: Partial<Record<IndustryId, Tune>> = {
  restaurants_hospitality: {
    weight: [
      ["seo.local.pack", 1.5, "Diners search for places near them."],
      ["authority.local.listing", 1.5, "A complete business listing is how most diners first see a venue."],
      ["authority.reviews.signals", 1.25, "Diners read reviews before choosing."],
      ["conversion.local.hours-address", 1.25, "Opening hours and address are the most used facts on a restaurant site."],
      ["conversion.booking.path", 1.25, "Reservations and ordering are the main conversion."],
      ["seo.schema.validity", 1.25, "Menu, hours and venue markup feed local results."],
    ],
    disable: noStore(),
  },
  ecommerce_apparel: {
    weight: [
      ["technical.images.delivery", 1.5, "Fashion pages are image heavy, so image delivery decides speed."],
      ["technical.payload.total-weight", 1.25, "Heavy product galleries are the usual cause of slow mobile pages."],
      ["authority.trust.pages", 1.25, "Shoppers look for shipping, returns and contact pages before buying from a store they do not know."],
      ["seo.content.depth", 1.25, "Product and collection descriptions are the content search engines can read."],
      ["conversion.size-guide.availability", 1.25, "Fit is the leading reason apparel is returned or not bought."],
      ["conversion.returns.info-discoverable", 1.25, "Easy returns are a deciding factor for clothing."],
    ],
    disable: [
      ["conversion.booking.path", "Online apparel stores do not take bookings."],
      ["conversion.local.hours-address", "An online-only apparel store has no opening hours to publish."],
    ],
  },
  fitness_wellness: {
    weight: [
      ["conversion.booking.path", 1.5, "Booking a class or trial is the main conversion."],
      ["conversion.local.hours-address", 1.25, "Members need the schedule and location."],
      ["seo.local.pack", 1.25, LOCAL],
      ["authority.reviews.signals", 1.25, "Prospective members read reviews before a first visit."],
    ],
    disable: [["conversion.size-guide.availability", "Studios and clubs do not sell sized goods as a main offer."]],
  },
  professional_services: {
    weight: [
      ["authority.trust.pages", 1.25, "Clients look for credentials and clear terms before getting in touch."],
      ["authority.contact.completeness", 1.25, "A visible, complete way to make contact is the conversion."],
      ["authority.reviews.signals", 1.25, "Reviews and testimonials carry weight for services bought on trust."],
      ["conversion.contact.primary-action", 1.25, "An enquiry is the conversion."],
      ["aeo.questions.coverage", 1.25, "People research questions before hiring."],
      ["aeo.content.decision-guides", 1.25, "Guides on how to choose help a buyer decide."],
    ],
    disable: noStore(),
  },
  home_services: {
    weight: [
      ["seo.local.pack", 1.5, LOCAL],
      ["authority.local.listing", 1.5, LOCAL],
      ["authority.reviews.signals", 1.5, "Homeowners choose a contractor on reviews."],
      ["conversion.contact.primary-action", 1.25, "A call or quote request is the conversion."],
      ["conversion.contact.form-friction", 1.25, "Short forms matter when someone needs help quickly."],
      ["conversion.local.hours-address", 1.25, "Service area and hours answer the first question."],
    ],
    disable: noStore(),
  },
  automotive: {
    weight: [
      ["seo.local.pack", 1.25, LOCAL],
      ["authority.local.listing", 1.25, LOCAL],
      ["authority.reviews.signals", 1.25, "Drivers choose a garage or dealer on reviews."],
      ["conversion.contact.primary-action", 1.25, "A call, quote or enquiry is the conversion."],
      ["conversion.booking.path", 1.25, "Booking a service or a rental is the main action."],
    ],
    disable: [
      ["conversion.size-guide.availability", "Vehicle businesses do not publish size guides."],
      ["conversion.variants.selection", "Vehicle businesses do not sell sized or coloured variants as a main offer."],
    ],
  },
  medical_dental: {
    weight: [
      ["authority.trust.pages", 1.5, "Patients look for credentials, privacy and policy information."],
      ["authority.contact.completeness", 1.25, "Patients need clear contact and location details."],
      ["authority.security.headers", 1.5, "Patients share personal information, so transport and header hygiene count for more."],
      ["technical.https.enforced", 1.25, "Secure connections matter for any site that handles patient details."],
      ["conversion.booking.path", 1.25, "Booking an appointment is the conversion."],
      ["authority.reviews.signals", 1.25, "Patients read reviews before choosing a provider."],
    ],
    disable: noStore(),
  },
  retail: {
    weight: [
      ["seo.local.pack", 1.25, LOCAL],
      ["conversion.local.hours-address", 1.25, "Shoppers check hours and location before visiting."],
      ["conversion.product.completeness", 1.25, "Complete product information supports both online and in-store purchase."],
    ],
  },
  manufacturing: {
    weight: [
      ["aeo.content.product-service-answers", 1.25, "Buyers search for specifications and capabilities."],
      ["authority.trust.pages", 1.25, "Certifications and company information are part of supplier vetting."],
      ["seo.content.depth", 1.25, "Technical content is how buyers find a supplier."],
      ["authority.reviews.signals", 0.5, REVIEWS_LESS],
      ["seo.local.pack", 0.5, NOT_LOCAL],
      ["authority.local.listing", 0.5, NOT_LOCAL],
    ],
    disable: [...noStore(), ["conversion.booking.path", "Manufacturers quote rather than book."]],
  },
  nonprofit: {
    weight: [
      ["authority.trust.pages", 1.5, "Donors look for transparency about mission, governance and finances."],
      ["authority.contact.completeness", 1.25, "Supporters need a clear way to reach the organisation."],
      ["aeo.questions.coverage", 1.25, "People research a cause and an organisation before giving."],
      ["conversion.contact.primary-action", 1.25, "Giving, volunteering or getting in touch is the conversion."],
      ["authority.reviews.signals", 0.5, REVIEWS_LESS],
      ["seo.local.pack", 0.75, "Some charities serve a local area, but many do not, so local presence counts for a little less."],
    ],
    disable: noStore(),
  },
  personal_brand: {
    weight: [
      ["design.brand.distinctiveness", 1.5, "The person is the brand, so a distinctive identity matters more."],
      ["design.audience.fit", 1.25, "Speaking to a defined audience is central."],
      ["authority.brand.story", 2, "An about page and story carry the offer."],
      ["geo.entity.consistency", 1.5, "AI tools need to describe the person consistently."],
      ["geo.brand.prompt-performance", 1.25, "People search for the person by name."],
      ["seo.local.pack", 0.5, NOT_LOCAL],
      ["authority.local.listing", 0.5, NOT_LOCAL],
    ],
  },
  b2b: {
    weight: [
      ["aeo.content.decision-guides", 1.5, "Buyers research and compare before contacting a supplier."],
      ["aeo.questions.coverage", 1.25, "Detailed questions are how business buyers search."],
      ["authority.backlinks.profile", 1.5, "Citations from other business sites are a strong proof of standing."],
      ["authority.trust.pages", 1.25, "Case studies, security and company information support a purchase decision."],
      ["geo.visibility.recommendation-rate", 1.25, "Buyers ask AI tools for vendor shortlists."],
      ["authority.reviews.signals", 0.75, REVIEWS_LESS],
      ["seo.local.pack", 0.5, NOT_LOCAL],
      ["authority.local.listing", 0.5, NOT_LOCAL],
    ],
    disable: [...noStore(), ["conversion.booking.path", "B2B suppliers qualify through enquiries and demos, not bookings in this sense."]],
  },
};

export function applyTuning<T extends { id: IndustryId; ruleWeightMultipliers?: Record<string, number>; disabledRules?: Record<string, string>; ruleNotes?: Record<string, string> }>(p: T): T {
  const t = RULE_TUNING[p.id];
  if (!t) return p;
  const ruleWeightMultipliers = { ...(p.ruleWeightMultipliers ?? {}) };
  const disabledRules = { ...(p.disabledRules ?? {}) };
  const ruleNotes = { ...(p.ruleNotes ?? {}) };
  for (const [id, m, why] of t.weight ?? []) {
    ruleWeightMultipliers[id] = m;
    ruleNotes[id] = why;
  }
  for (const [id, why] of t.disable ?? []) {
    disabledRules[id] = why;
    delete ruleWeightMultipliers[id];
  }
  return { ...p, ruleWeightMultipliers, disabledRules, ruleNotes };
}
