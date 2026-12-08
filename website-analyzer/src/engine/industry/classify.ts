import type { ClassificationSignal, IndustryClassification, IndustryId, PageSignals } from "../core/evidence-kinds";
import type { LlmProvider, ProviderContext } from "../providers/types";

/**
 * Industry classification.
 *
 * Deterministic first: a weighted tally of structured data types, vocabulary found in the places a
 * business describes itself (title, headings, navigation, URL paths), and commerce signals. Every
 * point of the tally is recorded as evidence, so the report can say WHY. An operator can correct it
 * and the correction is kept with who and when. A language model may refine an uncertain result, but
 * only by choosing among the rubric's candidates, only from quoted untrusted data, and never with any
 * influence over a score.
 */

export const INDUSTRY_LABELS: Record<IndustryId, string> = {
  restaurants_hospitality: "Restaurants and hospitality",
  ecommerce_apparel: "Ecommerce and apparel",
  fitness_wellness: "Fitness, Pilates and wellness",
  professional_services: "Professional services",
  home_services: "Home services and contractors",
  automotive: "Automotive and vehicle rentals",
  medical_dental: "Medical and dental",
  retail: "Retail",
  manufacturing: "Manufacturing and engineering",
  nonprofit: "Nonprofits",
  personal_brand: "Personal brands and coaching",
  b2b: "B2B and software",
  general: "General business",
};

type Term = readonly [RegExp, number, string];
const t = (src: string, weight: number, label = src): Term => [new RegExp(`\\b(?:${src})`, "i"), weight, label];

const LEXICON: Record<Exclude<IndustryId, "general">, Term[]> = {
  restaurants_hospitality: [
    t("menus?\\b", 3, "menu"), t("reservations?\\b", 3, "reservations"), t("order online", 2), t("restaurant", 4), t("caf[e\\xe9]\\b|coffee shop|coffee house", 3, "cafe"),
    t("bar (?:&|and) grill|taproom|brewery|gastropub", 3, "bar or brewery"), t("catering", 2), t("brunch|happy hour", 2), t("hotel|lodging|bed (?:&|and) breakfast|inn\\b", 3, "lodging"),
    t("book a (?:room|table)", 3), t("bakery|pizzeria|taqueria|steakhouse|bistro|diner", 3, "eatery"), t("chef", 1),
  ],
  ecommerce_apparel: [
    t("apparel", 4), t("clothing", 4), t("t-?shirts?\\b|tees?\\b", 4, "tees"), t("hoodies?|sweatshirts?", 3, "hoodies"), t("graphic tees?", 4), t("boutique", 2), t("fashion", 3),
    t("size (?:guide|chart)", 3, "size guide"), t("hats?\\b|caps?\\b|beanies", 2, "headwear"), t("jackets?|outerwear", 2), t("dresses|skirts|blouses", 3), t("new arrivals", 2),
    t("shop (?:men|women|mens|womens|kids)", 2), t("streetwear|western wear|workwear|activewear|athleisure", 3, "apparel style"), t("jeans|denim", 2), t("collection", 1),
  ],
  fitness_wellness: [
    t("gym\\b", 3), t("fitness", 4), t("pilates", 5), t("yoga", 5), t("personal training|personal trainer", 4), t("class schedule", 4), t("group classes?", 3), t("wellness", 2),
    t("spa\\b|massage", 3), t("crossfit|barre|boot ?camp", 5), t("membership", 2), t("free trial class|intro offer|first class", 3), t("meditation|sound bath", 3),
  ],
  professional_services: [
    t("attorneys?|law firm|lawyers?", 5, "legal"), t("legal", 2), t("accounting|cpa\\b|bookkeeping", 5, "accounting"), t("tax (?:preparation|services)", 4),
    t("consulting|consultancy", 3), t("financial advis|wealth management|financial planning", 5, "financial advice"), t("real estate agent|realtor|brokerage", 4, "real estate"),
    t("insurance agency", 4), t("architect", 3), t("(?:free|initial|schedule a) consultation", 3), t("practice areas", 4),
  ],
  home_services: [
    t("plumb", 5), t("electrician|electrical contractor", 5), t("hvac|heating (?:&|and) cooling|air conditioning", 5, "hvac"), t("roofing|roofer", 5), t("landscap|lawn care|lawn service", 4),
    t("pest control|exterminat", 5), t("pressure washing|power washing", 4), t("remodel", 3), t("general contractor|contractor", 4), t("handyman", 5), t("cleaning service|maid service|house cleaning", 3),
    t("(?:free )?estimates?\\b", 3), t("service area", 3), t("licensed (?:and|&) insured", 3), t("emergency service", 3), t("garage door|fencing|concrete|flooring|gutters?", 3, "trades"),
  ],
  automotive: [
    t("auto repair|auto service|automotive repair", 5), t("car dealership|dealership", 5), t("used cars?|pre-owned|new cars?", 4), t("oil change", 4), t("collision (?:repair|center)|body shop", 4),
    t("tires?\\b", 3), t("car rental|vehicle rental|rent a (?:car|truck|van)|exotic rentals?", 5, "rentals"), t("detailing", 4), t("towing", 4), t("test drive", 3), t("mechanic", 4),
  ],
  medical_dental: [
    t("dentist|dental|orthodont", 5, "dental"), t("family medicine|primary care|urgent care", 5), t("clinic", 2), t("physician|doctor|md\\b", 3), t("new patients?|accepting new patients", 4),
    t("patient portal", 4), t("chiropract", 5), t("dermatolog", 5), t("physical therapy", 5), t("pediatric", 3), t("optometr|eye care|eye exam", 5), t("insurance accepted", 2), t("med ?spa", 3), t("veterinar", 3),
  ],
  retail: [
    t("our store|visit (?:our|us in) store|store hours|in-store", 3, "physical store"), t("gift shop", 3), t("furniture store", 4), t("jewel(?:ry|ers)", 2), t("pet store|pet supplies", 4),
    t("hardware store", 4), t("bookstore|book shop", 4), t("grocery", 3), t("free pickup|curbside|store pickup", 2), t("retail", 3), t("shop online|shop now|shop all", 1),
  ],
  manufacturing: [
    t("manufactur", 5), t("custom fabrication|metal fabrication", 5), t("cnc\\b", 5), t("machining|machine shop", 5), t("engineering", 2), t("industrial", 3), t("oem\\b", 4), t("request a quote|get a quote", 3),
    t("iso 9001|as9100", 5), t("capabilities", 2), t("injection molding", 5), t("spec sheets?|data ?sheets?", 3),
  ],
  nonprofit: [
    t("donate|make a gift|ways to give", 5), t("501\\(c\\)\\(3\\)", 5), t("non-?profit", 5), t("volunteer", 4), t("our mission", 3), t("get involved", 3), t("foundation", 3), t("charity", 4), t("annual report", 2),
  ],
  personal_brand: [
    t("my story|about me|my name is", 3), t("book me|hire me|work with me", 4), t("speaker|keynote", 3), t("coach(?:ing)?\\b", 4), t("my podcast|the podcast", 3), t("author\\b", 3), t("i help", 3), t("mentor", 3),
  ],
  b2b: [
    t("(?:request|book) a demo", 5), t("saas\\b", 4), t("enterprise", 3), t("case studies", 3), t("integrations", 3), t("\\bapi\\b", 2), t("for teams", 3), t("trusted by", 2), t("whitepapers?", 3),
    t("contact sales", 5), t("b2b", 5), t("software", 2),
  ],
};

