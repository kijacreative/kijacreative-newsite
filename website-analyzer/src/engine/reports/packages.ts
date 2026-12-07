import type { ServicePackageConfig } from "../opportunity/derive";

/**
 * The default mapping from a finding to the Kija service line that addresses it.
 *
 * The names and wording follow the service lines published on kijacreative.com. Descriptions are
 * public and never carry prices or discounts: a report is a diagnosis, not a quote, and internal
 * pricing never appears in a public render. An administrator can replace this list in the studio.
 *
 * Order matters. The first package whose rules or categories match a finding is the one shown, so
 * the specific, rule-level mappings come before the category fallbacks.
 */
export const DEFAULT_SERVICE_PACKAGES: ServicePackageConfig[] = [
  {
    key: "creative-strategy",
    name: "Creative Strategy",
    publicDescription: "Positioning, messaging and category framing, so the site says clearly who you are for and why you are the better choice.",
    addresses: {
      categories: [],
      ruleIds: ["design.brand.distinctiveness", "design.audience.fit", "authority.brand.story", "aeo.entity.clarity", "design.first-impression.clarity"],
    },
    active: true,
  },
  {
    key: "marketing-automation",
    name: "Marketing Automation",
    publicDescription: "Lead flows, CRM and follow-up that respond to a customer in the moment and keep the conversation going after they leave the site.",
    addresses: {
      categories: [],
      ruleIds: ["conversion.contact.form-friction", "conversion.contact.primary-action", "conversion.booking.path", "conversion.local.hours-address"],
    },
    active: true,
  },
  {
    key: "content-machine",
    name: "Content Machine",
    publicDescription: "A recurring content operation (guides, answers, email and social) that earns visibility in search and in AI answers and keeps producing after launch.",
    addresses: {
      categories: ["aeo", "geo"],
      ruleIds: ["seo.content.depth", "seo.content.duplicates", "seo.keywords.breadth", "conversion.collection.navigation"],
    },
    active: true,
  },
  {
    key: "website-design",
    name: "Website Design",
    publicDescription: "Conversion-focused design and build. Targeted improvements to the pages that matter most, with a full rebuild only when the evidence calls for one.",
    addresses: { categories: ["conversion", "design", "technical"], ruleIds: [] },
    active: true,
  },
  {
    key: "ongoing-marketing",
    name: "Ongoing Marketing",
    publicDescription: "Search, content and reputation work run month by month against a system that already exists, with reporting against the measures that matter.",
    addresses: { categories: ["seo", "authority"], ruleIds: [] },
    active: true,
  },
];
