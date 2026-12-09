/**
 * SEO rules: on-page readiness across the crawled pages, plus observed search visibility.
 *
 * Structured data is scored for correctness ONLY here (seo.schema.validity). Other categories may
 * read structured data for their own signals but must not re-score its validity.
 */
import { EK, type JsonLdItem, type PageSignals, type PageType, type SerpObservation } from "../core/evidence-kinds";
import { band, linear, pct, plural } from "../scoring/helpers";
import type { RuleContext, RuleDef } from "../scoring/types";
import {
  aggregatePageScores,
  brandNeedles,
  buildNotApplicable,
  buildScored,
  buildUnavailable,
  bump,
  groupPagesByKey,
  hostOf,
  interpolate,
  normaliseTextKey,
  pageSetFor,
  pathOf,
  positionCredit,
  queryMentionsBrand,
  resolveUrl,
  roundTo,
  topCounts,
  uniqueSorted,
  urlKey,
  type PageAggregate,
  type PageEv,
} from "./shared";

const titleLen = (p: PageSignals) => (p.titleLength > 0 ? p.titleLength : (p.title?.trim().length ?? 0));
const metaLen = (p: PageSignals) => (p.metaDescriptionLength > 0 ? p.metaDescriptionLength : (p.metaDescription?.trim().length ?? 0));
const share = (agg: PageAggregate) => roundTo(agg.passing / agg.items.length);
const ofPages = (agg: PageAggregate) => `${agg.passing} of ${plural(agg.items.length, "page")}`;

/* ============================ on-page rules ============================ */

const titleLength: RuleDef = {
  id: "seo.title.length",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "Pages have a title of a sensible length",
  weight: 3,
  impact: "major",
  signalFamily: "seo:title-length",
  methodology:
    "Checked on every crawled page that can appear in search (utility pages such as cart, checkout and search, and pages marked noindex, are left out). A missing title scores 0. A title of 30 to 65 characters scores 1; the score falls linearly to 0 at 5 characters or fewer and at 100 characters or more, so the check is tolerant of small deviations. The rule score is the average page score. Search results usually show about 50 to 60 characters before shortening, and Google may rewrite titles, so this is a readiness check and not a promise about what is displayed.",
  source: "Google Search Central: Influence your title links in search results (the 30 to 65 character band is a Kija heuristic)",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "indexable");
    if (!set.ok) return set.outcome;
    const agg = aggregatePageScores(set.pages, (p) => {
      const n = titleLen(p);
      if (n === 0) return { score: 0, note: "missing" };
      return { score: band(n, 5, 30, 65, 100), note: n < 30 ? "short" : n > 65 ? "long" : "ok" };
    });
    if (!agg) return buildUnavailable("No pages could be assessed for titles.");
    const missing = agg.items.filter((i) => i.note === "missing").length;
    const short = agg.failing.filter((i) => i.note === "short").length;
    const long = agg.failing.filter((i) => i.note === "long");
    const longest = long.map((i) => ({ n: titleLen(i.ev.payload), url: i.ev.payload.url })).sort((a, b) => b.n - a.n)[0];
    const parts: string[] = [];
    if (missing) parts.push(`${plural(missing, "page")} ${missing === 1 ? "has" : "have"} no title`);
    if (short) parts.push(`${plural(short, "title")} ${short === 1 ? "is" : "are"} under 30 characters`);
    if (long.length) parts.push(`${plural(long.length, "title")} ${long.length === 1 ? "is" : "are"} over 65 characters (longest is ${longest.n} on ${pathOf(longest.url)}; most results show about 60)`);
    return buildScored({
      score: agg.mean,
      measured: share(agg),
      label: `${ofPages(agg)} have a title of about 30 to 65 characters${parts.length ? `; ${parts.join("; ")}` : ""}.`,
      evidence: agg.items.map((i) => i.ev),
      urls: agg.urls,
    });
  },
  recommend: (o) =>
    `Write a distinct title of 30 to 65 characters for each affected page${o.affectedUrls.length ? ", starting with any page that has no title" : ""}, leading with what the page is about and ending with the brand name.`,
};

const titleUnique: RuleDef = {
  id: "seo.title.unique",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "Page titles are unique across the site",
  weight: 2,
  impact: "moderate",
  signalFamily: "seo:title-unique",
  methodology:
    "Titles are compared across crawled pages that can appear in search after trimming and ignoring case and repeated spaces. Every page that shares its exact title with another page counts as a duplicate. The score is the share of titled pages with a unique title. At least two titled pages are needed to compare.",
  source: "Google Search Central: Influence your title links in search results (unique, descriptive titles)",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "indexable");
    if (!set.ok) return set.outcome;
    const groups = groupPagesByKey(set.pages, (p) => (titleLen(p) > 0 && p.title ? normaliseTextKey(p.title) : undefined));
    const titled = [...groups.values()].reduce((s, g) => s + g.length, 0);
    if (titled < 2) return buildUnavailable("Fewer than two titled pages were crawled, so title uniqueness cannot be compared.");
    const dupGroups = [...groups.values()].filter((g) => g.length > 1);
    const dupPages = dupGroups.flat();
    const worst = dupGroups.sort((a, b) => b.length - a.length)[0];
    const label = dupPages.length
      ? `${plural(dupPages.length, "page")} of ${titled} share a title with another page in ${plural(dupGroups.length, "group")}; the largest group has ${worst.length} pages titled "${(worst[0].payload.title ?? "").slice(0, 70)}".`
      : `All ${titled} titled pages have a unique title.`;
    return buildScored({
      score: (titled - dupPages.length) / titled,
      measured: roundTo((titled - dupPages.length) / titled),
      label,
      evidence: [...groups.values()].flat(),
      urls: dupPages.map((p) => p.payload.url),
    });
  },
  recommend: () => "Give each page with a repeated title its own title that names the specific product, service or topic, and make template-generated titles include a distinguishing field such as the product name or location.",
};

const metaLength: RuleDef = {
  id: "seo.meta.length",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "Pages have a meta description of a sensible length",
  weight: 2,
  impact: "moderate",
  signalFamily: "seo:meta-length",
  methodology:
    "Checked on crawled pages that can appear in search. A missing meta description scores 0. A description of 70 to 160 characters scores 1; the score falls linearly to 0 at 20 characters or fewer and at 300 characters or more. The rule score is the average page score. Google often writes its own snippet from page content, so a good description improves the chance of a useful snippet and is not a ranking input.",
  source: "Google Search Central: Control your snippets in search results (the 70 to 160 character band is a Kija heuristic)",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "indexable");
    if (!set.ok) return set.outcome;
    const agg = aggregatePageScores(set.pages, (p) => {
      const n = metaLen(p);
      if (n === 0) return { score: 0, note: "missing" };
      return { score: band(n, 20, 70, 160, 300), note: n < 70 ? "short" : n > 160 ? "long" : "ok" };
    });
    if (!agg) return buildUnavailable("No pages could be assessed for meta descriptions.");
    const missing = agg.items.filter((i) => i.note === "missing").length;
    const short = agg.failing.filter((i) => i.note === "short").length;
    const long = agg.failing.filter((i) => i.note === "long").length;
    const parts: string[] = [];
    if (missing) parts.push(`${plural(missing, "page")} ${missing === 1 ? "has" : "have"} none`);
    if (short) parts.push(`${short} ${short === 1 ? "is" : "are"} under 70 characters`);
    if (long) parts.push(`${long} ${long === 1 ? "is" : "are"} over 160 characters`);
    return buildScored({
      score: agg.mean,
      measured: share(agg),
      label: `${ofPages(agg)} have a meta description of about 70 to 160 characters${parts.length ? `; ${parts.join("; ")}` : ""}.`,
      evidence: agg.items.map((i) => i.ev),
      urls: agg.urls,
    });
  },
  recommend: () => "Add a meta description of 70 to 160 characters to each affected page that summarises the page in plain language and gives a reason to click, such as the main product benefit, service area or offer.",
};