const SCHEMA_TYPES: Array<[RegExp, IndustryId]> = [
  [/^(Restaurant|FoodEstablishment|CafeOrCoffeeShop|BarOrPub|Bakery|Hotel|LodgingBusiness|Brewery)$/, "restaurants_hospitality"],
  [/^(ClothingStore|ShoeStore)$/, "ecommerce_apparel"],
  [/^(Store|DepartmentStore|BookStore|GroceryStore|HardwareStore|PetStore|JewelryStore|FurnitureStore|GiftShop)$/, "retail"],
  [/^(HealthClub|ExerciseGym|SportsActivityLocation|DaySpa|BeautySalon|HealthAndBeautyBusiness)$/, "fitness_wellness"],
  [/^(LegalService|Attorney|AccountingService|FinancialService|InsuranceAgency|RealEstateAgent|ProfessionalService|Notary)$/, "professional_services"],
  [/^(HomeAndConstructionBusiness|Plumber|Electrician|RoofingContractor|HVACBusiness|GeneralContractor|HousePainter|Locksmith|MovingCompany)$/, "home_services"],
  [/^(AutomotiveBusiness|AutoDealer|AutoRepair|AutoRental|AutoBodyShop|CarWash|GasStation|MotorcycleDealer)$/, "automotive"],
  [/^(MedicalBusiness|Dentist|Physician|MedicalClinic|Hospital|Optician|Pharmacy|VeterinaryCare|MedicalOrganization)$/, "medical_dental"],
  [/^(NGO|Nonprofit)$/, "nonprofit"],
  [/^(ManufacturingBusiness)$/, "manufacturing"],
  [/^(SoftwareApplication|WebApplication|SaaS)$/, "b2b"],
];

