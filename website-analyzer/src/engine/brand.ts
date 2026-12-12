/**
 * The one place the public product name and the identifiers derived from it live.
 *
 * Renaming the product is an edit to this file. Anything a third party sees (the crawler's
 * user agent, the robots.txt token, the CRM source label and tag, the page title) is built
 * from these values so the pieces cannot drift apart.
 *
 * Deliberately NOT here: the score name ("KIJA Digital Growth Score") and the methodology
 * version, because those are part of the published methodology rather than the app brand.
 */

/** Public product name, as shown in page titles and headings. */
export const PRODUCT_NAME = "Kija Signal Test";

/** Name of the company that runs the product. */
export const COMPANY_NAME = "Kija Creative";

/**
 * Crawler identity. The token must be a single word of letters and digits so it can be
 * matched in robots.txt (RFC 9309 product tokens), and it is what site owners see in logs.
 */
export const BOT_PRODUCT_TOKEN = "KijaSignalTestBot";
export const BOT_VERSION = "1.0";
export const BOT_TOKEN = `${BOT_PRODUCT_TOKEN}/${BOT_VERSION}`;

/**
 * Where a site owner can read what the crawler does and how to block it. It must be a page this app really serves, so it
 * names the host the app is deployed on (PUBLIC_BASE_URL). Change the two together if the host name ever changes.
 */
export const BOT_INFO_URL = "https://kijacreative-analyzer.vercel.app/bot";
export const BOT_USER_AGENT = `${BOT_TOKEN} (+${BOT_INFO_URL})`;

/** What a CRM contact shows as its source, and the tag that marks contacts we created. */
export const CRM_SOURCE_LABEL = PRODUCT_NAME;
export const CRM_PRODUCT_TAG = "kija-signal-test";
