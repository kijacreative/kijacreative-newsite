/**
 * Price book for every paid provider call, used ONLY for budgeting and the usage ledger.
 *
 * - Prices are estimates. A provider that returns its own cost figure (DataForSEO `cost`)
 *   reports that as the actual cost with `estimated: false`; everything else is recorded
 *   as `estimated: true`.
 * - `verifiedOn` is the date a person or agent last confirmed the figure against an
 *   official source, or `null` when it could not be confirmed. A `null` price is a
 *   placeholder for budgeting and must not be quoted to a customer as fact.
 * - Where a figure was confirmed through a web-search summary of an official page
 *   (the page itself was not reachable from the build sandbox) the `note` says so.
 *
 * Pricing changes without notice: re-verify before changing any customer-facing quote.
 */

export type PriceEntry = {
  provider: string;
  operation: string;
  /** What `usd` is per, for example "SERP page (10 results)" or "1M input tokens". */
  unit: string;
  usd: number;
  verifiedOn: string | null;
  source: string;
  note?: string;
};

/** Date of the verification pass that produced the dated entries below. */
const PASS = "2026-12-07";
const SUMMARY_NOTE = "Confirmed from a web-search summary of the official page; the page itself could not be fetched from the build sandbox.";

/** Operation names, shared between provider code and the price book so a typo cannot slip through. */
export const PRICE_OPS = {
  dfsSerpOrganic: "serp.google.organic.live.advanced",
  dfsSerpAiOverviewAddon: "serp.google.organic.live.advanced.ai_overview_addon",
  dfsSerpAiMode: "serp.google.ai_mode.live.advanced",
  dfsRankedKeywordsTask: "labs.google.ranked_keywords.live.task",
  dfsRankedKeywordsItem: "labs.google.ranked_keywords.live.item",
  dfsSearchVolume: "keywords_data.google_ads.search_volume.live",
  dfsBacklinksSummary: "backlinks.summary.live",
  dfsBacklinksRow: "backlinks.summary.live.row",
  openaiWebSearchCall: "responses.web_search.call",
  perplexityRequestLow: "chat.sonar.request_low_context",
} as const;

export const anthropicOp = (model: string, direction: "input" | "output"): string => `messages:${model}:${direction}`;
export const openaiTokenOp = (model: string, direction: "input" | "output"): string => `responses:${model}:${direction}`;
export const perplexityTokenOp = (model: string, direction: "input" | "output"): string => `chat:${model}:${direction}`;