/**
 * Domain names run words together (acmeplumbing.com), so word-boundary vocabulary cannot read them.
 * These curated stems are specific enough to match inside a run-together label without the false
 * positives a loose match would cause (for example "inn" inside "pinnacle"). Modest weight: a hint, not proof.
 */
const DOMAIN_STEMS: Array<[RegExp, IndustryId]> = [
  [/plumb|roofing|roofers?\b|hvac|electrician|landscap|handyman|pestcontrol|remodel|contractors?\b|pressurewash|garagedoor/, "home_services"],
  [/dental|dentist|orthodont|chiropract|dermatolog|urgentcare|physicaltherapy|optometr/, "medical_dental"],
  [/pilates|yoga|fitness|crossfit|wellness|barre/, "fitness_wellness"],
  [/lawfirm|lawyers?\b|attorney|accounting|\bcpa\b|realty|realtor|insurance|financialadvis/, "professional_services"],
  [/autorepair|autobody|autosales|towing|detailing|carrental|exoticrental|tireshop/, "automotive"],
  [/bakery|pizza|taqueria|bistro|steakhouse|restaurant|brewery|brewing|taproom|tavern|diner/, "restaurants_hospitality"],
  [/apparel|clothing|graphictee|tees\b|outfitters|streetwear|threads\b/, "ecommerce_apparel"],
  [/foundation|charity|ministries/, "nonprofit"],
  [/manufacturing|machining|fabrication|cncshop/, "manufacturing"],
  [/saas|software/, "b2b"],
];

const FIELD_WEIGHT = { title: 3, h1: 3, meta: 2, nav: 2, path: 2, h2: 1, text: 1 } as const;
const COMMERCE_APPAREL_MIN = 4;

type Haystack = Record<keyof typeof FIELD_WEIGHT, string>;

function buildHaystack(pages: PageSignals[]): Haystack {
  const home = pages.find((p) => p.pageType === "home") ?? pages[0];
  const join = (xs: Array<string | undefined>) => xs.filter(Boolean).join(" | ").toLowerCase();
  const navTexts = (home?.links.internal ?? []).slice(0, 60).map((l) => l.text);
  const paths = pages.flatMap((p) => {
    try {
      return [decodeURIComponent(new URL(p.finalUrl).pathname).replace(/[-_/]+/g, " ")];
    } catch {
      return [];
    }
  });
  return {
    title: join(pages.map((p) => p.title)),
    h1: join(pages.flatMap((p) => p.h1s)),
    meta: join(pages.map((p) => p.metaDescription)),
    nav: join(navTexts),
    path: join(paths),
    h2: join(pages.flatMap((p) => p.h2s.slice(0, 12))),
    text: join(pages.map((p) => p.textSample)),
  };
}

export type ClassifyInput = { pages: PageSignals[]; domain: string };