const metaUnique: RuleDef = {
  id: "seo.meta.unique",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "Meta descriptions are unique across the site",
  weight: 1,
  impact: "minor",
  signalFamily: "seo:meta-unique",
  methodology:
    "Meta descriptions of crawled pages that can appear in search are compared after trimming and ignoring case. Pages sharing the exact same description count as duplicates; pages without a description are covered by the length check and are not counted here. The score is the share of described pages with a unique description. At least two described pages are needed.",
  source: "Google Search Central: Control your snippets in search results (unique descriptions per page)",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "indexable");
    if (!set.ok) return set.outcome;
    const groups = groupPagesByKey(set.pages, (p) => (metaLen(p) > 0 && p.metaDescription ? normaliseTextKey(p.metaDescription) : undefined));
    const described = [...groups.values()].reduce((s, g) => s + g.length, 0);
    if (described < 2) return buildUnavailable("Fewer than two pages have a meta description, so uniqueness cannot be compared.");
    const dupGroups = [...groups.values()].filter((g) => g.length > 1);
    const dupPages = dupGroups.flat();
    return buildScored({
      score: (described - dupPages.length) / described,
      measured: roundTo((described - dupPages.length) / described),
      label: dupPages.length
        ? `${plural(dupPages.length, "page")} of ${described} share a meta description with another page (${plural(dupGroups.length, "group")}).`
        : `All ${described} pages with a meta description have a unique one.`,
      evidence: [...groups.values()].flat(),
      urls: dupPages.map((p) => p.payload.url),
    });
  },
  recommend: () => "Replace repeated meta descriptions with page specific text, or remove the description from low value pages so Google can build a snippet from the visible content.",
};

const h1Rule: RuleDef = {
  id: "seo.headings.h1",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "Pages have exactly one H1 heading",
  weight: 2,
  impact: "moderate",
  signalFamily: "seo:h1",
  methodology:
    "Checked on crawled pages that can appear in search. Exactly one non-empty H1 scores 1, several H1 headings score 0.5 (allowed by HTML but a common sign of template problems), and no H1 scores 0. The rule score is the average page score. Google does not require a single H1, so this is a clarity convention rather than a ranking factor.",
  source: "Kija heuristic, informed by the Google Search Central SEO Starter Guide (headings help users and search engines understand a page)",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "indexable");
    if (!set.ok) return set.outcome;
    const agg = aggregatePageScores(set.pages, (p) => {
      const n = p.h1s.filter((h) => h.trim().length > 0).length;
      return n === 1 ? 1 : n === 0 ? { score: 0, note: "none" } : { score: 0.5, note: "several" };
    });
    if (!agg) return buildUnavailable("No pages could be assessed for headings.");
    const none = agg.items.filter((i) => i.note === "none").length;
    const several = agg.items.filter((i) => i.note === "several").length;
    const parts: string[] = [];
    if (none) parts.push(`${plural(none, "page")} ${none === 1 ? "has" : "have"} no H1`);
    if (several) parts.push(`${plural(several, "page")} ${several === 1 ? "has" : "have"} more than one`);
    return buildScored({
      score: agg.mean,
      measured: share(agg),
      label: `${ofPages(agg)} have exactly one H1${parts.length ? `; ${parts.join("; ")}` : ""}.`,
      evidence: agg.items.map((i) => i.ev),
      urls: agg.urls,
    });
  },
  recommend: () => "Give each affected page a single H1 that states what the page is about, and move other large headings in the template (logo text, banners, section labels) to a non-heading element or a lower heading level.",
};

const headingHierarchy: RuleDef = {
  id: "seo.headings.hierarchy",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "Headings follow a logical order",
  weight: 1,
  impact: "minor",
  signalFamily: "seo:heading-hierarchy",
  methodology:
    "Checked on crawled pages that can appear in search and have at least 150 words. Each skipped heading level (for example an H2 followed directly by an H4) costs a third of the page score, reaching 0 at three skips. A page of 500 words or more with no H2 subheadings is capped at 0.5. The rule score is the average page score. Shorter pages are not assessed.",
  source: "Kija heuristic, informed by the HTML Standard section on headings and the Google Search Central SEO Starter Guide",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "indexable");
    if (!set.ok) return set.outcome;
    const agg = aggregatePageScores(set.pages, (p) => {
      if (p.wordCount < 150) return null;
      let score = linear(p.headingOrderSkips, 3, 0);
      let note = p.headingOrderSkips > 0 ? "skips" : "ok";
      if (p.wordCount >= 500 && p.h2s.length === 0) {
        score = Math.min(score, 0.5);
        note = "no-subheadings";
      }
      return { score, note };
    });
    if (!agg) return buildUnavailable("No crawled page has at least 150 words, so heading structure was not assessed.");
    const skips = agg.failing.filter((i) => i.note === "skips").length;
    const flat = agg.failing.filter((i) => i.note === "no-subheadings").length;
    const parts: string[] = [];
    if (skips) parts.push(`${plural(skips, "page")} skip${skips === 1 ? "s" : ""} heading levels`);
    if (flat) parts.push(`${plural(flat, "long page")} ${flat === 1 ? "has" : "have"} no H2 subheadings`);
    return buildScored({
      score: agg.mean,
      measured: share(agg),
      label: `${ofPages(agg)} with 150 or more words have an orderly heading structure${parts.length ? `; ${parts.join("; ")}` : ""}.`,
      evidence: agg.items.map((i) => i.ev),
      urls: agg.urls,
    });
  },
  recommend: () => "On the affected pages, use H2 for main sections and H3 beneath them without skipping levels, and add H2 subheadings to long pages so each section can be scanned.",
};

const canonicalRule: RuleDef = {
  id: "seo.canonical.self",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "Canonical tags are present and consistent",
  weight: 2,
  impact: "moderate",
  signalFamily: "seo:canonical",
  methodology:
    "Checked on crawled pages that can appear in search. A canonical pointing to the page itself scores 1. A missing canonical scores 0.5 (not wrong, but it leaves duplicate URL handling to Google). A canonical whose target could not be compared scores 0.8. A canonical pointing to a different URL scores 0.3 unless the page is a known duplicate of that URL, in which case the consolidation is intentional and scores 1. The rule score is the average page score.",
  source: "Google Search Central: Consolidate duplicate URLs (canonicalization)",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "indexable");
    if (!set.ok) return set.outcome;
    const agg = aggregatePageScores(set.pages, (p) => {
      if (!p.canonical || !p.canonical.trim()) return { score: 0.5, note: "missing" };
      if (p.canonicalIsSelf === true) return 1;
      if (p.canonicalIsSelf === false) return p.duplicateOf ? { score: 1, note: "consolidated" } : { score: 0.3, note: "elsewhere" };
      return { score: 0.8, note: "unverified" };
    });
    if (!agg) return buildUnavailable("No pages could be assessed for canonical tags.");
    const missing = agg.items.filter((i) => i.note === "missing").length;
    const elsewhere = agg.items.filter((i) => i.note === "elsewhere").length;
    const parts: string[] = [];
    if (missing) parts.push(`${plural(missing, "page")} ${missing === 1 ? "has" : "have"} no canonical`);
    if (elsewhere) parts.push(`${plural(elsewhere, "page")} point${elsewhere === 1 ? "s" : ""} to a different URL without being a known duplicate`);
    return buildScored({
      score: agg.mean,
      measured: share(agg),
      label: `${ofPages(agg)} declare a self-referencing canonical${parts.length ? `; ${parts.join("; ")}` : ""}.`,
      evidence: agg.items.map((i) => i.ev),
      urls: agg.urls,
    });
  },
  recommend: () => "Add a self-referencing rel=canonical to each affected page, and review pages whose canonical points to another URL to confirm that consolidation is intended rather than a template or plugin setting.",
};

const SHOULD_APPEAR_IN_SEARCH: ReadonlySet<PageType> = new Set<PageType>(["home", "product", "collection", "article", "service", "location", "menu"]);

