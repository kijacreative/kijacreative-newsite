import type { AeoQuestion, IndustryId, PageType } from "../core/evidence-kinds";

/**
 * Question generation for the Answer Engine module.
 *
 * Questions come from intent templates per industry, filled only with facts the analysis actually has (the business
 * name, what it sells, where it is). A template whose slot is unknown is skipped, never filled with a guess. The
 * site's own FAQ headings are NOT turned into test questions: that would reward a site for the questions it chose to
 * ask itself. Questions seen in search results (people also ask) can be passed in and are labelled as such.
 *
 * Each question lists topic groups. A group is a set of interchangeable words or phrases, and an answer must touch
 * most groups to count. This is deliberately simple and explainable: it measures whether the site addresses the topic,
 * not whether the answer is true.
 */

export type QuestionIntent = "discover" | "compare" | "howto" | "policy" | "brand" | "local" | "cost" | "trust";

export type QuestionSpec = {
  question: string;
  intent: QuestionIntent;
  basis: AeoQuestion["basis"];
  /** Groups of interchangeable terms. Single words match by prefix, so "ship" matches "shipping". Phrases match as text. */
  topics: string[][];
  /** Page types where a good answer would normally live. Used to break ties and to say what is missing. */
  expects: PageType[];
  /** What to do when the answer is missing or weak. Plain language, no generic filler. */
  improve: string;
};

export type QuestionContext = {
  industry: IndustryId;
  brand: string;
  /** What the business sells or does, as a short noun phrase from the site, for example "western graphic t-shirts". */
  offer?: string;
  /** City or area the business serves, when known. */
  place?: string;
};

type Template = Omit<QuestionSpec, "question" | "basis"> & { q: string };

const T = (q: string, intent: QuestionIntent, topics: string[][], expects: PageType[], improve: string): Template => ({ q, intent, topics, expects, improve });

const COMMON: Template[] = [
  T("Who is {brand}?", "brand", [["about", "story", "founded", "founder", "mission", "started", "family", "team", "owner", "since"]], ["about", "home"], "Add a short plain statement near the top of the About page: who runs the business, when and why it started, and what it stands for."),
  T("How do I contact {brand}?", "brand", [["contact", "email", "phone", "call", "reach", "message", "get in touch"]], ["contact", "home"], "Give the contact page a heading that names how to reach you, with the email, phone or form in the first lines."),
];