export function classifyIndustry({ pages, domain }: ClassifyInput): IndustryClassification {
  const ok = pages.filter((p) => p.status >= 200 && p.status < 300);
  const scores = new Map<IndustryId, number>();
  const evidence: ClassificationSignal[] = [];
  const add = (industry: IndustryId, weight: number, signal: string, detail: string, url?: string) => {
    scores.set(industry, (scores.get(industry) ?? 0) + weight);
    evidence.push({ signal, detail, url, weight });
  };

  if (!ok.length) {
    return { industry: "general", confidence: 0, candidates: [], evidence: [{ signal: "no_pages", detail: "No page could be read, so the business type was not inferred.", weight: 0 }], method: "rules", businessModel: "unknown" };
  }

  // 1. Structured data is the strongest, least ambiguous signal.
  for (const p of ok) {
    for (const item of p.structuredData.items) {
      for (const type of item.type) {
        for (const [re, industry] of SCHEMA_TYPES) if (re.test(type)) add(industry, 6, "schema_type", `Structured data declares a ${type}`, p.url);
      }
    }
  }

  // 2. Vocabulary, weighted by where the business says it.
  const hay = buildHaystack(ok);
  const apparelTermHits = new Set<string>();
  for (const [industry, terms] of Object.entries(LEXICON) as Array<[Exclude<IndustryId, "general">, Term[]]>) {
    for (const [re, weight, label] of terms) {
      let termTotal = 0;
      const where: string[] = [];
      for (const field of Object.keys(FIELD_WEIGHT) as Array<keyof typeof FIELD_WEIGHT>) {
        if (re.test(hay[field])) {
          termTotal += weight * FIELD_WEIGHT[field];
          where.push(field);
        }
      }
      if (!termTotal) continue;
      const capped = Math.min(termTotal, 6 * weight);
      if (industry === "ecommerce_apparel") apparelTermHits.add(label);
      add(industry, capped / 3, "vocabulary", `"${label}" appears in ${where.join(", ")}`);
    }
  }

  // 2b. The domain name itself, read against curated stems.
  const label = domain.split(".")[0].toLowerCase().replace(/[-_]+/g, "");
  for (const [re, industry] of DOMAIN_STEMS) {
    const m = re.exec(label);
    if (m) add(industry, 3, "domain_name", `The domain name contains "${m[0]}"`);
  }

  // 3. Commerce signals decide between ecommerce/apparel and retail rather than adding a topic of their own.
  const commercePages = ok.filter((p) => p.commerce.addToCartControls > 0 || p.commerce.productGridItems > 2 || p.structuredData.items.some((i) => i.type.includes("Product")));
  const isCommerce = commercePages.length > 0 || ok.some((p) => p.pageType === "cart" || p.pageType === "checkout");
  const apparelScore = scores.get("ecommerce_apparel") ?? 0;
  if (isCommerce) {
    if (apparelScore >= COMMERCE_APPAREL_MIN || apparelTermHits.size >= 2) add("ecommerce_apparel", 8, "commerce", `${commercePages.length} page(s) sell products online and the vocabulary is apparel`, commercePages[0]?.url);
    else add("retail", 6, "commerce", `${commercePages.length} page(s) sell products online`, commercePages[0]?.url);
  }

  // 4. Physical presence is only a tie-breaker among local industries.
  const physical = ok.some((p) => p.contact.mapEmbed || !!p.contact.addressText) && ok.some((p) => !!p.contact.hoursText || p.contact.tel.length > 0);
  const LOCAL: IndustryId[] = ["restaurants_hospitality", "retail", "medical_dental", "home_services", "fitness_wellness", "automotive", "professional_services"];
  if (physical) for (const i of LOCAL) if ((scores.get(i) ?? 0) > 0) add(i, 1, "local_presence", "Address, hours or phone and a map suggest a local business");

  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const [top, second] = ranked;
  const topScore = top?.[1] ?? 0;
  const secondScore = second?.[1] ?? 0;
  // Confidence rewards both a clear margin and enough absolute evidence.
  const margin = topScore > 0 ? (topScore - secondScore) / topScore : 0;
  const strength = Math.min(topScore / 12, 1);
  const confidence = topScore < 3 ? 0 : Math.round((0.5 * margin + 0.5 * strength) * 100) / 100;
  const industry: IndustryId = top && confidence >= 0.25 ? top[0] : "general";

  const addressText = ok.map((p) => p.contact.addressText).find(Boolean);
  const schemaAddress = ok.flatMap((p) => p.structuredData.items.map((i) => i.address)).find((a) => a?.locality || a?.region);
  const geoMarket = schemaAddress ? { city: schemaAddress.locality, region: schemaAddress.region, country: schemaAddress.country } : parseCityRegion(addressText);

  const hasServiceArea = /service area|we serve|serving\b/i.test(hay.text + " " + hay.h2);
  const onlyDigital = !physical && !isCommerce;
  let businessModel: IndustryClassification["businessModel"] = "unknown";
  // A mailing address and a phone number are normal for any online shop, so they do not make a seller regional. A store people
  // can visit shows opening hours or a map, a location page, or says so ("visit us in store", "store hours", "showroom").
  const visitable =
    ok.some((p) => p.contact.mapEmbed || !!p.contact.hoursText || p.pageType === "location") ||
    /visit (?:our|us) (?:in|at|store|shop|showroom|location)|store hours|in-store|curbside|pick-?up in (?:store|person)|find a store|store locator|showroom|brick[- ]and[- ]mortar/i.test(hay.text);
  if (isCommerce && !(physical && visitable)) businessModel = "national_ecommerce";
  else if (isCommerce && physical) businessModel = "regional";
  else if (physical && ["home_services", "professional_services", "medical_dental", "automotive", "fitness_wellness"].includes(industry) && hasServiceArea) businessModel = "local_service";
  else if (physical) businessModel = ["restaurants_hospitality", "retail", "fitness_wellness", "medical_dental", "automotive"].includes(industry) ? "local_physical" : "local_service";
  else if (onlyDigital && ["b2b", "personal_brand", "professional_services", "nonprofit"].includes(industry)) businessModel = "online_service";

  const used = evidence.filter((e) => e.weight > 0).sort((a, b) => b.weight - a.weight).slice(0, 12);
  return {
    industry,
    confidence,
    candidates: ranked.slice(0, 3).map(([id, score]) => ({ industry: id, score: Math.round(score * 100) / 100 })),
    evidence: industry === "general" ? [{ signal: "inconclusive", detail: "No industry reached enough evidence to be named. Treat the result as a general business and confirm with the operator.", weight: 0 }, ...used] : used,
    method: "rules",
    businessModel,
    geoMarket: geoMarket && (geoMarket.city || geoMarket.region) ? geoMarket : undefined,
  };
}