const indexability: RuleDef = {
  id: "seo.indexability.noindex",
  version: 2,
  category: "seo",
  group: "readiness",
  title: "Pages meant for search are not blocked by noindex",
  weight: 4,
  impact: "major",
  signalFamily: "seo:indexability",
  methodology:
    "Looks at crawled home, product, collection, article, service, location and menu pages, which normally belong in search results. A page carrying a noindex directive (robots meta tag or X-Robots-Tag header) counts as blocked. For each kind of page read, the share not blocked is worked out, and the score is 40% the average over the kinds and 60% the worst kind, so that a kind of page blocked from end to end is not diluted by how many pages of other kinds the crawl happened to read; a few stray blocked pages among many open ones cost little. If the home page is blocked the score is 0. A noindex on cart, checkout, account or search pages is normal and is not counted. When every page of a kind that was read is blocked and the sitemap lists none, the label says so, because that is one setting applied to the whole kind of page and the fix is different.",
  source: "Google Search Central: Block Search indexing with noindex",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "content");
    if (!set.ok) return set.outcome;
    const pages = set.pages.filter((p) => SHOULD_APPEAR_IN_SEARCH.has(p.payload.pageType));
    if (!pages.length) return buildUnavailable("No home, product, collection, article, service, location or menu pages were crawled, so indexability could not be checked.");
    const blocked = pages.filter((p) => p.payload.noindex);
    const homeBlocked = blocked.some((p) => p.payload.pageType === "home");
    const kinds = [...new Set(pages.map((p) => p.payload.pageType))].sort().map((kind) => {
      const ofKind = pages.filter((p) => p.payload.pageType === kind);
      const n = ofKind.filter((p) => p.payload.noindex).length;
      return { kind, total: ofKind.length, blocked: n, open: 1 - n / ofKind.length };
    });
    const mean = kinds.reduce((sum, k) => sum + k.open, 0) / kinds.length;
    const worst = Math.min(...kinds.map((k) => k.open));
    const score = homeBlocked ? 0 : 0.4 * mean + 0.6 * worst;
    // When every page of a kind that was read is blocked (and the sitemap lists none of that kind), it is one setting
    // applied to a whole kind of page, set by the site or its platform, not a stray tag. The label says so, because the
    // fix and who can make it are different.
    const sm = ctx.bundle.first(EK.SITEMAPS)?.payload;
    const wholeKinds = kinds.filter((k) => k.kind !== "home" && k.total >= 3 && k.blocked === k.total).map((k) => k.kind);
    const kindNote = wholeKinds.length
      ? ` Every ${wholeKinds.join(" and ")} page read is blocked${sm && wholeKinds.every((t) => (sm.urlsByType?.[t] ?? 0) === 0) ? " and none is listed in the sitemap" : ""}, which points to one setting applied to the whole kind of page, set by the site or its platform, rather than a stray tag.`
      : "";
    const noun = (k: { kind: string; total: number }) => `${k.kind} page${k.total === 1 ? "" : "s"}`;
    const list = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}` : items[0]);
    const blockedText = list(kinds.filter((k) => k.blocked > 0).map((k) => `${k.blocked} of ${k.total} ${noun(k)}`));
    const openKinds = kinds.filter((k) => k.blocked === 0);
    return buildScored({
      score,
      measured: roundTo(score),
      label: blocked.length
        ? `Blocked by a noindex directive: ${blockedText}${homeBlocked ? " (including the home page)" : ""}.${kindNote}${openKinds.length ? ` Not blocked: ${list(openKinds.map((k) => `${k.total} ${noun(k)}`))}.` : ""}`
        : `None of the ${plural(pages.length, "page")} that normally belong in search carry a noindex directive.`,
      evidence: pages,
      urls: blocked.map((p) => p.payload.url),
    });
  },
  recommend: (o) =>
    /one setting applied to the whole kind of page/.test(o.measuredLabel)
      ? "Find out whether blocking these pages is deliberate and, if it is not, remove the noindex directive (robots meta tag or X-Robots-Tag header) from them, asking the provider first where the store runs on a hosted platform that decides this for each kind of page."
      : "Remove the noindex directive (robots meta tag or X-Robots-Tag header) from the listed pages unless they are deliberately hidden; check the CMS or SEO plugin setting that outputs it, since staging settings are often left on.",
};

const anchorQuality: RuleDef = {
  id: "seo.links.anchor-quality",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "Internal links use descriptive anchor text",
  weight: 1,
  impact: "minor",
  signalFamily: "seo:anchors",
  methodology:
    "Counts internal links across crawled pages that can appear in search. Links with generic text ('click here', 'read more') and links with no text count as weak. The score is 1 when 5% or fewer of internal links are weak and falls linearly to 0 at 30% or more. Pages with at least 3 weak links making up 25% or more of their internal links are listed. Icon links with an accessible label are not weak, but the crawl cannot always see that, so the threshold is tolerant.",
  source: "Google Search Central: Link best practices for Google (descriptive anchor text)",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "indexable");
    if (!set.ok) return set.outcome;
    const total = set.pages.reduce((s, p) => s + p.payload.links.internalCount, 0);
    if (total === 0) return buildUnavailable("No internal links were found on the crawled pages.");
    const weak = set.pages.reduce((s, p) => s + p.payload.links.genericAnchorCount + p.payload.links.emptyAnchorCount, 0);
    const weakShare = weak / total;
    const offenders = set.pages
      .filter((p) => {
        const w = p.payload.links.genericAnchorCount + p.payload.links.emptyAnchorCount;
        return w >= 3 && p.payload.links.internalCount > 0 && w / p.payload.links.internalCount >= 0.25;
      })
      .sort((a, b) => b.payload.links.genericAnchorCount + b.payload.links.emptyAnchorCount - (a.payload.links.genericAnchorCount + a.payload.links.emptyAnchorCount));
    return buildScored({
      score: linear(weakShare, 0.3, 0.05),
      measured: roundTo(weakShare),
      label: `${weak} of ${total} internal links (${pct(weakShare)}) use generic or empty anchor text.`,
      evidence: set.pages,
      urls: offenders.map((p) => p.payload.url),
    });
  },
  recommend: () => "Replace 'click here' and 'read more' links with text that names the destination (for example 'women's running jackets'), and give image or icon links an alt text or aria-label.",
};

/** Number of pages that link to each crawled page, and click depth from the home page, over the crawled link graph. */
function linkGraph(pages: ReadonlyArray<PageEv>, homeUrl: string | undefined) {
  const byKey = new Map<string, string>();
  for (const p of pages) {
    byKey.set(urlKey(p.payload.url), p.payload.url);
    byKey.set(urlKey(p.payload.finalUrl), p.payload.url);
  }
  const out = new Map<string, Set<string>>();
  const inbound = new Map<string, number>();
  for (const src of pages) {
    const targets = new Set<string>();
    for (const l of src.payload.links.internal) {
      const abs = resolveUrl(l.href, src.payload.finalUrl);
      if (!abs) continue;
      const target = byKey.get(urlKey(abs));
      if (target && target !== src.payload.url) targets.add(target);
    }
    out.set(src.payload.url, targets);
    for (const t of targets) inbound.set(t, (inbound.get(t) ?? 0) + 1);
  }
  const depth = new Map<string, number>();
  if (homeUrl) {
    depth.set(homeUrl, 0);
    const queue = [homeUrl];
    for (let i = 0; i < queue.length; i += 1) {
      const cur = queue[i];
      for (const t of out.get(cur) ?? []) {
        if (!depth.has(t)) {
          depth.set(t, (depth.get(cur) ?? 0) + 1);
          queue.push(t);
        }
      }
    }
  }
  return { inbound, depth };
}

const internalDepth: RuleDef = {
  id: "seo.links.orphan-depth",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "Pages are linked from other pages and close to the home page",
  weight: 2,
  impact: "moderate",
  signalFamily: "seo:internal-depth",
  methodology:
    "Builds the link graph from the internal links stored for each crawled page (the crawl keeps a capped list per page). For every page other than the home page and utility pages: no inbound link from another crawled page scores 0; otherwise the score is the lower of an inbound score (1 link = 0.7, 2 or more = 1) and a depth score from clicks needed from the home page (3 or fewer = 1, 4 = 0.6, 5 or more = 0.3, not reachable from the home page through crawled links = 0.2). The rule score is the average page score. Fewer than 5 crawled pages is too small a graph to judge. Because link lists are capped, confidence is reduced when any page had more internal links than were stored.",
  source: "Google Search Central: Link best practices for Google (pages should be reachable through links); the click depth thresholds are a Kija heuristic",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "content");
    if (!set.ok) return set.outcome;
    if (set.pages.length < 5) return buildUnavailable("Fewer than 5 pages were crawled, which is too few to judge internal linking.");
    const home = set.pages.find((p) => p.payload.pageType === "home") ?? ctx.bundle.home();
    const { inbound, depth } = linkGraph(set.pages, home?.payload.url);
    const agg = aggregatePageScores(set.pages, (p) => {
      if (p.pageType === "home") return null;
      const n = inbound.get(p.url) ?? 0;
      if (n === 0) return { score: 0, note: "orphan" };
      const inboundScore = n === 1 ? 0.7 : 1;
      const d = depth.get(p.url);
      const depthScore = d === undefined ? (home ? 0.2 : 1) : d <= 3 ? 1 : d === 4 ? 0.6 : 0.3;
      return { score: Math.min(inboundScore, depthScore), note: d !== undefined && d >= 4 ? "deep" : "weak" };
    });
    if (!agg) return buildUnavailable("Only the home page was crawled, so internal linking could not be judged.");
    const orphans = agg.items.filter((i) => i.note === "orphan").length;
    const deep = agg.failing.filter((i) => i.note === "deep").length;
    const capped = set.pages.some((p) => p.payload.links.internal.length < p.payload.links.internalCount);
    const parts: string[] = [];
    if (orphans) parts.push(`${plural(orphans, "page")} ${orphans === 1 ? "has" : "have"} no link from any other crawled page`);
    if (deep) parts.push(`${plural(deep, "page")} ${deep === 1 ? "needs" : "need"} 4 or more clicks from the home page`);
    return buildScored({
      score: agg.mean,
      measured: share(agg),
      label: `${ofPages(agg)} are well linked from other crawled pages${parts.length ? `; ${parts.join("; ")}` : ""}${capped ? ". Link lists were capped on large pages, so some links may be missing from this count" : ""}.`,
      evidence: agg.items.map((i) => i.ev),
      urls: agg.urls,
      confidenceCap: capped ? 0.8 : 1,
    });
  },
  recommend: () => "Link each affected page from at least two relevant pages (category pages, related products or articles, and the main navigation), and surface deep pages within three clicks of the home page.",
};

const duplicateContent: RuleDef = {
  id: "seo.content.duplicates",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "Pages do not repeat the same content",
  weight: 2,
  impact: "moderate",
  signalFamily: "seo:duplicate-content",
  methodology:
    "Crawled pages that can appear in search and have at least 50 words are grouped by content signature (a hash of the normalised main text) and by the crawler's duplicateOf marker. In each group of identical pages all but one are counted as redundant copies. Pages whose canonical deliberately points to another URL are treated as consolidated and are not counted. The score is 1 with no redundant pages and falls linearly to 0 when 30% or more of the pages are redundant.",
  source: "Google Search Central: Consolidate duplicate URLs",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "indexable");
    if (!set.ok) return set.outcome;
    const analysed = set.pages.filter((p) => p.payload.wordCount >= 50 && p.payload.canonicalIsSelf !== false);
    if (analysed.length < 2) return buildUnavailable("Fewer than two pages with enough text were crawled, so duplicate content cannot be compared.");
    const groups = groupPagesByKey(analysed, (p) => p.contentSignature || undefined);
    const redundant = new Set<string>();
    const affected: string[] = [];
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const sorted = [...g].sort((a, b) => (a.payload.url < b.payload.url ? -1 : 1));
      sorted.slice(1).forEach((p) => redundant.add(p.payload.url));
      affected.push(...sorted.map((p) => p.payload.url));
    }
    for (const p of analysed) {
      if (p.payload.duplicateOf) {
        redundant.add(p.payload.url);
        affected.push(p.payload.url);
      }
    }
    const redundantShare = redundant.size / analysed.length;
    return buildScored({
      score: linear(redundantShare, 0.3, 0),
      measured: roundTo(redundantShare),
      label: redundant.size
        ? `${redundant.size} of ${plural(analysed.length, "page")} (${pct(redundantShare)}) repeat content that appears on another page.`
        : `No repeated page content was found across ${plural(analysed.length, "page")}.`,
      evidence: analysed,
      urls: affected,
    });
  },
  recommend: () => "For each group of repeated pages, keep one version and either merge the others into it with a 301 redirect, point their canonical at it, or rewrite them so each page serves a distinct purpose; check filtered and tag URLs first.",
};

type DepthBand = { floor: number; ideal: number };
/** Words at which a page of this type reads as thin (score 0) and as well developed (score 1). */
const DEPTH_BANDS: Partial<Record<PageType, DepthBand>> = {
  home: { floor: 40, ideal: 250 },
  product: { floor: 20, ideal: 120 },
  collection: { floor: 15, ideal: 100 },
  article: { floor: 150, ideal: 700 },
  service: { floor: 80, ideal: 350 },
  location: { floor: 80, ideal: 350 },
  about: { floor: 50, ideal: 250 },
  faq: { floor: 50, ideal: 300 },
  menu: { floor: 20, ideal: 150 },
  other: { floor: 30, ideal: 200 },
};

const contentDepth: RuleDef = {
  id: "seo.content.depth",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "Pages have enough content for their purpose",
  weight: 2,
  impact: "moderate",
  signalFamily: "seo:content-depth",
  methodology:
    "Compares the visible word count of each crawled page that can appear in search with a threshold for its page type: home 40 to 250 words, product 20 to 120, collection 15 to 100, article 150 to 700, service or location 80 to 350, about 50 to 250, FAQ 50 to 300, menu 20 to 150, other 30 to 200. A page scores 0 at the lower number, 1 at the higher number, and linearly between. Contact, booking and policy pages are not assessed. Pages scoring below 0.5 are listed as thin. Google publishes no minimum word count; these are Kija heuristics for spotting pages with too little to answer a visitor, and length alone never makes a page good.",
  source: "Kija heuristic (Google Search Central says there is no ideal word count; see Creating helpful, reliable, people-first content)",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "indexable");
    if (!set.ok) return set.outcome;
    const agg = aggregatePageScores(set.pages, (p) => {
      const b = DEPTH_BANDS[p.pageType];
      if (!b) return null;
      return { score: linear(p.wordCount, b.floor, b.ideal), note: p.wordCount < 0 ? "none" : p.pageType };
    });
    if (!agg) return buildUnavailable("No crawled page type has a content depth threshold, so depth was not assessed.");
    const thin = agg.items.filter((i) => i.score < 0.5);
    const byType = new Map<string, number>();
    thin.forEach((i) => bump(byType, i.ev.payload.pageType));
    return buildScored({
      score: agg.mean,
      measured: share(agg),
      label: `${ofPages(agg)} meet the word count expected for their page type${thin.length ? `; ${plural(thin.length, "page")} read as thin (${topCounts(byType)})` : ""}.`,
      evidence: agg.items.map((i) => i.ev),
      urls: agg.urls,
    });
  },
  recommend: () => "Expand the thin pages with the details a buyer or visitor would look for (materials, sizing, pricing, process, service area, FAQs) written for people, and merge or remove pages that cannot be made useful.",
};

/* -------------------------- structured data validity -------------------------- */

const LOCAL_BUSINESS_TYPES: ReadonlySet<string> = new Set([
  "LocalBusiness", "Restaurant", "CafeOrCoffeeShop", "BarOrPub", "Bakery", "FastFoodRestaurant", "FoodEstablishment", "Store", "ClothingStore", "ShoeStore",
  "GroceryStore", "HardwareStore", "HomeGoodsStore", "JewelryStore", "BookStore", "Dentist", "Physician", "MedicalClinic", "MedicalBusiness", "Hospital",
  "Pharmacy", "HealthClub", "GymOrFitnessCenter", "DaySpa", "BeautySalon", "HairSalon", "NailSalon", "HealthAndBeautyBusiness", "HomeAndConstructionBusiness",
  "Plumber", "Electrician", "RoofingContractor", "GeneralContractor", "HVACBusiness", "HousePainter", "Locksmith", "MovingCompany", "LegalService", "Attorney",
  "AccountingService", "RealEstateAgent", "AutoRepair", "AutoDealer", "AutomotiveBusiness", "AutoBodyShop", "FinancialService", "InsuranceAgency", "ProfessionalService",
  "LodgingBusiness", "Hotel", "TravelAgency", "EntertainmentBusiness", "SportsActivityLocation", "ChildCare", "Library", "VeterinaryCare", "PetStore",
]);
const ARTICLE_TYPES: ReadonlySet<string> = new Set(["Article", "BlogPosting", "NewsArticle", "TechArticle", "Report"]);
const ORGANIZATION_TYPES: ReadonlySet<string> = new Set(["Organization", "Corporation", "NGO", "OnlineStore", "OnlineBusiness", "EducationalOrganization", "GovernmentOrganization"]);

type SchemaKind = "Product" | "LocalBusiness" | "Article" | "Organization" | "FAQPage";
type ItemCheck = { kind: SchemaKind; passed: number; total: number; gaps: string[]; unsupported: boolean };

const nonEmpty = (s: string | undefined): boolean => typeof s === "string" && s.trim().length > 0;
const hasProp = (i: JsonLdItem, prop: string) => i.props.includes(prop);

function schemaKindOf(item: JsonLdItem): SchemaKind | null {
  if (item.type.includes("Product")) return "Product";
  if (item.type.some((t) => LOCAL_BUSINESS_TYPES.has(t))) return "LocalBusiness";
  if (item.type.some((t) => ARTICLE_TYPES.has(t))) return "Article";
  if (item.type.includes("FAQPage")) return "FAQPage";
  if (item.type.some((t) => ORGANIZATION_TYPES.has(t))) return "Organization";
  return null;
}

/** Markup must describe something a visitor can see on the page. Returns false when it does not. */
function visibleSupport(kind: SchemaKind, p: PageSignals): boolean {
  switch (kind) {
    case "Product":
      return p.pageType === "product" || p.commerce.addToCartControls > 0 || p.commerce.priceVisible;
    case "LocalBusiness":
      return p.contact.tel.length > 0 || nonEmpty(p.contact.addressText) || p.contact.mapEmbed || p.pageType === "contact" || p.pageType === "location";
    case "Article":
      return p.pageType === "article" || (p.pageType === "other" && p.wordCount >= 300);
    default:
      return true;
  }
}

function checkSchemaItem(kind: SchemaKind, item: JsonLdItem, p: PageSignals): ItemCheck {
  const gaps: string[] = [];
  let total = 0;
  const need = (ok: boolean, gap: string) => {
    total += 1;
    if (!ok) gaps.push(gap);
  };
  if (kind === "Product") {
    const offers = item.offers ?? [];
    need(nonEmpty(item.name) || hasProp(item, "name"), "Product.name");
    need(item.image === true || hasProp(item, "image"), "Product.image");
    need(offers.length > 0, "Product.offers");
    need(offers.length > 0 && offers.every((o) => nonEmpty(o.price)), "Product.offers.price");
    need(offers.length > 0 && offers.every((o) => nonEmpty(o.priceCurrency)), "Product.offers.priceCurrency");
    need(offers.length > 0 && offers.every((o) => nonEmpty(o.availability)), "Product.offers.availability");
  } else if (kind === "LocalBusiness") {
    const a = item.address;
    need(nonEmpty(item.name) || hasProp(item, "name"), "LocalBusiness.name");
    need(!!a && Object.values(a).some((v) => nonEmpty(v)), "LocalBusiness.address");
    need(!!a && nonEmpty(a.street) && nonEmpty(a.locality), "LocalBusiness.address.street");
    need(nonEmpty(item.telephone) || hasProp(item, "telephone"), "LocalBusiness.telephone");
  } else if (kind === "Article") {
    need(hasProp(item, "headline") || nonEmpty(item.name), "Article.headline");
    need(item.image === true || hasProp(item, "image"), "Article.image");
    need(hasProp(item, "datePublished"), "Article.datePublished");
    need(hasProp(item, "author"), "Article.author");
  } else if (kind === "Organization") {
    need(nonEmpty(item.name) || hasProp(item, "name"), "Organization.name");
    need(nonEmpty(item.url) || hasProp(item, "url"), "Organization.url");
    need(hasProp(item, "logo"), "Organization.logo");
  } else {
    need((item.faq ?? 0) > 0, "FAQPage.mainEntity");
  }
  const unsupported = !visibleSupport(kind, p);
  return { kind, passed: total - gaps.length, total, gaps, unsupported };
}

type PageSchemaResult = { score: number; gaps: string[] };

function pageSchemaResult(p: PageSignals): PageSchemaResult | null {
  const sd = p.structuredData;
  const checks: ItemCheck[] = [];
  for (const item of sd.items) {
    const kind = schemaKindOf(item);
    if (kind) checks.push(checkSchemaItem(kind, item, p));
  }
  const gaps: string[] = [];
  const scores: number[] = [];
  for (const c of checks) {
    if (c.unsupported) {
      scores.push(0);
      gaps.push(`${c.kind} markup on a page that does not show it`);
    } else {
      scores.push(c.passed / c.total);
      gaps.push(...c.gaps);
    }
  }
  // Expected markup by page type. Pages that use microdata or RDFa are not validated, so absence is not penalised.
  if (!sd.microdata && !sd.rdfa) {
    const has = (k: SchemaKind) => checks.some((c) => c.kind === k);
    if (p.pageType === "product" && !has("Product")) {
      scores.push(0);
      gaps.push("Product markup missing");
    } else if (p.pageType === "article" && !has("Article")) {
      scores.push(0.3);
      gaps.push("Article markup missing");
    } else if (p.pageType === "home" && !has("Organization") && !has("LocalBusiness")) {
      scores.push(0.4);
      gaps.push("Organization or LocalBusiness markup missing");
    }
  }
  if (!scores.length && sd.parseErrors === 0) return null;
  let score = scores.length ? scores.reduce((s, v) => s + v, 0) / scores.length : 0;
  if (sd.parseErrors > 0) {
    score *= 0.5;
    gaps.push("JSON-LD that could not be parsed");
  }
  return { score, gaps };
}

const schemaValidity: RuleDef = {
  id: "seo.schema.validity",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "Structured data is valid, complete and matches visible content",
  weight: 3,
  impact: "major",
  signalFamily: "seo:schema-validity",
  methodology:
    "This is the only rule that scores structured data. For each crawled page that can appear in search, each JSON-LD item of a known type is checked for the properties Kija expects, which are the ones Google documents as required or recommended for rich results (Google marks some of them, such as an Organization's logo, as recommended rather than required): Product needs name, image, and offers with price, priceCurrency and availability (6 checks); LocalBusiness needs name, address, a street and locality, and telephone (4); Article needs headline, image, datePublished and author (4); Organization needs name, url and logo (3); FAQPage needs at least one question (1). Markup earns credit only when the page shows matching content: Product markup needs a visible product or price, LocalBusiness markup needs a visible address, phone or map, Article markup needs an article page. Markup without matching visible content scores 0. Product pages with no Product markup score 0, article pages with no Article markup 0.3, and a home page with no Organization or LocalBusiness markup 0.4. JSON-LD that cannot be parsed halves the page score. Pages using only microdata or RDFa are not validated. The rule score is the average page score. Valid markup makes a page eligible for rich results; it does not guarantee them.",
  source: "Google Search Central: Intro to how structured data markup works, and the Product, Local business and Article structured data guides; Schema.org vocabulary",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "indexable");
    if (!set.ok) return set.outcome;
    const cache = new Map<string, PageSchemaResult>();
    const agg = aggregatePageScores(set.pages, (p) => {
      const r = pageSchemaResult(p);
      if (!r) return null;
      cache.set(p.url, r);
      return { score: r.score };
    });
    if (!agg) return buildNotApplicable("No crawled page carries structured data or is a page type that is expected to, so there is nothing to validate.");
    const gapCounts = new Map<string, number>();
    for (const i of agg.items) for (const g of new Set(cache.get(i.ev.payload.url)?.gaps ?? [])) bump(gapCounts, g);
    return buildScored({
      score: agg.mean,
      measured: share(agg),
      label: `${agg.passing} of ${plural(agg.items.length, "page")} with structured data, or expected to have it, pass the structured data property checks (average ${pct(agg.mean)})${gapCounts.size ? `. Most common gaps: ${topCounts(gapCounts)}` : ""}.`,
      evidence: agg.items.map((i) => i.ev),
      urls: agg.urls,
    });
  },
  recommend: () => "Complete the structured data on the affected pages (Product needs name, image and an offer with price, priceCurrency and availability; LocalBusiness needs name, full address and telephone), mark up only content that is visible on the page, and validate the result with Google's Rich Results Test.",
};

const imageAlt: RuleDef = {
  id: "seo.images.alt",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "Images have alt text",
  weight: 2,
  impact: "moderate",
  signalFamily: "seo:image-alt",
  methodology:
    "Counts images on crawled pages that can appear in search. An image with no alt attribute is a gap; an empty alt attribute is accepted as a deliberate marker for a decorative image. Each page scores 1 when 5% or fewer of its images lack alt and falls linearly to 0 at 50% or more. The rule score is the average over pages that have images. Whether alt text is descriptive cannot be judged because the crawl stores alt coverage counts, not the text, so only coverage is scored.",
  source: "Google Search Central: Image SEO best practices (use descriptive alt text); alt coverage thresholds are a Kija heuristic",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "indexable");
    if (!set.ok) return set.outcome;
    const agg = aggregatePageScores(set.pages, (p) => (p.images.total > 0 ? linear(p.images.missingAlt / p.images.total, 0.5, 0.05) : null));
    if (!agg) return buildNotApplicable("No crawled page contains images, so alt text does not apply.");
    const total = agg.items.reduce((s, i) => s + i.ev.payload.images.total, 0);
    const missing = agg.items.reduce((s, i) => s + i.ev.payload.images.missingAlt, 0);
    return buildScored({
      score: agg.mean,
      measured: roundTo(total > 0 ? 1 - missing / total : 1),
      label: `${missing} of ${plural(total, "image")} (${pct(total ? missing / total : 0)}) have no alt attribute; ${ofPages(agg)} with images have good alt coverage.`,
      evidence: agg.items.map((i) => i.ev),
      urls: agg.urls,
    });
  },
  recommend: () => "Add short, specific alt text to the images on the affected pages (describe what the image shows, such as the product and its colour), and use an empty alt only for purely decorative images.",
};

/* ------------------------------ site level on-page ------------------------------ */

const sitemapQuality: RuleDef = {
  id: "seo.sitemap.quality",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "XML sitemap is present, valid and clean",
  weight: 2,
  impact: "moderate",
  signalFamily: "seo:sitemap",
  methodology:
    "Reads the sitemaps found through robots.txt or the default /sitemap.xml location. The score combines: share of fetched sitemaps that returned 200, parsed as valid and stayed within 50,000 URLs (40%); whether any URLs are listed (10%); cleanliness, meaning the share of verified sampled URLs that redirect or are noindex, scoring 1 at 0% and 0 at 20% or more (40%); and lastmod coverage, scoring 1 at 80% or more (10%). When URLs were not verified the cleanliness part counts as 1 and the label says so. No sitemap at all scores 0.25: a sitemap is recommended but not required for small, well linked sites.",
  source: "sitemaps.org Sitemaps protocol; Google Search Central: Build and submit a sitemap",
  needs: [EK.SITEMAPS],
  evaluate: (ctx) => {
    const evd = ctx.bundle.first(EK.SITEMAPS);
    if (!evd) return buildUnavailable("Sitemap discovery did not run for this site.");
    const s = evd.payload;
    if (!s.discovered.length && !s.fetched.length) {
      return buildScored({ score: 0.25, measured: false, label: "No XML sitemap was found in robots.txt or at the default /sitemap.xml location.", evidence: [evd], urls: [] });
    }
    const goodFetch = (f: (typeof s.fetched)[number]) => f.status >= 200 && f.status < 300 && f.valid && f.urlCount <= 50_000;
    const validShare = s.fetched.length ? s.fetched.filter(goodFetch).length / s.fetched.length : 0;
    const hasUrls = s.totalUrls > 0 ? 1 : 0;
    const verified = s.verifiedSampleSize > 0;
    const dirtyShare = verified ? s.listsNoindexOrRedirecting / s.verifiedSampleSize : 0;
    const clean = linear(dirtyShare, 0.2, 0);
    const lastmod = linear(s.lastmodCoverage, 0, 0.8);
    const score = 0.4 * validShare + 0.1 * hasUrls + 0.4 * clean + 0.1 * lastmod;
    const problems: string[] = [];
    if (s.fetched.some((f) => !goodFetch(f))) problems.push(`${plural(s.fetched.filter((f) => !goodFetch(f)).length, "sitemap")} failed, were invalid or exceeded 50,000 URLs`);
    if (!s.totalUrls) problems.push("no URLs are listed");
    if (verified && s.listsNoindexOrRedirecting > 0) problems.push(`${s.listsNoindexOrRedirecting} of ${s.verifiedSampleSize} sampled URLs redirect or are noindex`);
    if (s.lastmodCoverage < 0.8) problems.push(`lastmod is present on ${pct(s.lastmodCoverage)} of URLs`);
    if (!verified) problems.push("listed URLs were not verified");
    return buildScored({
      score,
      measured: roundTo(score),
      label: `${plural(s.fetched.length, "sitemap")} fetched listing ${s.totalUrls} URLs${problems.length ? `; ${problems.join("; ")}` : "; no problems found"}.`,
      evidence: [evd],
      urls: s.fetched.filter((f) => !goodFetch(f)).map((f) => f.url),
    });
  },
  recommend: () => "Publish an XML sitemap at /sitemap.xml that lists only indexable, 200 status canonical URLs with accurate lastmod dates, reference it from robots.txt, and submit it in Google Search Console.",
};

const robotsSanity: RuleDef = {
  id: "seo.robots.sanity",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "robots.txt does not block the site and points to the sitemap",
  weight: 3,
  impact: "major",
  signalFamily: "seo:robots",
  methodology:
    "Reads robots.txt. A missing file is allowed (crawlers then treat everything as allowed) but costs 0.15. A rule that disallows everything for all crawlers scores 0. A home page that robots.txt restricts for at least one crawler other than ours caps the score at 0.4. A file with no Sitemap line costs 0.15 (a missing file has none either, so a site with no robots.txt scores 0.7). A file larger than 500 KiB, beyond which Google ignores the rest, costs 0.3. Whether robots.txt blocks our own crawler is a measurement limitation and is not scored here.",
  source: "RFC 9309: Robots Exclusion Protocol; Google Search Central: Robots.txt introduction",
  needs: [EK.ROBOTS],
  evaluate: (ctx) => {
    const evd = ctx.bundle.first(EK.ROBOTS);
    if (!evd) return buildUnavailable("robots.txt was not checked for this site.");
    const r = evd.payload;
    let score = 1;
    const notes: string[] = [];
    if (!r.present) {
      score -= 0.15;
      notes.push("no robots.txt file was found (crawlers treat this as allow all)");
    }
    if (r.sitemapUrls.length === 0) {
      score -= 0.15;
      notes.push("no Sitemap line");
    }
    if (r.rawBytes > 512_000) {
      score -= 0.3;
      notes.push("the file is larger than 500 KiB");
    }
    if (r.disallowedAllForStar) {
      score = 0;
      notes.unshift("robots.txt disallows the whole site for all crawlers");
    } else if (!r.allowsAllCrawlersOnHome && !r.blocksOurBot) {
      score = Math.min(score, 0.4);
      notes.unshift("robots.txt restricts at least one crawler on the home page");
    }
    return buildScored({
      score,
      measured: roundTo(Math.max(0, score)),
      label: notes.length ? `robots.txt: ${notes.join("; ")}.` : "robots.txt allows crawling of the home page and references a sitemap.",
      evidence: [evd],
      urls: score < 0.95 ? [r.url] : [],
    });
  },
  recommend: (o) =>
    o.score === 0
      ? "Remove the blanket Disallow: / rule from robots.txt (often left from a staging site) and keep only the paths that should stay private, such as cart, checkout and account pages."
      : "Keep robots.txt limited to private paths, add a Sitemap: line pointing to the XML sitemap, and keep the file well under 500 KiB.",
};

const HREFLANG_RE = /^(x-default|[a-z]{2,3}(-[a-z]{4})?(-([a-z]{2}|\d{3}))?)$/i;

const hreflangSanity: RuleDef = {
  id: "seo.hreflang.sanity",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "Language and region annotations (hreflang) are well formed",
  weight: 1,
  impact: "minor",
  signalFamily: "seo:hreflang",
  methodology:
    "Applies only to sites where at least one crawled page declares hreflang. Per page: valid language and region codes (50%), no repeated codes (20%), a code that matches the page's own lang attribute (15%) and an x-default entry when several languages are listed (15%). The rule score is the average page score. Return links between pages are not verified, so this checks format and consistency only.",
  source: "Google Search Central: Tell Google about localized versions of your page",
  needs: [EK.PAGE],
  applicability: (ctx) => {
    const pages = ctx.bundle.pages();
    if (pages.length && !pages.some((p) => p.payload.hreflang.length > 0)) return { applies: false, reason: "No crawled page declares hreflang, so there is nothing to check." };
    return { applies: true };
  },
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "indexable");
    if (!set.ok) return set.outcome;
    const agg = aggregatePageScores(set.pages, (p) => {
      if (!p.hreflang.length) return null;
      const codes = p.hreflang.map((h) => (h.split(/[\s|=,]/)[0] ?? "").trim()).filter(Boolean);
      if (!codes.length) return { score: 0, note: "invalid" };
      const valid = codes.filter((c) => HREFLANG_RE.test(c)).length / codes.length;
      const distinct = new Set(codes.map((c) => c.toLowerCase())).size === codes.length ? 1 : 0;
      const primary = (c: string) => c.toLowerCase().split("-")[0];
      const selfListed = p.lang ? (codes.some((c) => primary(c) === primary(p.lang as string)) ? 1 : 0) : 1;
      const hasDefault = codes.length < 2 || codes.some((c) => c.toLowerCase() === "x-default") ? 1 : 0;
      const score = 0.5 * valid + 0.2 * distinct + 0.15 * selfListed + 0.15 * hasDefault;
      return { score, note: valid < 1 ? "invalid" : "other" };
    });
    if (!agg) return buildNotApplicable("No crawled page that can appear in search declares hreflang.");
    const invalid = agg.items.filter((i) => i.note === "invalid").length;
    return buildScored({
      score: agg.mean,
      measured: share(agg),
      label: `${ofPages(agg)} that declare hreflang use well formed, consistent annotations${invalid ? `; ${plural(invalid, "page")} ${invalid === 1 ? "has" : "have"} invalid codes` : ""}.`,
      evidence: agg.items.map((i) => i.ev),
      urls: agg.urls,
    });
  },
  recommend: () => "Fix the hreflang annotations on the listed pages: use valid codes such as en-US or fr-CA, list each language once, include the page's own language and an x-default entry, and make sure every alternate links back.",
};

const openGraph: RuleDef = {
  id: "seo.social.opengraph",
  version: 1,
  category: "seo",
  group: "readiness",
  title: "Home page has Open Graph tags for social previews",
  weight: 1,
  impact: "minor",
  signalFamily: "seo:open-graph",
  methodology:
    "Looks at the home page for og:title, og:description and og:image. The score is the share of the three that are present (0, 0.33, 0.67 or 1). This measures readiness for link previews on social and messaging apps and has no direct effect on search results.",
  source: "The Open Graph protocol (ogp.me)",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const home = ctx.bundle.home();
    if (!home) return buildUnavailable("No home page was crawled, so social preview tags could not be checked.");
    const og = home.payload.og;
    const present = [nonEmpty(og.title), nonEmpty(og.description), nonEmpty(og.image)];
    const missing = ["og:title", "og:description", "og:image"].filter((_, i) => !present[i]);
    const n = present.filter(Boolean).length;
    return buildScored({
      score: n / 3,
      measured: n,
      label: missing.length ? `The home page has ${n} of 3 basic Open Graph tags; missing ${missing.join(", ")}.` : "The home page has og:title, og:description and og:image.",
      evidence: [home],
      urls: missing.length ? [home.payload.url] : [],
    });
  },
  recommend: (o) => `Add the missing Open Graph tags to the home page head (og:title, og:description, and an og:image of at least 1200 by 630 pixels)${o.affectedUrls.length ? " and then to product and article templates" : ""}.`,
};

/* ============================ observed search ============================ */

const serpCondition = (o: SerpObservation) => `serp|${o.engine}|${o.location}|${o.device}|depth${o.depth}`;
const serpConditions = (evs: ReadonlyArray<{ payload: SerpObservation }>) => uniqueSorted(evs.map((e) => serpCondition(e.payload))).join(" + ");
const observedOn = (o: SerpObservation) => o.fetchedAt.slice(0, 10);
const subjectRank = (o: SerpObservation): number | null => (o.subject.inSampledDepth && o.subject.rank !== null ? o.subject.rank : null);

/** The wording rule: absence is only ever "not found in the top N sampled results" for stated conditions. */
function describeSerp(o: SerpObservation): string {
  const ctxText = `${o.location}, ${o.device}, sampled ${observedOn(o)}`;
  const rank = subjectRank(o);
  return rank === null ? `Not found in the top ${o.depth} sampled results for "${o.query}" (${ctxText})` : `Found at position ${rank} in the top ${o.depth} sampled results for "${o.query}" (${ctxText})`;
}

const describeList = (items: string[], max = 3) => (items.length <= max ? items.join("; ") : `${items.slice(0, max).join("; ")}; and ${items.length - max} more`);

const isBrandedQuery = (o: SerpObservation, ctx: RuleContext) =>
  o.intent === "branded" || (o.intent === undefined && queryMentionsBrand(o.query, ctx)) || (o.intent === "navigational" && queryMentionsBrand(o.query, ctx));

const brandedCredit = (rank: number) =>
  interpolate(rank, [
    [1, 1],
    [2, 0.75],
    [3, 0.55],
    [5, 0.4],
    [10, 0.25],
    [20, 0.1],
    [100, 0.05],
  ]);

const serpBranded: RuleDef = {
  id: "seo.serp.branded",
  version: 1,
  category: "seo",
  group: "visibility",
  title: "The brand name finds the site in search results",
  weight: 3,
  impact: "major",
  signalFamily: "seo:serp-branded",
  methodology:
    "Uses sampled Google results for queries classified as branded (the business's own name). For each query the site earns 1 at position 1, 0.75 at 2, 0.55 at 3, 0.4 at 5, 0.25 at 10 and 0.1 at 20, interpolated between, and 0 when it is not found within the sampled depth. The rule score is the average over branded queries. A result is a sample for one query, location, device and date; absence means 'not found in the top N sampled results' and says nothing about whether any page is indexed. The query, location, device and depth are recorded as the comparison conditions.",
  source: "Kija heuristic over sampled search results (a provider observation, not Google Search Console data)",
  needs: [EK.SERP],
  evaluate: (ctx) => {
    const all = ctx.bundle.all(EK.SERP);
    if (!all.length) return buildUnavailable("No search results were sampled for this site, so brand search presence cannot be assessed.");
    const branded = all.filter((e) => isBrandedQuery(e.payload, ctx));
    if (!branded.length) return buildUnavailable("No branded query was sampled for this site, so brand search presence cannot be assessed.");
    const credits = branded.map((e) => {
      const r = subjectRank(e.payload);
      return r === null ? 0 : brandedCredit(r);
    });
    const score = credits.reduce((s, c) => s + c, 0) / credits.length;
    const topOne = branded.filter((e) => subjectRank(e.payload) === 1).length;
    return buildScored({
      score,
      measured: topOne,
      label: `${describeList(branded.map((e) => describeSerp(e.payload)))}.`,
      evidence: branded,
      urls: [],
      conditions: serpConditions(branded),
    });
  },
  recommend: () => "Make the brand query easy to satisfy: use the exact business name in the home page title and Organization markup, complete a Google Business Profile where the business has a location, and link the site from the brand's own social profiles.",
};

const NON_BRANDED_INTENTS: ReadonlySet<string> = new Set(["commercial", "informational", "transactional"]);

const serpNonBranded: RuleDef = {
  id: "seo.serp.nonbranded",
  version: 1,
  category: "seo",
  group: "visibility",
  title: "The site appears for searches that do not use its name",
  weight: 3,
  impact: "major",
  signalFamily: "seo:serp-nonbranded",
  methodology:
    "Uses sampled Google results for non-branded commercial, transactional and informational queries (local intent queries are scored separately). Each query earns position credit: 1 for positions 1 to 3, 0.35 at 10, 0.1 at 20 and about 0.05 deeper, interpolated between, and 0 when the site is not found within the sampled depth. Queries are weighted by 1 plus log10(1 + monthly search volume) when keyword metrics exist for them, otherwise equally. The rule score is the weighted average credit. With fewer than 3 queries sampled, confidence is capped at 0.6. Absence means 'not found in the top N sampled results for this query, location and device on this date' and says nothing about indexing.",
  source: "Kija heuristic over sampled search results (a provider observation, not Google Search Console data)",
  needs: [EK.SERP, EK.KEYWORD_METRICS],
  evaluate: (ctx) => {
    const all = ctx.bundle.all(EK.SERP);
    if (!all.length) return buildUnavailable("No search results were sampled for this site, so non-branded search presence cannot be assessed.");
    const queries = all.filter((e) => {
      const o = e.payload;
      if (isBrandedQuery(o, ctx) || o.intent === "local" || o.intent === "navigational") return false;
      return o.intent === undefined || NON_BRANDED_INTENTS.has(o.intent);
    });
    if (!queries.length) return buildUnavailable("No non-branded commercial or informational query was sampled for this site.");
    const volumes = new Map<string, number>();
    const metrics = ctx.bundle.all(EK.KEYWORD_METRICS);
    for (const m of metrics) for (const it of m.payload.items) if (typeof it.volume === "number") volumes.set(normaliseTextKey(it.keyword), it.volume);
    let weightSum = 0;
    let creditSum = 0;
    for (const q of queries) {
      const v = volumes.get(normaliseTextKey(q.payload.query));
      const w = v === undefined ? 1 : 1 + Math.log10(1 + Math.max(0, v));
      const r = subjectRank(q.payload);
      weightSum += w;
      creditSum += w * (r === null ? 0 : positionCredit(r));
    }
    const found = queries.filter((q) => subjectRank(q.payload) !== null);
    const missed = queries.filter((q) => subjectRank(q.payload) === null);
    const depth = Math.max(...queries.map((q) => q.payload.depth));
    return buildScored({
      score: creditSum / weightSum,
      measured: found.length,
      label: `Found within the top ${depth} sampled results for ${found.length} of ${plural(queries.length, "non-branded query", "non-branded queries")}${missed.length ? `; not found in the sampled results for ${describeList(missed.map((q) => `"${q.payload.query}"`))}` : ""}.`,
      evidence: [...queries, ...metrics],
      urls: [],
      conditions: serpConditions(queries),
      confidenceCap: queries.length < 3 ? 0.6 : 1,
    });
  },
  recommend: () => "Build or improve a dedicated page for each commercial topic that is not found in the samples (category, service or location pages with a clear title, headings and answers), and support informational topics with helpful articles that link to them.",
};

const keywordBreadth: RuleDef = {
  id: "seo.keywords.breadth",
  version: 1,
  category: "seo",
  group: "visibility",
  title: "The site ranks for a broad set of non-branded keywords",
  weight: 2,
  impact: "moderate",
  signalFamily: "seo:ranked-keywords",
  methodology:
    "Reads the third-party ranked keyword estimate for the domain. Non-branded counts are estimated by applying the branded share to the top 3 and top 20 counts (the real split can differ; when the branded share is unknown all keywords are treated as non-branded and confidence is capped at 0.6). Score = 70% breadth, log10(1 + non-branded top 20 keywords) / log10(201), reaching 1 at 200, plus 30% strength, log10(1 + non-branded top 3 keywords) / log10(21), reaching 1 at 20. Heavy reliance on branded searches is reported in the label and lowers the score through the non-branded counts. This is a provider estimate for one location and is capped at 0.75 confidence.",
  source: "Kija heuristic over a third-party ranked keyword estimate",
  needs: [EK.RANKED_KEYWORDS],
  evaluate: (ctx) => {
    const evd = ctx.bundle.first(EK.RANKED_KEYWORDS);
    if (!evd) return buildUnavailable("No ranked keyword data is available for this site (the search data provider is not configured or returned nothing).");
    const rk = evd.payload;
    const brandedShare = rk.brandedShare;
    const factor = brandedShare === null ? 1 : 1 - Math.min(1, Math.max(0, brandedShare));
    const nbTop20 = Math.round(rk.top20 * factor);
    const nbTop3 = Math.round(rk.top3 * factor);
    const breadth = Math.min(1, Math.log10(1 + nbTop20) / Math.log10(201));
    const strength = Math.min(1, Math.log10(1 + nbTop3) / Math.log10(21));
    const score = 0.7 * breadth + 0.3 * strength;
    const brandHeavy = brandedShare !== null && rk.total >= 5 && brandedShare >= 0.7;
    const cond = `ranked-keywords|${rk.location}`;
    const label =
      rk.total === 0
        ? `No ranked keywords were returned for ${rk.target} in the provider's dataset for ${rk.location}.`
        : `${plural(rk.total, "ranked keyword")} (${rk.top3} in the top 3, ${rk.top10} in the top 10, ${rk.top20} in the top 20)${brandedShare === null ? "; the branded share is unknown" : `; about ${pct(brandedShare)} are branded`}, which is about ${nbTop20} non-branded keywords in the top 20${brandHeavy ? ". Most visibility comes from branded searches" : ""}.`;
    return buildScored({ score, measured: nbTop20, label, evidence: [evd], conditions: cond, confidenceCap: brandedShare === null ? 0.6 : 0.75 });
  },
  recommend: (o) =>
    o.score < 0.3
      ? "Most visibility comes from the brand name, so create pages that target what customers search for without it (categories, services, comparisons, guides) and give each a clear title, headings and internal links."
      : "Extend coverage on topics where the site already ranks on pages 2 and 3 by improving those pages' content, internal links and titles, and add pages for related searches that have no dedicated page.",
};