const DATAFORSEO: PriceEntry[] = [
  {
    provider: "dataforseo",
    operation: PRICE_OPS.dfsSerpOrganic,
    unit: "SERP page (10 results; depth 100 bills as 10 pages)",
    usd: 0.002,
    verifiedOn: PASS,
    source: "https://dataforseo.com/pricing/serp/google-organic-serp-api",
    note: `Live mode. Standard queue is $0.0006 and Priority $0.0012 per page but are not used (live is needed). Location, language and device do not change the price. ${SUMMARY_NOTE}`,
  },
  {
    provider: "dataforseo",
    operation: PRICE_OPS.dfsSerpAiOverviewAddon,
    unit: "request using load_async_ai_overview",
    usd: 0.002,
    verifiedOn: null,
    source: "https://docs.dataforseo.com/v3/serp/google/organic/live/advanced/",
    note: "NOT VERIFIED. DataForSEO says paid add-on parameters raise the cost of a request; the exact figure for load_async_ai_overview was not confirmed, so one extra base SERP page is assumed for budgeting. The response cost field is the actual figure.",
  },
  {
    provider: "dataforseo",
    operation: PRICE_OPS.dfsSerpAiMode,
    unit: "AI Mode results page",
    usd: 0.004,
    verifiedOn: PASS,
    source: "https://dataforseo.com/pricing/serp/google-ai-mode-serp-api",
    note: `Live mode. Standard queue is cheaper but slow. ${SUMMARY_NOTE}`,
  },
  {
    provider: "dataforseo",
    operation: PRICE_OPS.dfsRankedKeywordsTask,
    unit: "task",
    usd: 0.01,
    verifiedOn: null,
    source: "https://dataforseo.com/pricing/dataforseo-labs/dataforseo-google-api",
    note: "NOT VERIFIED. Only a non-production mirror of the pricing page listed 'price per task $0.01 + price per item $0.0001' for Labs endpoints that have no own row; the ranked keywords row itself was not seen. Budget placeholder only.",
  },
  {
    provider: "dataforseo",
    operation: PRICE_OPS.dfsRankedKeywordsItem,
    unit: "returned keyword item",
    usd: 0.0001,
    verifiedOn: null,
    source: "https://dataforseo.com/pricing/dataforseo-labs/dataforseo-google-api",
    note: "NOT VERIFIED. See the task entry.",
  },
  {
    provider: "dataforseo",
    operation: PRICE_OPS.dfsSearchVolume,
    unit: "task (up to 1000 keywords)",
    usd: 0.09,
    verifiedOn: PASS,
    source: "https://dataforseo.com/pricing/keywords-data/google-ads",
    note: `Live mode (standard queue is $0.06 but takes 1 to 3 hours). Limit of 12 Google Ads live requests per minute per account. ${SUMMARY_NOTE}`,
  },
  {
    provider: "dataforseo",
    operation: PRICE_OPS.dfsBacklinksSummary,
    unit: "request",
    usd: 0.024,
    verifiedOn: PASS,
    source: "https://dataforseo.com/pricing/backlinks/backlinks",
    note: `Most current pages list $0.024 per request plus $0.000036 per row; older pages list $0.02 and $0.00003. The Backlinks API needs its own subscription (a $100 minimum monthly commitment was reported, usable across DataForSEO APIs). ${SUMMARY_NOTE}`,
  },
  {
    provider: "dataforseo",
    operation: PRICE_OPS.dfsBacklinksRow,
    unit: "returned row",
    usd: 0.000036,
    verifiedOn: PASS,
    source: "https://dataforseo.com/pricing/backlinks/backlinks",
    note: `The summary endpoint returns one row. ${SUMMARY_NOTE}`,
  },
];

const ANTHROPIC_SOURCE = "https://platform.claude.com/docs/en/about-claude/pricing";
const ANTHROPIC_VERIFIED = "2026-11-03";
const ANTHROPIC_NOTE = "From the Anthropic claude-api reference model table cached on 2026-11-03 (first-party API rates); not re-fetched live in this pass.";
const ANTHROPIC: PriceEntry[] = [
  { provider: "anthropic", operation: anthropicOp("claude-haiku-5-5", "input"), unit: "1M input tokens", usd: 0.1, verifiedOn: ANTHROPIC_VERIFIED, source: ANTHROPIC_SOURCE, note: `Prompts up to 100K tokens; above that the rate is $0.50 input and $2.50 output. Our requests stay far below 100K. ${ANTHROPIC_NOTE}` },
  { provider: "anthropic", operation: anthropicOp("claude-haiku-5-5", "output"), unit: "1M output tokens", usd: 0.5, verifiedOn: ANTHROPIC_VERIFIED, source: ANTHROPIC_SOURCE, note: `Output tokens include adaptive thinking tokens. ${ANTHROPIC_NOTE}` },
  { provider: "anthropic", operation: anthropicOp("claude-sonnet-5-5", "input"), unit: "1M input tokens", usd: 2, verifiedOn: ANTHROPIC_VERIFIED, source: ANTHROPIC_SOURCE, note: ANTHROPIC_NOTE },
  { provider: "anthropic", operation: anthropicOp("claude-sonnet-5-5", "output"), unit: "1M output tokens", usd: 10, verifiedOn: ANTHROPIC_VERIFIED, source: ANTHROPIC_SOURCE, note: ANTHROPIC_NOTE },
  { provider: "anthropic", operation: anthropicOp("claude-opus-5-5", "input"), unit: "1M input tokens", usd: 4, verifiedOn: ANTHROPIC_VERIFIED, source: ANTHROPIC_SOURCE, note: ANTHROPIC_NOTE },
  { provider: "anthropic", operation: anthropicOp("claude-opus-5-5", "output"), unit: "1M output tokens", usd: 20, verifiedOn: ANTHROPIC_VERIFIED, source: ANTHROPIC_SOURCE, note: ANTHROPIC_NOTE },
];