const BY_INDUSTRY: Record<IndustryId, Template[]> = {
  ecommerce_apparel: [
    T("Where can I buy {offer}?", "discover", [["buy", "shop", "order", "collection", "store", "browse"]], ["collection", "home", "product"], "Make sure a collection page is titled and headed for what it sells, with a one or two sentence description a visitor or an assistant can quote."),
    T("What size should I order and how does {offer} fit?", "howto", [["size", "sizing", "fit", "chart", "measure", "runs"]], ["product", "faq", "policy"], "Add a size and fit section with a chart and one sentence on how the product fits, on the product page and in a help page."),
    T("How do I care for and wash {offer}?", "howto", [["wash", "care", "laundry", "shrink", "dry", "inside out", "cold"]], ["product", "faq", "article"], "Add care instructions on each product page and a short care guide that answers washing and shrinking directly."),
    T("What is {brand}'s return and exchange policy?", "policy", [["return", "refund", "exchange"]], ["policy", "faq"], "Publish the return policy under a heading that says 'Returns' and state the window and the steps in the first two sentences."),
    T("How long does shipping take from {brand}?", "policy", [["ship", "shipping", "delivery"], ["day", "days", "week", "weeks", "business", "arrive", "estimate", "transit"]], ["policy", "faq"], "State shipping times as numbers of days under a heading that says 'Shipping', separated by destination if they differ."),
    T("How much does shipping cost at {brand}?", "cost", [["ship", "shipping"], ["free", "cost", "rate", "flat", "over", "threshold", "price"]], ["policy", "faq"], "State the shipping cost and any free shipping threshold in a sentence a visitor can find without opening the cart."),
    T("Are {brand} designs original?", "brand", [["original", "design", "designed", "illustrat", "artist", "exclusive", "hand", "drawn", "made"]], ["about", "product", "home"], "Say where the designs come from and who makes them, in the About page and on product pages. This is the main thing that sets an independent brand apart."),
    T("What are {offer} made from?", "howto", [["cotton", "blend", "fabric", "material", "ounce", "oz", "polyester", "ring-spun", "weight"]], ["product", "faq"], "List the fabric and weight on every product page in a fixed place, not only in the photos."),
    T("What are the best {offer} brands?", "compare", [["best", "top", "guide", "brands", "compare", "choose", "favorite", "vs"]], ["article", "collection"], "A buying guide that explains how to choose, and names what sets your product apart, gives assistants something fair to quote."),
  ],
  restaurants_hospitality: [
    T("What are the hours at {brand}?", "local", [["hour", "open", "opening", "monday", "daily", "closed", "sunday"]], ["contact", "home"], "Put opening hours in plain text on the home and contact pages, not only in an image or a map embed."),
    T("Does {brand} take reservations?", "howto", [["reserv", "book", "table", "opentable", "resy", "walk-in"]], ["home", "contact", "faq"], "State how to book a table, with the link or number, under a heading that says 'Reservations'."),
    T("What is on the menu at {brand}?", "discover", [["menu", "appetizer", "entree", "dinner", "lunch", "brunch", "drink", "dessert"]], ["home", "other"], "Publish the menu as text on a page of its own, not only as a PDF or an image."),
    T("Where is {brand} located and where can I park?", "local", [["address", "located", "park", "parking", "directions", "street", "find us"]], ["contact", "home"], "Give the address, a one line direction and parking details in text on the contact page."),
    T("Does {brand} offer vegetarian, vegan or gluten-free options?", "howto", [["vegetarian", "vegan", "gluten", "allergen", "dietary", "allergy"]], ["faq", "home", "other"], "Say which dishes meet common dietary needs and how allergens are handled."),
    T("Does {brand} offer takeout or delivery?", "howto", [["takeout", "take-out", "delivery", "pickup", "pick-up", "order online", "to go"]], ["home", "faq"], "State how to order takeout or delivery and from whom."),
    T("Does {brand} offer catering or private events?", "howto", [["cater", "private", "event", "party", "group", "banquet"]], ["home", "contact", "faq"], "Add a catering and events section with capacity, what is included and how to enquire."),
    T("What are the best {offer} in {place}?", "discover", [["best", "top", "favorite", "popular", "award", "known for"]], ["home", "about", "article"], "Say plainly what you are known for and cite specifics, such as dishes, awards or years open."),
  ],
  home_services: [
    T("How much does {offer} cost in {place}?", "cost", [["cost", "price", "pricing", "estimate", "quote", "rate", "starting"]], ["faq", "article", "home"], "Give a realistic price range or the factors that set the price, and say how to get an exact quote."),
    T("Is {brand} licensed and insured?", "trust", [["licens", "insur", "bonded", "certified", "credential"]], ["about", "home", "faq"], "State licence numbers and insurance in the About or home page where visitors can see them."),
    T("What areas does {brand} serve?", "local", [["serve", "service area", "areas", "county", "city", "near", "surrounding"]], ["home", "contact", "about"], "List the cities or counties you serve in text, on a page of its own if it is a long list."),
    T("Does {brand} offer emergency or same-day service?", "howto", [["emergency", "same-day", "same day", "24", "urgent", "after hours", "weekend"]], ["home", "faq"], "State clearly whether emergency service exists, when, and how to reach it."),
    T("How do I get a free estimate from {brand}?", "howto", [["estimate", "quote", "free", "request", "schedule"]], ["home", "contact"], "Make the estimate process a short stated sequence with one clear action."),
    T("What warranty or guarantee does {brand} provide?", "policy", [["warrant", "guarantee", "satisf"]], ["about", "faq", "home"], "State the warranty length and what it covers in one or two sentences."),
    T("How long does a typical {offer} job take?", "howto", [["long", "hours", "days", "timeline", "typical", "duration", "usually"]], ["faq", "article"], "Give typical timeframes for common jobs and what affects them."),
  ],
  professional_services: [
    T("What does {brand} do and who does it help?", "brand", [["help", "serve", "clients", "specialis", "practice", "services", "we do"]], ["home", "about"], "Open the home page with one sentence stating what you do and for whom."),
    T("How much does {offer} cost?", "cost", [["cost", "fee", "fees", "price", "pricing", "rate", "retainer", "hourly", "flat"]], ["faq", "article", "home"], "Describe how you charge, with ranges where you can, so a buyer is not left to guess."),
    T("What credentials and experience does {brand} have?", "trust", [["licens", "credential", "certif", "experience", "years", "bar", "accredit", "degree", "member"]], ["about", "home"], "State qualifications, years in practice and memberships in text on the About page."),
    T("How does the first consultation work?", "howto", [["consult", "first", "meeting", "call", "intake", "discovery"]], ["home", "contact", "faq"], "Describe what happens in the first meeting, how long it takes and what it costs."),
    T("What is the process of working with {brand}?", "howto", [["process", "step", "how it works", "onboard", "timeline", "phases"]], ["home", "about", "faq"], "Lay the process out in numbered steps, each with a heading."),
    T("How do I choose a {offer} provider?", "compare", [["choose", "choosing", "hire", "what to look for", "questions to ask", "guide"]], ["article", "faq"], "A short guide to choosing a provider, written honestly, builds trust and gives assistants something to cite."),
  ],
  fitness_wellness: [
    T("How much do classes or memberships cost at {brand}?", "cost", [["price", "pricing", "membership", "rate", "cost", "package", "pass", "drop-in"]], ["home", "faq", "other"], "Publish prices in text, including drop-in, packs and memberships."),
    T("Is there a free trial or intro offer at {brand}?", "howto", [["trial", "intro", "first", "free", "new client", "new member"]], ["home", "faq"], "State the introductory offer and how to claim it near the top of the page."),
    T("What classes does {brand} offer and what is the schedule?", "discover", [["class", "schedule", "timetable", "session", "calendar"]], ["home", "other"], "Publish the class list and schedule as text, not only as an embedded widget."),
    T("Is {brand} suitable for beginners?", "howto", [["beginner", "new to", "first-time", "first time", "all levels", "no experience"]], ["faq", "home"], "Say who the classes suit and what a beginner should expect."),
    T("What should I bring or wear to my first class at {brand}?", "howto", [["bring", "wear", "first class", "what to", "arrive", "equipment"]], ["faq", "home"], "Add a first visit section that says what to bring, what to wear, when to arrive and what happens in the first session."),
    T("What is the cancellation policy at {brand}?", "policy", [["cancel", "late", "reschedul", "no-show", "policy"]], ["policy", "faq"], "State the cancellation window and any fee in one or two sentences."),
    T("Where is {brand} located and where can I park?", "local", [["address", "located", "park", "parking", "directions", "find us"]], ["contact", "home"], "Give the address and parking details in text on the contact page, with one line of directions."),
  ],
  medical_dental: [
    T("Is {brand} accepting new patients?", "howto", [["new patient", "accepting", "welcome", "appointment", "register"]], ["home", "contact", "faq"], "State whether new patients are accepted and how to register."),
    T("Which insurance does {brand} accept?", "policy", [["insurance", "accept", "plan", "medicaid", "medicare", "coverage", "in-network"]], ["faq", "policy", "home"], "List accepted insurers in text and say what to do if yours is not listed."),
    T("How do I book an appointment at {brand}?", "howto", [["book", "appointment", "schedule", "online", "call", "request"]], ["home", "contact"], "Give one clear booking route with the phone number and the online link."),
    T("What services and treatments does {brand} provide?", "discover", [["service", "treatment", "procedure", "care", "specialt"]], ["home", "about", "other"], "List each service with a short plain description, one page or section per service."),
    T("What are the qualifications of the practitioners at {brand}?", "trust", [["dr", "doctor", "dentist", "licens", "board", "certified", "education", "trained", "graduat"]], ["about", "home"], "Name each practitioner with qualifications and years in practice."),
    T("What should I expect at my first visit to {brand}?", "howto", [["first visit", "expect", "new patient", "forms", "arrive", "bring"]], ["faq", "home"], "Describe the first visit step by step, including forms and what to bring."),
  ],
  automotive: [
    T("How much does {offer} cost?", "cost", [["cost", "price", "pricing", "estimate", "quote", "rate", "starting", "from"]], ["faq", "home", "other"], "Give price ranges or starting prices for the common jobs, and say how to get a quote."),
    T("What makes and models does {brand} work on?", "discover", [["make", "brand", "vehicle", "models", "all makes", "import", "domestic", "fleet"]], ["home", "about", "faq"], "List the makes and vehicle types you handle in text, so a driver knows before calling whether you can help."),
    T("Can I book a service appointment with {brand} online?", "howto", [["book", "appointment", "schedule", "online", "request"]], ["home", "contact"], "Offer a simple booking route and say how long a response takes."),
    T("What warranty does {brand} offer on repairs?", "policy", [["warrant", "guarantee", "months", "miles"]], ["faq", "about", "home"], "State the warranty on parts and labour in a sentence."),
    T("Where is {brand} located and what are its hours?", "local", [["address", "located", "hours", "open", "directions"]], ["contact", "home"], "Give the address and the opening hours in plain text on the contact page, not only in an image or a map embed."),
  ],
  retail: [
    T("What does {brand} sell and where is it located?", "brand", [["shop", "store", "sell", "products", "located", "address", "visit"]], ["home", "about", "contact"], "State what you sell and where you are on the home page."),
    T("What are the store hours at {brand}?", "local", [["hour", "open", "opening", "closed", "daily"]], ["contact", "home"], "Put opening hours in plain text on the home and contact pages."),
    T("Does {brand} offer in-store pickup or delivery?", "howto", [["pickup", "pick-up", "delivery", "ship", "curbside", "in-store"]], ["faq", "policy", "home"], "State the pickup and delivery options and any cost."),
    T("What is {brand}'s return policy?", "policy", [["return", "refund", "exchange"]], ["policy", "faq"], "Publish the return policy under a clear heading with the window and the steps."),
    T("Where can I find {offer} near {place}?", "discover", [["buy", "shop", "find", "stock", "collection", "available"]], ["collection", "home"], "Make the range, and where to buy it, clear on collection pages."),
  ],
  manufacturing: [
    T("What does {brand} manufacture?", "brand", [["manufactur", "produce", "capabilit", "fabricat", "machin", "products"]], ["home", "about", "other"], "State what you make and your core capabilities in the first screen of the home page."),
    T("What certifications does {brand} hold?", "trust", [["iso", "certif", "as9100", "itar", "quality", "accredit", "compliance"]], ["about", "home", "other"], "List certifications by name and number in text, with the scope of each."),
    T("What are the minimum order quantities and lead times at {brand}?", "howto", [["minimum", "moq", "lead time", "quantity", "turnaround", "prototype"]], ["faq", "other", "contact"], "State typical minimums and lead times, or what they depend on."),
    T("How do I request a quote from {brand}?", "howto", [["quote", "rfq", "request", "estimate", "drawings", "submit"]], ["contact", "home"], "Describe how to request a quote, what files to send and how long a response takes."),
    T("What materials and tolerances can {brand} work with?", "discover", [["material", "tolerance", "steel", "aluminum", "alloy", "grade", "plastic"]], ["other", "about", "faq"], "List materials and the tolerances you hold, in a table where possible."),
    T("What industries does {brand} serve?", "discover", [["industr", "aerospace", "medical", "automotive", "energy", "sector", "customers"]], ["home", "about", "other"], "Name the industries you serve, with an example for each."),
  ],
  nonprofit: [
    T("What is the mission of {brand}?", "brand", [["mission", "purpose", "we exist", "vision", "work to", "believe"]], ["about", "home"], "State the mission in one sentence at the top of the About page."),
    T("How do I donate to {brand}?", "howto", [["donat", "give", "gift", "support", "contribute"]], ["home", "contact", "other"], "Make giving a single clear action, and say what the options are."),
    T("Is a donation to {brand} tax-deductible?", "policy", [["tax", "deductible", "501", "ein"]], ["faq", "about", "other"], "State the legal status, the tax identification number and whether gifts are deductible."),
    T("How is a donation to {brand} used?", "trust", [["impact", "fund", "percent", "program", "annual report", "financ", "transparen", "spent"]], ["about", "other", "article"], "Show where money goes, with figures and a link to the annual report."),
    T("How can I volunteer with {brand}?", "howto", [["volunteer", "get involved", "join", "sign up"]], ["home", "contact", "other"], "Describe each volunteer role, the time it takes and how to apply, under a heading that says Volunteer."),
    T("Who does {brand} serve?", "brand", [["serve", "help", "support", "families", "community", "people"]], ["about", "home"], "Say who benefits and where, with a specific example."),
  ],
  personal_brand: [
    T("Who is {brand} and what do they do?", "brand", [["about", "i am", "my story", "helps", "coach", "author", "speaker", "founder"]], ["about", "home"], "State in the first lines who you are, who you help and how."),
    T("How can I work with {brand}?", "howto", [["work with", "hire", "book", "coaching", "consult", "speak", "apply"]], ["home", "contact", "other"], "List the ways to work together, each with a heading and a next step."),
    T("What does it cost to work with {brand}?", "cost", [["cost", "price", "pricing", "fee", "rate", "invest", "package"]], ["faq", "home", "other"], "Give a price or a range, or say honestly what it depends on."),
    T("What results or testimonials does {brand} have?", "trust", [["testimonial", "results", "client", "review", "case study", "story", "transformation"]], ["home", "about", "other"], "Show named results or testimonials, with specifics."),
    T("Does {brand} offer speaking or workshops?", "howto", [["speak", "workshop", "keynote", "event", "talk"]], ["home", "other", "contact"], "Add a speaking page with topics, formats and how to enquire."),
    T("What is {brand}'s approach or method?", "brand", [["approach", "method", "philosophy", "framework", "process", "principle"]], ["about", "home", "article"], "Name the approach and explain it in a short passage with a heading."),
  ],
  b2b: [
    T("What does {brand} do and who is it for?", "brand", [["platform", "solution", "software", "service", "for teams", "customers", "built for", "helps"]], ["home", "about"], "State what the product or service does and who it is for in the opening lines."),
    T("How much does {offer} cost?", "cost", [["price", "pricing", "plan", "quote", "cost", "tier", "per"]], ["other", "faq", "home"], "Publish pricing or the inputs that set it, and how to get a quote."),
    T("How does {brand} compare to alternatives?", "compare", [["compare", "alternative", "versus", "vs", "competitor", "why", "different"]], ["article", "other"], "A fair comparison page that says where you fit, and where you do not, is what buyers and assistants look for."),
    T("What integrations and requirements does {brand} support?", "howto", [["integrat", "api", "compatible", "connect", "require", "support"]], ["other", "faq"], "List each integration and the technical requirements in text on a page of its own, not only in a logo grid."),
    T("Is {brand} secure and compliant?", "trust", [["secur", "complian", "soc", "gdpr", "hipaa", "privacy", "iso"]], ["policy", "other", "about"], "Describe security and compliance in plain text, naming standards and dates."),
    T("Can I see case studies or customer results from {brand}?", "trust", [["case study", "customer", "result", "success", "roi", "testimonial"]], ["article", "other", "home"], "Publish case studies with named customers and measured results."),
    T("How do I book a demo of {brand}?", "howto", [["demo", "trial", "book", "schedule", "contact sales"]], ["home", "contact"], "Make the demo route one clear action and say what happens next."),
  ],
  general: [
    T("What does {brand} offer?", "discover", [["offer", "services", "products", "we provide", "what we do", "solutions"]], ["home", "about", "other"], "State what you offer in the first lines of the home page."),
    T("How much does {offer} cost?", "cost", [["cost", "price", "pricing", "rate", "fee", "quote", "starting"]], ["faq", "home", "other"], "Give a price or a range, or say honestly what it depends on."),
    T("How do I get started with {brand}?", "howto", [["get started", "start", "begin", "next step", "book", "order", "contact"]], ["home", "contact"], "Make the first step one clear action, named in a heading, and say what happens after it."),
    T("Where is {brand} located?", "local", [["located", "address", "based", "find us", "directions", "visit"]], ["contact", "home", "about"], "State where the business is, with the street address or the area it serves, in text on the contact page and the home page."),
  ],
};

