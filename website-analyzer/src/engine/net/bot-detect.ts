/**
 * Recognise bot-protection challenges and block pages so the fetcher can
 * report `blocked_by_site` instead of treating an interstitial as content.
 *
 * Detection is conservative on successful responses (only markers that appear
 * on challenge pages and nowhere else) and broader on 401/403/429/503, where
 * the status already says the site is refusing us. We never try to get past a
 * challenge: this module only classifies.
 */

export type BotVendor = "cloudflare" | "akamai" | "perimeterx" | "datadome" | "imperva" | "sucuri" | "recaptcha" | "hcaptcha" | "generic";

export type BotChallengeInput = {
  status: number;
  headers: Record<string, string | readonly string[] | undefined>;
  /** First part of the decoded body. Only the first 64 KiB is examined. */
  bodySnippet?: string;
  /** Full decoded body length when known, used to tell tiny interstitials from real pages. */
  bodyBytes?: number;
};

export type BotChallengeResult = { challenged: boolean; vendor?: BotVendor; signal?: string };

type Ctx = {
  status: number;
  h: Record<string, string>;
  body: string;
  title: string;
  length: number;
  refusing: boolean;
};

type Rule = { vendor: BotVendor; signal: string; match: (c: Ctx) => boolean };

const SNIPPET_LIMIT = 65_536;
const SMALL_PAGE_CHARS = 30_000;
const TINY_PAGE_CHARS = 4_000;

const has = (c: Ctx, ...needles: string[]): boolean => needles.some((n) => c.body.includes(n));
const header = (c: Ctx, name: string): string => c.h[name] ?? "";

/** Titles that open a verification gate. Anchored at the start so a page that merely discusses captchas does not match. */
const GATE_TITLE =
  /^(are you (a )?(robot|human|bot)|verify (that )?you are|verifying you are|please (verify|complete|confirm|solve)|security check|bot check|robot check|human verification|captcha (challenge|required|check|verification)|one more step|checking (your browser|if the site))/;

const HUMAN_PHRASES: readonly string[] = Object.freeze([
  "verify you are human",
  "verify that you are human",
  "verifying you are human",
  "confirm you are a human",
  "are you a robot",
  "are you human",
  "unusual traffic from your computer network",
  "checking your browser before accessing",
  "needs to review the security of your connection",
  "complete the security check to access",
  "enable javascript and cookies to continue",
]);