function localPackMatch(item: { domain?: string; url?: string; title?: string }, ctx: RuleContext): boolean {
  const siteHost = ctx.site.domain.toLowerCase().replace(/^www\./, "");
  const host = (item.domain ?? (item.url ? hostOf(item.url) : null) ?? "").toLowerCase().replace(/^www\./, "");
  if (host && (host === siteHost || host.endsWith(`.${siteHost}`))) return true;
  const title = normaliseTextKey(item.title ?? "");
  return title.length > 0 && brandNeedles(ctx).some((n) => title.includes(n));
}

const hasLocalPack = (o: SerpObservation) => o.features.includes("local_pack") || o.items.some((i) => i.type === "local_pack");

const localPack: RuleDef = {
  id: "seo.local.pack",
  version: 1,
  category: "seo",
  group: "visibility",
  title: "The business appears in the local map results for local searches",
  weight: 2,
  impact: "moderate",
  signalFamily: "seo:local-pack",
  methodology:
    "Applies when local intent queries were sampled and at least one displayed a local pack. For each such query the business earns 1 when it is listed in positions 1 to 3 of the pack, 0.7 when listed lower, 0.2 when it is not in the pack but appears in the top 10 organic results, and 0 otherwise. A listing is matched by website domain or business name. The rule score is the average. Absence means 'not found in the local pack shown for this query, location and device on this date'. If no local query was sampled the rule is not applicable for online businesses and unavailable for local businesses.",
  source: "Kija heuristic over sampled search results; Google Business Profile Help",
  needs: [EK.SERP],
  evaluate: (ctx) => {
    const all = ctx.bundle.all(EK.SERP);
    if (!all.length) return buildUnavailable("No search results were sampled for this site, so local pack presence cannot be assessed.");
    const local = all.filter((e) => e.payload.intent === "local");
    if (!local.length) {
      const isLocal = ctx.site.businessModel === "local_physical" || ctx.site.businessModel === "local_service" || ctx.site.businessModel === "regional";
      return isLocal ? buildUnavailable("No local intent query was sampled for this local business, so local pack presence could not be assessed.") : buildNotApplicable("No local intent queries were sampled for this business, so local pack presence does not apply.");
    }
    const withPack = local.filter((e) => hasLocalPack(e.payload));
    if (!withPack.length) return buildNotApplicable("No sampled local query displayed a local pack, so there is nothing to compare against.");
    const credits: number[] = withPack.map((e) => {
      const listed = e.payload.items.filter((i) => i.type === "local_pack" && localPackMatch(i, ctx)).sort((a, b) => a.rank - b.rank)[0];
      if (listed) return listed.rank <= 3 ? 1 : 0.7;
      const r = subjectRank(e.payload);
      return r !== null && r <= 10 ? 0.2 : 0;
    });
    const inPack = credits.filter((c) => c >= 0.7).length;
    const missed = withPack.filter((_, i) => credits[i] < 0.7);
    return buildScored({
      score: credits.reduce((s, c) => s + c, 0) / credits.length,
      measured: inPack,
      label: `Listed in the local pack for ${inPack} of ${plural(withPack.length, "sampled local query", "sampled local queries")}${missed.length ? `; not found in the local pack shown for ${describeList(missed.map((e) => `"${e.payload.query}" (${e.payload.location}, ${e.payload.device}, sampled ${observedOn(e.payload)})`))}` : ""}.`,
      evidence: withPack,
      urls: [],
      conditions: serpConditions(withPack),
    });
  },
  recommend: () => "Claim and complete the Google Business Profile (primary category, hours, services, photos, a link to the site), keep the business name, address and phone identical everywhere, and ask satisfied customers for reviews.",
};

export const SEO_RULES: RuleDef[] = [
  titleLength,
  titleUnique,
  metaLength,
  metaUnique,
  h1Rule,
  headingHierarchy,
  canonicalRule,
  indexability,
  anchorQuality,
  internalDepth,
  duplicateContent,
  contentDepth,
  schemaValidity,
  imageAlt,
  sitemapQuality,
  robotsSanity,
  hreflangSanity,
  openGraph,
  serpBranded,
  serpNonBranded,
  keywordBreadth,
  localPack,
];
