/**
 * Evidence-based site platform detection from the initial HTML and response
 * headers. A platform is only reported when a concrete signature was found, and
 * `basis` names that signature. No signature means no platform: we never guess.
 */

export type PlatformGuess = { platform?: string; basis?: string };

type Rule = { platform: string; test: (ctx: Ctx) => string | null };
type Ctx = { html: string; lower: string; headers: Record<string, string> };

/** First marker found in the lower-cased HTML, or null. */
function firstMarker(lower: string, markers: string[]): string | null {
  for (const m of markers) if (lower.includes(m)) return m;
  return null;
}

function metaGenerator(html: string): string {
  const m = html.match(/<meta[^>]+name=["']generator["'][^>]*>/i);
  if (!m) return "";
  const c = m[0].match(/content=["']([^"']*)["']/i);
  return c ? c[1].toLowerCase() : "";
}

/** Hosts that only a Dashery storefront (a white-label print-on-demand store run by TeePublic) loads or links to. */
const DASHERY_MARKERS = ["res.cloudinary.com/teepublic", "/production/dashery/", "assets.teepublic.com", "images.teepublic.com", "dashery.zendesk.com", "admin.dashery.com"];

const RULES: Rule[] = [
  {
    platform: "dashery",
    test: ({ lower }) => {
      const m = firstMarker(lower, DASHERY_MARKERS);
      return m ? `dashery storefront marker: ${m}` : null;
    },
  },
  {
    platform: "shopify",
    test: ({ lower, headers }) => {
      if (headers["x-shopid"] || headers["x-shopify-stage"]) return "shopify response header";
      const strong = firstMarker(lower, ["shopify.theme", "shopify-features", "window.shopify", "cdn.shopify.com/shopifycloud", "shopifyanalytics", "shopify.routes", "myshopify.com"]);
      return strong ? `shopify marker: ${strong}` : null;
    },
  },
  {
    platform: "woocommerce",
    test: ({ lower }) => {
      const m = firstMarker(lower, ["wp-content/plugins/woocommerce", "wc_add_to_cart_params", "woocommerce-no-js", "wc-ajax=", "class=\"woocommerce", "body class=\"woocommerce", "woocommerce-page"]);
      return m ? `woocommerce marker: ${m.trim()}` : null;
    },
  },
  {
    platform: "wordpress",
    test: ({ html, lower, headers }) => {
      if (metaGenerator(html).startsWith("wordpress")) return "meta generator WordPress";
      const m = firstMarker(lower, ["/wp-content/", "/wp-includes/", "/wp-json/"]);
      if (m) return `wordpress path: ${m}`;
      if (headers["x-pingback"]) return "x-pingback header";
      if (/rel=["']https:\/\/api\.w\.org\/["']/i.test(html)) return "api.w.org link";
      return null;
    },
  },
  {
    platform: "wix",
    test: ({ html, lower, headers }) => {
      if (headers["x-wix-request-id"]) return "x-wix-request-id header";
      if (metaGenerator(html).startsWith("wix")) return "meta generator Wix";
      const m = firstMarker(lower, ["static.wixstatic.com", "parastorage.com", "wix-bi-session", "_wixcidx", "wixsite.com"]);
      return m ? `wix marker: ${m}` : null;
    },
  },
  {
    platform: "squarespace",
    test: ({ html, lower }) => {
      if (metaGenerator(html).includes("squarespace")) return "meta generator Squarespace";
      const m = firstMarker(lower, ["static1.squarespace.com", "assets.squarespace.com", "squarespace-cdn.com", "squarespace.com/universal", "sqspcdn.com", "sqsp.net", "data-squarespace"]);
      return m ? `squarespace marker: ${m}` : null;
    },
  },
  {
    platform: "webflow",
    test: ({ html, lower }) => {
      if (metaGenerator(html).startsWith("webflow")) return "meta generator Webflow";
      const m = firstMarker(lower, ["data-wf-page=", "data-wf-site=", "assets.website-files.com", "cdn.prod.website-files.com", "uploads-ssl.webflow.com"]);
      return m ? `webflow marker: ${m}` : null;
    },
  },
  {
    platform: "bigcommerce",
    test: ({ lower, headers }) => {
      if (headers["x-bc-store-id"] || headers["x-bc-apilimit-remaining"]) return "bigcommerce response header";
      const m = firstMarker(lower, ["cdn11.bigcommerce.com", "bigcommerce.com/s-", "data-content-region", "bcdata", "stencil-utils"]);
      return m ? `bigcommerce marker: ${m}` : null;
    },
  },
  {
    platform: "godaddy",
    test: ({ html, lower }) => {
      const gen = metaGenerator(html);
      if (gen.includes("godaddy") || gen.includes("starfield")) return "meta generator GoDaddy";
      const m = firstMarker(lower, ["img1.wsimg.com", "wsimg.com/", "websitebuilder.godaddy", "godaddysites.com"]);
      return m ? `godaddy marker: ${m}` : null;
    },
  },
  {
    platform: "magento",
    test: ({ lower, headers }) => {
      if (headers["x-magento-cache-debug"] || headers["x-magento-tags"]) return "magento response header";
      const m = firstMarker(lower, ["text/x-magento-init", "data-mage-init", "mage/cookies", "magento_ui", "/static/version", "var require = {\"baseurl\""]);
      return m ? `magento marker: ${m}` : null;
    },
  },
  {
    platform: "framer",
    test: ({ html, lower }) => {
      if (metaGenerator(html).startsWith("framer")) return "meta generator Framer";
      const m = firstMarker(lower, ["framerusercontent.com", "data-framer-", "framer.com/m/"]);
      return m ? `framer marker: ${m}` : null;
    },
  },
  {
    platform: "nextjs",
    test: ({ lower, headers }) => {
      if ((headers["x-powered-by"] ?? "").toLowerCase().includes("next.js")) return "x-powered-by Next.js";
      const m = firstMarker(lower, ["__next_data__", "/_next/static/", "id=\"__next\""]);
      return m ? `nextjs marker: ${m}` : null;
    },
  },
];

/** A Shopify CDN image alone (headless storefronts use it) is only a weak hint. */
const SHOPIFY_CDN_ONLY = "cdn.shopify.com/s/files";

export function detectPlatform(html: string, headers: Record<string, string> = {}): PlatformGuess {
  const h: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers ?? {})) h[k.toLowerCase()] = String(v);
  const src = typeof html === "string" ? html : "";
  const lower = src.slice(0, 800_000).toLowerCase();
  const ctx: Ctx = { html: src.slice(0, 800_000), lower, headers: h };

  for (const rule of RULES) {
    const basis = rule.test(ctx);
    if (basis) return { platform: rule.platform, basis };
  }
  if (lower.includes(SHOPIFY_CDN_ONLY)) return { platform: "shopify", basis: "shopify marker: cdn.shopify.com assets only (weak signal)" };
  return {};
}

/**
 * The same detection from what a crawl keeps about each page (links, third-party hosts, images, visible text),
 * for measurements saved without their page source. Only a concrete signature counts, and the basis names it.
 */
export function platformFromSignals(
  pages: Array<{ links: { external: Array<{ href: string }> }; tech: { platform?: string; thirdPartyHosts: string[] }; og: { image?: string }; textSample: string }>,
): PlatformGuess {
  const own = pages.find((p) => p.tech.platform)?.tech.platform;
  if (own) return { platform: own, basis: "detected on the page source" };
  const seen = new Set<string>();
  for (const p of pages) {
    for (const h of p.tech.thirdPartyHosts) seen.add(h.toLowerCase());
    for (const l of p.links.external) {
      try {
        seen.add(new URL(l.href).hostname.toLowerCase());
      } catch {
        // an unparseable link is not a signature
      }
    }
    if (p.og.image) seen.add(p.og.image.toLowerCase());
  }
  const joined = [...seen].join(" ");
  const marker = DASHERY_MARKERS.find((m) => joined.includes(m.replace(/^\//, "")));
  if (marker) return { platform: "dashery", basis: `dashery storefront marker: ${marker}` };
  if (pages.some((p) => /\bDashery,\s+operated by\b/i.test(p.textSample))) return { platform: "dashery", basis: "the store's own privacy policy names Dashery, operated by TeePublic" };
  return {};
}

/** Platforms where the owner works inside a hosted storefront and cannot change page templates, response headers, or the help and legal pages. */
export const HOSTED_STOREFRONT_PLATFORMS: ReadonlySet<string> = new Set(["dashery"]);
/**
 * Hosts a platform itself serves a store's pages, images, scripts and checkout from. They are part of the store, not an
 * add-on the owner chose, so a "third-party" measure should not charge the store for them. The same lens applies to every
 * platform listed; a platform not listed has none set aside. Registrable domains: a subdomain matches too.
 */
export const PLATFORM_OWN_HOSTS: Readonly<Record<string, readonly string[]>> = {
  shopify: ["shopify.com", "shopifycdn.com", "shopifycloud.com", "shopifysvc.com", "myshopify.com", "shop.app"],
  dashery: ["teepublic.com", "res.cloudinary.com"],
  wix: ["wix.com", "wixstatic.com", "parastorage.com", "wixapps.net"],
  squarespace: ["squarespace.com", "squarespace-cdn.com", "sqspcdn.com"],
  bigcommerce: ["bigcommerce.com", "mybigcommerce.com"],
  webflow: ["webflow.com", "webflow.io", "website-files.com"],
};
export function isPlatformOwnedHost(platform: string | undefined, host: string): boolean {
  const owned = platform ? PLATFORM_OWN_HOSTS[platform] : undefined;
  if (!owned) return false;
  const h = host.toLowerCase();
  return owned.some((d) => h === d || h.endsWith(`.${d}`));
}

/** Platforms whose items are made when they are ordered, so there is no stock to report and a stock status does not apply. */
export const MADE_TO_ORDER_PLATFORMS: ReadonlySet<string> = new Set(["dashery"]);
export const platformLabel = (platform: string): string => (platform === "dashery" ? "Dashery (a hosted print-on-demand storefront run by TeePublic)" : platform);