const RULES: readonly Rule[] = Object.freeze([
  // Cloudflare
  { vendor: "cloudflare", signal: "cf-mitigated: challenge header", match: (c) => header(c, "cf-mitigated").includes("challenge") },
  { vendor: "cloudflare", signal: 'page title "Just a moment..."', match: (c) => c.title.startsWith("just a moment") },
  { vendor: "cloudflare", signal: 'page title "Attention Required! | Cloudflare"', match: (c) => c.title.includes("attention required! | cloudflare") },
  { vendor: "cloudflare", signal: "Cloudflare challenge markers (cf-chl)", match: (c) => has(c, "cf_chl_opt", "__cf_chl_", "cf-chl-", "cf-browser-verification") },
  {
    vendor: "cloudflare",
    signal: "Cloudflare block page",
    match: (c) => c.refusing && (header(c, "server").includes("cloudflare") || "cf-ray" in c.h) && has(c, "cloudflare ray id", "cf-error-details"),
  },

  // Akamai
  { vendor: "akamai", signal: "Akamai error reference (errors.edgesuite.net)", match: (c) => c.refusing && has(c, "errors.edgesuite.net") },
  {
    vendor: "akamai",
    signal: "Akamai Access Denied page",
    match: (c) => c.refusing && c.title.includes("access denied") && (header(c, "server").includes("akamai") || has(c, "reference&#32;&#35;", "reference #")),
  },
  { vendor: "akamai", signal: "Akamai Bot Manager challenge", match: (c) => has(c, "/_sec/cp_challenge", "bm-verify") },

  // PerimeterX / HUMAN
  { vendor: "perimeterx", signal: "PerimeterX captcha markers", match: (c) => has(c, "px-captcha", "_pxcaptcha", "captcha.px-cdn.net") },
  { vendor: "perimeterx", signal: "PerimeterX press and hold challenge", match: (c) => has(c, "press & hold", "press &amp; hold") && has(c, "human") },
  { vendor: "perimeterx", signal: "PerimeterX block page title", match: (c) => c.title === "access to this page has been denied" },

  // DataDome
  { vendor: "datadome", signal: "DataDome captcha delivery", match: (c) => has(c, "captcha-delivery.com") },
  { vendor: "datadome", signal: "x-datadome-cid header", match: (c) => "x-datadome-cid" in c.h },
  { vendor: "datadome", signal: "DataDome block page", match: (c) => c.refusing && has(c, "datadome") },

  // Imperva / Incapsula (and Distil)
  { vendor: "imperva", signal: "Incapsula incident id", match: (c) => has(c, "incapsula incident id") },
  { vendor: "imperva", signal: "Incapsula resource interstitial", match: (c) => has(c, "_incapsula_resource") && (c.refusing || c.length <= TINY_PAGE_CHARS) },
  { vendor: "imperva", signal: 'page title "Pardon Our Interruption"', match: (c) => c.title.includes("pardon our interruption") },

  // Sucuri
  { vendor: "sucuri", signal: "Sucuri website firewall page", match: (c) => c.title.includes("sucuri website firewall") || has(c, "sucuri website firewall") },
  {
    vendor: "sucuri",
    signal: "Sucuri firewall response headers",
    match: (c) => c.refusing && ("x-sucuri-id" in c.h || header(c, "server").includes("sucuri")),
  },

  // Captcha interstitials on refusing statuses
  { vendor: "hcaptcha", signal: "hCaptcha on a refusing response", match: (c) => c.refusing && has(c, "hcaptcha", "h-captcha") },
  { vendor: "recaptcha", signal: "reCAPTCHA on a refusing response", match: (c) => c.refusing && has(c, "recaptcha") },
  { vendor: "generic", signal: "captcha text on a refusing response", match: (c) => c.refusing && has(c, "captcha") },
  { vendor: "generic", signal: "human verification text on a refusing response", match: (c) => c.refusing && has(c, ...HUMAN_PHRASES) },

  // Small interstitial pages that return 2xx but are only a captcha gate. A real page with a captcha widget is
  // large and has a normal title, so it does not match.
  {
    vendor: "hcaptcha",
    signal: "small hCaptcha interstitial page",
    match: (c) => isSmallGate(c) && has(c, "hcaptcha", "h-captcha"),
  },
  {
    vendor: "recaptcha",
    signal: "small reCAPTCHA interstitial page",
    match: (c) => isSmallGate(c) && has(c, "recaptcha"),
  },
  {
    vendor: "generic",
    signal: "small human verification interstitial page",
    match: (c) => isSmallGate(c) && (has(c, "captcha") || has(c, ...HUMAN_PHRASES)),
  },
]);

function isSmallGate(c: Ctx): boolean {
  return !c.refusing && c.length <= SMALL_PAGE_CHARS && GATE_TITLE.test(c.title);
}

function normalizeHeaders(headers: BotChallengeInput["headers"]): Record<string, string> {
  const out = Object.create(null) as Record<string, string>;
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (value === undefined) continue;
    out[name.toLowerCase()] = (Array.isArray(value) ? value.join(", ") : String(value)).toLowerCase();
  }
  return out;
}

function extractTitle(body: string): string {
  const match = /<title[^>]*>([\s\S]{0,300}?)<\/title>/.exec(body);
  if (!match) return "";
  return match[1].replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

export function detectBotChallenge(input: BotChallengeInput): BotChallengeResult {
  const body = (input.bodySnippet ?? "").slice(0, SNIPPET_LIMIT).toLowerCase();
  const ctx: Ctx = {
    status: input.status,
    h: normalizeHeaders(input.headers),
    body,
    title: extractTitle(body),
    length: input.bodyBytes ?? body.length,
    refusing: input.status === 401 || input.status === 403 || input.status === 429 || input.status === 503,
  };
  for (const rule of RULES) {
    if (rule.match(ctx)) return { challenged: true, vendor: rule.vendor, signal: rule.signal };
  }
  return { challenged: false };
}