const OPENAI: PriceEntry[] = [
  {
    provider: "openai",
    operation: openaiTokenOp("gpt-5.4-mini", "input"),
    unit: "1M input tokens",
    usd: 0.75,
    verifiedOn: PASS,
    source: "https://developers.openai.com/api/docs/models/gpt-5.4-mini",
    note: `Cached input is $0.075. Newest mini model found in this pass; no newer mini was seen. ${SUMMARY_NOTE}`,
  },
  {
    provider: "openai",
    operation: openaiTokenOp("gpt-5.4-mini", "output"),
    unit: "1M output tokens",
    usd: 4.5,
    verifiedOn: PASS,
    source: "https://developers.openai.com/api/docs/models/gpt-5.4-mini",
    note: `Output tokens include hidden reasoning tokens. ${SUMMARY_NOTE}`,
  },
  {
    provider: "openai",
    operation: PRICE_OPS.openaiWebSearchCall,
    unit: "web search tool call",
    usd: 0.01,
    verifiedOn: PASS,
    source: "https://developers.openai.com/api/docs/pricing",
    note: `$10 per 1,000 calls, plus search content tokens billed at model rates. One response can trigger several searches. A forum thread reported a $25 per 1,000 figure for the older preview tool on non-reasoning models. ${SUMMARY_NOTE}`,
  },
];

const PERPLEXITY_NOTE =
  "NOT VERIFIED against the official page: figures come from third-party price trackers and a search summary. One tracker reported lifecycle changes for the Sonar chat-completions API, also unverified.";
const PERPLEXITY: PriceEntry[] = [
  { provider: "perplexity", operation: perplexityTokenOp("sonar", "input"), unit: "1M input tokens", usd: 1, verifiedOn: null, source: "https://docs.perplexity.ai/getting-started/pricing", note: PERPLEXITY_NOTE },
  { provider: "perplexity", operation: perplexityTokenOp("sonar", "output"), unit: "1M output tokens", usd: 1, verifiedOn: null, source: "https://docs.perplexity.ai/getting-started/pricing", note: PERPLEXITY_NOTE },
  {
    provider: "perplexity",
    operation: PRICE_OPS.perplexityRequestLow,
    unit: "request (low search context)",
    usd: 0.005,
    verifiedOn: null,
    source: "https://docs.perplexity.ai/getting-started/pricing",
    note: `Medium and high search context are reported at $0.008 and $0.012. ${PERPLEXITY_NOTE}`,
  },
];

/* ========================================================================== */
/* GOOGLE_* SECTION: owned by the Google provider agent.                       */
/* No Google entries are defined here. Add PriceEntry rows to this array and   */
/* they are picked up by PRICEBOOK, estimateUsd and listPrices automatically.  */
/* ========================================================================== */
export const GOOGLE_PRICEBOOK: PriceEntry[] = [];

export const PRICEBOOK: readonly PriceEntry[] = [...DATAFORSEO, ...ANTHROPIC, ...OPENAI, ...PERPLEXITY, ...GOOGLE_PRICEBOOK];

export function findPrice(provider: string, operation: string): PriceEntry | undefined {
  return PRICEBOOK.find((p) => p.provider === provider && p.operation === operation);
}

/**
 * usd * units, rounded to 8 decimals. Throws for an operation that is not in the book:
 * that is a programming error caught by tests, never silently priced at zero.
 */
export function estimateUsd(provider: string, operation: string, units: number): number {
  const entry = findPrice(provider, operation);
  if (!entry) throw new Error(`No price for ${provider}/${operation}`);
  if (!Number.isFinite(units) || units < 0) throw new Error(`Invalid unit count for ${provider}/${operation}`);
  return Math.round(entry.usd * units * 1e8) / 1e8;
}

export function listPrices(): readonly PriceEntry[] {
  return PRICEBOOK;
}