const INTENT_ORDER: QuestionIntent[] = ["discover", "cost", "policy", "howto", "trust", "compare", "local", "brand"];

function fill(t: string, ctx: QuestionContext): string | null {
  let skip = false;
  const out = t.replace(/\{(brand|offer|place)\}/g, (_m, k: "brand" | "offer" | "place") => {
    const v = (ctx[k] ?? "").trim();
    if (!v) skip = true;
    return v;
  });
  return skip ? null : out.replace(/\s+/g, " ").trim();
}

export type GenerateOptions = { max?: number; peopleAlsoAsk?: string[] };

/** Deterministic: the same context always gives the same questions in the same order. */
export function generateQuestions(ctx: QuestionContext, opts: GenerateOptions = {}): QuestionSpec[] {
  const max = Math.max(1, Math.min(opts.max ?? 14, 40));
  const templates = [...(BY_INDUSTRY[ctx.industry] ?? BY_INDUSTRY.general), ...COMMON];
  const seen = new Set<string>();
  const out: QuestionSpec[] = [];
  for (const t of templates) {
    const question = fill(t.q, ctx);
    if (!question) continue;
    const k = question.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ question, intent: t.intent, basis: "intent_template", topics: t.topics, expects: t.expects, improve: t.improve });
  }
  // Highest-value intents first, template order preserved inside an intent.
  const ranked = out.map((q, i) => ({ q, i })).sort((a, b) => INTENT_ORDER.indexOf(a.q.intent) - INTENT_ORDER.indexOf(b.q.intent) || a.i - b.i).map((x) => x.q);
  const picked = ranked.slice(0, max);
  for (const raw of opts.peopleAlsoAsk ?? []) {
    const question = raw.replace(/\s+/g, " ").trim().slice(0, 200);
    if (question.length < 8 || !/\?$/.test(question) || seen.has(question.toLowerCase()) || picked.length >= max + 6) continue;
    seen.add(question.toLowerCase());
    // The topic groups come from the question's own content words, so this is a weaker test than a template.
    const words = [...new Set(question.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/).filter((w) => w.length >= 4 && !QUESTION_STOP.has(w)))].slice(0, 4);
    if (words.length < 2) continue;
    picked.push({ question, intent: "howto", basis: "people_also_ask", topics: words.map((w) => [w]), expects: ["faq", "article", "home"], improve: "Answer this question directly under a heading that uses the same words, in the first two sentences." });
  }
  return picked;
}

const QUESTION_STOP = new Set(["what", "when", "where", "which", "does", "should", "would", "could", "about", "with", "from", "have", "that", "this", "your", "there", "their", "much", "many", "best", "good", "make", "makes"]);