const STATE = /\b([A-Z][A-Za-z.'\- ]{2,30}),\s*([A-Z]{2})\b\s*\d{0,5}/;
function parseCityRegion(addressText?: string): IndustryClassification["geoMarket"] | undefined {
  if (!addressText) return undefined;
  const m = STATE.exec(addressText);
  return m ? { city: m[1].trim(), region: m[2], country: "US" } : undefined;
}

/** A human correction always wins and is kept with who made it. */
export function applyOperatorCorrection(c: IndustryClassification, fix: { by: string; at: string; industry: IndustryId; note?: string }): IndustryClassification {
  return {
    ...c,
    industry: fix.industry,
    confidence: 1,
    method: "operator",
    operatorCorrection: { by: fix.by, at: fix.at, from: c.operatorCorrection?.from ?? c.industry, note: fix.note },
    evidence: [{ signal: "operator", detail: `Set to "${INDUSTRY_LABELS[fix.industry]}" by an operator${fix.note ? `: ${fix.note}` : ""}`, weight: 0 }, ...c.evidence],
  };
}

/* --------------------------------- optional AI refinement --------------------------------- */

export const CLASSIFY_SYSTEM = [
  "You classify what kind of business a website belongs to, using ONLY the quoted website excerpts supplied as data.",
  "Choose exactly one industry id from the allowed list. Prefer one of the shortlisted candidates unless the excerpts clearly show otherwise.",
  "Answer with JSON only: {\"industry\": string, \"subcategory\": string, \"rationale\": string (max 240 characters, plain language, no marketing words)}.",
  "You never assign scores, ratings or grades.",
].join(" ");

const AI_MIN_CONFIDENCE_TO_SKIP = 0.6;

/**
 * Asks the model to choose when the rules are unsure. The answer is accepted only if it names a valid
 * industry id; the result records both the rule tally and the model's rationale.
 */
export async function refineWithLlm(llm: LlmProvider, ctx: ProviderContext, base: IndustryClassification, pages: PageSignals[]): Promise<IndustryClassification> {
  if (base.method === "operator" || base.confidence >= AI_MIN_CONFIDENCE_TO_SKIP) return base;
  const home = pages.find((p) => p.pageType === "home") ?? pages[0];
  if (!home) return base;
  const excerpt = [home.title, home.metaDescription, ...home.h1s, ...home.h2s.slice(0, 6), home.textSample].filter(Boolean).join("\n").slice(0, 3000);
  const allowed = Object.keys(INDUSTRY_LABELS) as IndustryId[];
  const res = await llm.complete(
    {
      system: CLASSIFY_SYSTEM,
      untrusted: [{ label: "website_excerpt", text: excerpt }],
      task: `Allowed industry ids: ${allowed.join(", ")}. Rule-based shortlist: ${base.candidates.map((c) => c.industry).join(", ") || "none"}.`,
      schema: { type: "object", required: ["industry", "subcategory", "rationale"], properties: { industry: { type: "string", enum: allowed }, subcategory: { type: "string" }, rationale: { type: "string" } } },
      maxOutputTokens: 300,
    },
    ctx,
  );
  if (res.status !== "ok") return base;
  const j = res.data.json as { industry?: string; subcategory?: string; rationale?: string } | undefined;
  if (!j || !allowed.includes(j.industry as IndustryId)) return base;
  const industry = j.industry as IndustryId;
  const agrees = base.candidates.some((c) => c.industry === industry);
  return {
    ...base,
    industry,
    subcategory: j.subcategory?.slice(0, 80),
    method: "rules+ai",
    // The model never raises confidence above what the evidence supports; agreement with the tally earns a modest lift.
    confidence: Math.min(0.75, Math.max(base.confidence, agrees ? base.confidence + 0.25 : 0.4)),
    evidence: [{ signal: "model_rationale", detail: (j.rationale ?? "").slice(0, 240), weight: 0 }, ...base.evidence],
  };
}
