/**
 * AiSearchProvider: API-SIMULATED visibility testing. Every answer produced here has
 * `mode: "api_simulated"`. That is a measurement made by calling a vendor API (or a vendor's scrape
 * of Google), and it can differ from what real consumers see in the product. It is never labelled
 * "consumer_observed"; observed answers come from the manual import path (ai-import.ts).
 *
 * Platforms:
 *  - chatgpt: OpenAI Responses API with the web_search tool (OPENAI_API_KEY, model GI_OPENAI_MODEL,
 *    default "gpt-5.4-mini", the newest mini model found when this was written). Text comes from the
 *    output_text parts of the message output; citations from their url_citation annotations.
 *  - perplexity: Perplexity chat completions (PERPLEXITY_API_KEY, model GI_PERPLEXITY_MODEL, default
 *    "sonar"). Citations from `search_results` and `citations`.
 *  - google_ai_overview: DataForSEO Google organic live advanced with load_async_ai_overview, taking
 *    the ai_overview item and its references. Reuses DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD. When
 *    Google shows no AI Overview the result is unavailable("no_data"): absence is not evidence about
 *    other queries, places or users.
 *  - google_ai_mode: DataForSEO Google AI Mode live advanced (/serp/google/ai_mode/live/advanced).
 *  - copilot: there is NO public consumer API. The provider answers unavailable("unsupported") and the
 *    supported path is a manual import of observed answers (ai-import.ts, mode "consumer_observed" or
 *    "manual_import"). gemini, claude and other are likewise not simulated here.
 *
 * The answer text is UNTRUSTED third-party output. Nothing in this module interprets it: it is
 * sanitised (control, zero-width, bidi and tag characters removed), capped at 6,000 characters and
 * stored. It is never executed, fetched or used as instructions; citation URLs are never fetched.
 *
 * Geo: OpenAI and Perplexity accept an approximate user location. It is applied only when the geo
 * string ends in a country the module recognises ("Austin,Texas,United States" => US/Texas/Austin);
 * otherwise `geo` is left off the answer rather than claiming a location that was not applied.
 * The Google platforms always apply a location (default "United States") and report it.
 */
import { failed, ok, unavailable, type ProviderResult } from "../core/provenance";
import type { AiAnswer, AiPlatform, Device } from "../core/evidence-kinds";
import { ANSWER_TEXT_MAX_CHARS, citationFromUrl, sanitizeAnswerText } from "./ai-mentions";
import { withBudget } from "./budget-helpers";
import { DATAFORSEO_ENV, languageCode, mapLocation, missingDataForSeoEnv, osForDevice, runDataForSeoTask, type DataForSeoOptions, type DfsMapResult } from "./dataforseo";
import { classifyHttpFailure, networkFailure, providerFetch, type ProviderHttpResponse } from "./http";
import { PRICE_OPS, estimateUsd, findPrice, openaiTokenOp, perplexityTokenOp } from "./pricebook";
import type { AiSearchProvider, ProviderContext, ProviderStatus } from "./types";

export { ANSWER_TEXT_MAX_CHARS, sanitizeAnswerText } from "./ai-mentions";

export const AI_SEARCH_PLATFORMS: AiPlatform[] = ["chatgpt", "perplexity", "google_ai_overview", "google_ai_mode"];
export const COPILOT_UNSUPPORTED_MESSAGE = "Copilot has no public API. Use a manual import of observed answers.";

export const OPENAI_BASE_URL = "https://api.openai.com";
export const PERPLEXITY_BASE_URL = "https://api.perplexity.ai";
export const DEFAULT_OPENAI_MODEL = "gpt-5.4-mini";
export const DEFAULT_PERPLEXITY_MODEL = "sonar";

export type AiSearchOptions = {
  env?: Record<string, string | undefined>;
  /** Overrides every vendor base URL (tests). Paths: /v1/responses, /chat/completions, and the DataForSEO paths. */
  baseUrl?: string;
  /** Overrides one vendor's base URL. Wins over `baseUrl`. */
  baseUrls?: Partial<Record<"openai" | "perplexity" | "dataforseo", string>>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Language and device used for the Google platforms. */
  language?: string;
  device?: Device;
};

type Ask = Parameters<AiSearchProvider["ask"]>[0];
type AnswerData = Omit<AiAnswer, "mentions">;

const MAX_PROMPT_CHARS = 2000;
const MAX_CITATIONS = 50;
const OPENAI_MAX_OUTPUT_TOKENS = 3000;
const PERPLEXITY_MAX_OUTPUT_TOKENS = 1500;
/** Budget reservation allowances (the real cost is recorded after the call). */
const OPENAI_RESERVE = { inputTokens: 10_000, outputTokens: OPENAI_MAX_OUTPUT_TOKENS, searches: 3 };
const PERPLEXITY_RESERVE = { inputTokens: 4_000, outputTokens: PERPLEXITY_MAX_OUTPUT_TOKENS };

/* --------------------------------- JSON helpers --------------------------------- */

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const asString = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);
const asNumber = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

type Citation = AnswerData["citations"][number];

class CitationSet {
  private readonly seen = new Set<string>();
  readonly list: Citation[] = [];
  add(url: unknown, title?: unknown): void {
    if (this.list.length >= MAX_CITATIONS) return;
    const c = citationFromUrl(cleanTrackingParam(url), title);
    if (!c || this.seen.has(c.url)) return;
    this.seen.add(c.url);
    this.list.push(c);
  }
}

/** OpenAI appends ?utm_source=openai to cited URLs; that tracking parameter is not part of the page address. */
function cleanTrackingParam(url: unknown): unknown {
  if (typeof url !== "string") return url;
  try {
    const u = new URL(url);
    if (u.searchParams.get("utm_source") === "openai") {
      u.searchParams.delete("utm_source");
      return u.toString();
    }
  } catch {
    /* citationFromUrl rejects it */
  }
  return url;
}

/* ------------------------------------- geo ------------------------------------- */

const COUNTRY_CODES: Record<string, string> = {
  "united states": "US", usa: "US", us: "US", "united kingdom": "GB", uk: "GB", gb: "GB", canada: "CA", australia: "AU", "new zealand": "NZ", ireland: "IE", germany: "DE", france: "FR",
  spain: "ES", italy: "IT", netherlands: "NL", india: "IN", singapore: "SG", mexico: "MX", brazil: "BR", japan: "JP", "south africa": "ZA", "united arab emirates": "AE",
};

export type ApproxLocation = { country: string; region?: string; city?: string };

export function parseApproxLocation(geo: string | undefined): ApproxLocation | null {
  if (!geo) return null;
  const parts = geo.split(",").map((p) => p.trim()).filter(Boolean);
  const last = parts[parts.length - 1];
  if (!last) return null;
  const country = COUNTRY_CODES[last.toLowerCase()] ?? (/^[A-Za-z]{2}$/.test(last) ? last.toUpperCase() : undefined);
  if (!country) return null;
  const out: ApproxLocation = { country };
  if (parts.length >= 2) out.region = parts[parts.length - 2];
  if (parts.length >= 3) out.city = parts[0];
  return out;
}

/* ------------------------------------ provider ------------------------------------ */

export function createAiSearchProvider(opts: AiSearchOptions = {}): AiSearchProvider {
  const env = () => opts.env ?? process.env;
  const base = (which: "openai" | "perplexity" | "dataforseo", fallback: string) => (opts.baseUrls?.[which] ?? opts.baseUrl ?? fallback).replace(/\/+$/, "");

  const answer = (args: Ask, ctx: ProviderContext, provider: string, text: string, citations: Citation[], extra: { model?: string; geo?: string }): AnswerData => ({
    platform: args.platform,
    mode: "api_simulated",
    provider,
    ...(extra.model ? { model: extra.model } : {}),
    prompt: args.prompt,
    promptIntent: args.promptIntent,
    ...(extra.geo ? { geo: extra.geo } : {}),
    timestamp: ctx.now(),
    repeatIndex: args.repeatIndex,
    answerText: sanitizeAnswerText(text, ANSWER_TEXT_MAX_CHARS),
    citations,
  });

  /* ------------------------------- ChatGPT (OpenAI) ------------------------------- */
  async function askChatGpt(args: Ask, ctx: ProviderContext): Promise<ProviderResult<AnswerData>> {
    const apiKey = env().OPENAI_API_KEY?.trim();
    if (!apiKey) return unavailable("openai", "no_credentials", "OpenAI is not configured: set OPENAI_API_KEY on the server.");
    const model = env().GI_OPENAI_MODEL?.trim() || DEFAULT_OPENAI_MODEL;
    const location = parseApproxLocation(args.geo);
    const body = {
      model,
      input: args.prompt,
      tools: [{ type: "web_search", ...(location ? { user_location: { type: "approximate", ...location } } : {}) }],
      max_output_tokens: OPENAI_MAX_OUTPUT_TOKENS,
      store: false,
    };
    const priceKey = findPrice("openai", openaiTokenOp(model, "input")) && findPrice("openai", openaiTokenOp(model, "output")) ? model : DEFAULT_OPENAI_MODEL;
    const tokenCost = (inTok: number, outTok: number) => estimateUsd("openai", openaiTokenOp(priceKey, "input"), inTok / 1e6) + estimateUsd("openai", openaiTokenOp(priceKey, "output"), outTok / 1e6);
    const searchCost = (n: number) => estimateUsd("openai", PRICE_OPS.openaiWebSearchCall, n);
    const reserve = tokenCost(OPENAI_RESERVE.inputTokens, OPENAI_RESERVE.outputTokens) + searchCost(OPENAI_RESERVE.searches);
    const secrets = [apiKey];

    return withBudget<AnswerData>(ctx, { provider: "openai", operation: "responses.web_search", capability: "ai_visibility", estimatedUsd: reserve, units: 1 }, async () => {
      let res: ProviderHttpResponse;
      try {
        res = await providerFetch({ url: `${base("openai", OPENAI_BASE_URL)}/v1/responses`, method: "POST", headers: { authorization: `Bearer ${apiKey}` }, body, timeoutMs: opts.timeoutMs ?? 90_000, signal: ctx.signal, secrets, fetchImpl: opts.fetchImpl });
      } catch (e) {
        return { result: networkFailure("openai", e, secrets), costUsd: 0, estimated: true, units: 1 };
      }
      if (!res.ok) return { result: classifyHttpFailure("openai", res, secrets), costUsd: 0, estimated: true, units: 1 };
      if (res.json === null) return { result: failed("openai", "OpenAI returned a response that is not valid JSON.", true), costUsd: 0, estimated: true, units: 1 };
      const json = res.json;
      if (!isRecord(json)) return { result: failed("openai", "OpenAI returned an unexpected response shape.", false), costUsd: 0, estimated: true, units: 1 };

      const output = asArray(json.output);
      const usage = isRecord(json.usage) ? json.usage : {};
      const inTok = asNumber(usage.input_tokens) ?? OPENAI_RESERVE.inputTokens;
      const outTok = asNumber(usage.output_tokens) ?? 0;
      const searches = output.filter((o) => isRecord(o) && o.type === "web_search_call").length;
      const costUsd = tokenCost(inTok, outTok) + searchCost(searches);
      const done = (result: ProviderResult<never>) => ({ result, costUsd, estimated: true, units: 1 });

      if (json.status === "failed") {
        const code = isRecord(json.error) ? asString(json.error.code) ?? "" : "";
        return done(failed("openai", `OpenAI could not complete the response${code ? ` (${code.slice(0, 60)})` : ""}.`, /server_error|rate_limit|overloaded/i.test(code)));
      }

      let text = "";
      let refused = false;
      const citations = new CitationSet();
      for (const item of output) {
        if (!isRecord(item) || item.type !== "message") continue;
        for (const part of asArray(item.content)) {
          if (!isRecord(part)) continue;
          if (part.type === "refusal") refused = true;
          if (part.type !== "output_text" || typeof part.text !== "string") continue;
          text += (text ? "\n" : "") + part.text;
          for (const ann of asArray(part.annotations)) if (isRecord(ann) && ann.type === "url_citation") citations.add(ann.url, ann.title);
        }
      }
      if (!text.trim()) return done(failed("openai", refused ? "The model declined to answer this prompt." : "OpenAI returned no answer text.", false));

      const notes = ["API-simulated: may differ from what consumers see in ChatGPT."];
      if (json.status === "incomplete") notes.push("The answer was cut off by the output limit.");
      if (!location && args.geo) notes.push("Geo was not applied (country not recognised).");
      if (priceKey !== model) notes.push(`Model is not in the price book; cost estimated at the ${DEFAULT_OPENAI_MODEL} rate.`);
      const actualModel = asString(json.model) ?? model;
      return {
        result: ok(
          answer(args, ctx, "openai", text, citations.list, { model: actualModel, geo: location ? args.geo : undefined }),
          { mode: "live", provider: "openai", collectedAt: ctx.now(), ...(location && args.geo ? { location: args.geo } : {}), method: `API-simulated: OpenAI Responses API (${actualModel}) with the web_search tool`, note: notes.join(" ") },
          { costUsd, units: 1 },
        ),
        costUsd,
        estimated: true,
        units: 1,
      };
    });
  }

  /* ------------------------------- Perplexity ------------------------------- */
  async function askPerplexity(args: Ask, ctx: ProviderContext): Promise<ProviderResult<AnswerData>> {
    const apiKey = env().PERPLEXITY_API_KEY?.trim();
    if (!apiKey) return unavailable("perplexity", "no_credentials", "Perplexity is not configured: set PERPLEXITY_API_KEY on the server.");
    const model = env().GI_PERPLEXITY_MODEL?.trim() || DEFAULT_PERPLEXITY_MODEL;
    const location = parseApproxLocation(args.geo);
    const body = {
      model,
      messages: [{ role: "user", content: args.prompt }],
      max_tokens: PERPLEXITY_MAX_OUTPUT_TOKENS,
      ...(location ? { web_search_options: { user_location: location } } : {}),
    };
    const priceKey = findPrice("perplexity", perplexityTokenOp(model, "input")) && findPrice("perplexity", perplexityTokenOp(model, "output")) ? model : DEFAULT_PERPLEXITY_MODEL;
    const cost = (inTok: number, outTok: number) =>
      estimateUsd("perplexity", perplexityTokenOp(priceKey, "input"), inTok / 1e6) + estimateUsd("perplexity", perplexityTokenOp(priceKey, "output"), outTok / 1e6) + estimateUsd("perplexity", PRICE_OPS.perplexityRequestLow, 1);
    const secrets = [apiKey];

    return withBudget<AnswerData>(ctx, { provider: "perplexity", operation: "chat.completions", capability: "ai_visibility", estimatedUsd: cost(PERPLEXITY_RESERVE.inputTokens, PERPLEXITY_RESERVE.outputTokens), units: 1 }, async () => {
      let res: ProviderHttpResponse;
      try {
        res = await providerFetch({ url: `${base("perplexity", PERPLEXITY_BASE_URL)}/chat/completions`, method: "POST", headers: { authorization: `Bearer ${apiKey}` }, body, timeoutMs: opts.timeoutMs ?? 60_000, signal: ctx.signal, secrets, fetchImpl: opts.fetchImpl });
      } catch (e) {
        return { result: networkFailure("perplexity", e, secrets), costUsd: 0, estimated: true, units: 1 };
      }
      if (!res.ok) return { result: classifyHttpFailure("perplexity", res, secrets), costUsd: 0, estimated: true, units: 1 };
      if (res.json === null) return { result: failed("perplexity", "Perplexity returned a response that is not valid JSON.", true), costUsd: 0, estimated: true, units: 1 };
      const json = res.json;
      if (!isRecord(json)) return { result: failed("perplexity", "Perplexity returned an unexpected response shape.", false), costUsd: 0, estimated: true, units: 1 };

      const usage = isRecord(json.usage) ? json.usage : {};
      const reported = isRecord(usage.cost) ? asNumber(usage.cost.total_cost) : null;
      const costUsd = reported ?? cost(asNumber(usage.prompt_tokens) ?? PERPLEXITY_RESERVE.inputTokens, asNumber(usage.completion_tokens) ?? 0);
      const estimated = reported === null;
      const done = (result: ProviderResult<never>) => ({ result, costUsd, estimated, units: 1 });

      const first = asArray(json.choices)[0];
      const content = isRecord(first) && isRecord(first.message) ? first.message.content : undefined;
      const text = typeof content === "string" ? content : "";
      if (!text.trim()) return done(failed("perplexity", "Perplexity returned no answer text.", false));

      const citations = new CitationSet();
      for (const r of asArray(json.search_results)) if (isRecord(r)) citations.add(r.url, r.title);
      for (const u of asArray(json.citations)) citations.add(u);

      const notes = ["API-simulated: may differ from what consumers see in Perplexity."];
      if (!location && args.geo) notes.push("Geo was not applied (country not recognised).");
      if (priceKey !== model) notes.push(`Model is not in the price book; cost estimated at the ${DEFAULT_PERPLEXITY_MODEL} rate.`);
      const actualModel = asString(json.model) ?? model;
      return {
        result: ok(
          answer(args, ctx, "perplexity", text, citations.list, { model: actualModel, geo: location ? args.geo : undefined }),
          { mode: "live", provider: "perplexity", collectedAt: ctx.now(), ...(location && args.geo ? { location: args.geo } : {}), method: `API-simulated: Perplexity chat completions (${actualModel}) with built-in web search`, note: notes.join(" ") },
          { costUsd, units: 1 },
        ),
        costUsd,
        estimated,
        units: 1,
      };
    });
  }

  /* ------------------------ Google AI Overview and AI Mode (DataForSEO) ------------------------ */
  function askGoogle(args: Ask, ctx: ProviderContext, kind: "overview" | "mode"): Promise<ProviderResult<AnswerData>> {
    const geo = args.geo?.trim() || "United States";
    const location = mapLocation(geo);
    if (!location) return Promise.resolve(failed("dataforseo", "A search location is required.", false));
    const device: Device = opts.device ?? "desktop";
    const common = { keyword: args.prompt, ...location, language_code: languageCode(opts.language ?? "en"), device, os: osForDevice(device) };
    const dfsOptions: DataForSeoOptions = { env: env(), baseUrl: base("dataforseo", "https://api.dataforseo.com/v3"), fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs };
    const label = kind === "overview" ? "Google AI Overview" : "Google AI Mode";

    return runDataForSeoTask<AnswerData>({
      options: dfsOptions,
      ctx,
      capability: "ai_visibility",
      operation: kind === "overview" ? PRICE_OPS.dfsSerpOrganic : PRICE_OPS.dfsSerpAiMode,
      estimatedUsd: kind === "overview" ? estimateUsd("dataforseo", PRICE_OPS.dfsSerpOrganic, 1) + estimateUsd("dataforseo", PRICE_OPS.dfsSerpAiOverviewAddon, 1) : estimateUsd("dataforseo", PRICE_OPS.dfsSerpAiMode, 1),
      units: 1,
      path: kind === "overview" ? "/serp/google/organic/live/advanced" : "/serp/google/ai_mode/live/advanced",
      body: [kind === "overview" ? { ...common, depth: 10, load_async_ai_overview: true } : common],
      provenanceBase: { device, location: geo, method: `API-simulated: ${label} as collected by DataForSEO (a vendor scrape of Google, not a consumer panel observation)` },
      map: (result): DfsMapResult<AnswerData> => {
        const first = result[0];
        const items = isRecord(first) ? asArray(first.items) : [];
        const block = items.find((i): i is Json => isRecord(i) && (i.type === "ai_overview" || (kind === "mode" && typeof i.markdown === "string"))) ?? (kind === "mode" && isRecord(first) && typeof first.markdown === "string" ? first : undefined);
        if (!block) {
          return {
            kind: "fail",
            failure: unavailable("dataforseo", "no_data", `${label} did not appear for this prompt, location and device. That says nothing about other prompts, places or users.`),
          };
        }
        const elements = asArray(block.items).filter(isRecord);
        const text =
          asString(block.markdown) ??
          elements
            .map((e) => asString(e.markdown) ?? [asString(e.title), asString(e.text)].filter(Boolean).join("\n"))
            .filter(Boolean)
            .join("\n\n");
        if (!text.trim()) return { kind: "fail", failure: unavailable("dataforseo", "no_data", `${label} appeared but contained no text.`) };
        const citations = new CitationSet();
        for (const r of asArray(block.references)) if (isRecord(r)) citations.add(r.url, r.title ?? r.source);
        for (const e of elements) for (const r of asArray(e.references)) if (isRecord(r)) citations.add(r.url, r.title ?? r.source);
        return {
          kind: "ok",
          data: answer(args, ctx, "dataforseo", text, citations.list, { geo }),
          provenance: { note: "API-simulated: may differ from what consumers see; Google personalises and varies these answers." },
        };
      },
    });
  }

  return {
    platforms: [...AI_SEARCH_PLATFORMS],

    status(): ProviderStatus {
      const e = env();
      const missing = [...(e.OPENAI_API_KEY?.trim() ? [] : ["OPENAI_API_KEY"]), ...(e.PERPLEXITY_API_KEY?.trim() ? [] : ["PERPLEXITY_API_KEY"]), ...missingDataForSeoEnv(e)];
      const total = 2 + Object.keys(DATAFORSEO_ENV).length;
      return {
        id: "ai-search",
        label: "AI answer visibility (API-simulated)",
        capability: "ai_visibility",
        configured: missing.length < total,
        missing,
        paid: true,
        costModel:
          "Pay per call, per platform. ChatGPT: model tokens plus $10 per 1,000 web searches (about 1 to 5 cents per answer). Perplexity Sonar: about $1 per million tokens plus a small per-request fee (placeholder, not confirmed). Google AI Overview: about $0.002 per SERP page plus an AI Overview add-on that is not confirmed; Google AI Mode: about $0.004 per page. Results are API-simulated and can differ from what consumers see. Copilot has no public API: use a manual import. 'configured' means at least one platform has credentials; 'missing' lists every variable still unset.",
        docs: "https://developers.openai.com/api/docs/guides/tools-web-search",
      };
    },

    async ask(args, ctx) {
      switch (args.platform) {
        case "copilot":
          return unavailable("ai-search", "unsupported", COPILOT_UNSUPPORTED_MESSAGE);
        case "gemini":
        case "claude":
        case "other":
          return unavailable("ai-search", "unsupported", `${args.platform} has no API-simulation path in this provider. Use a manual import of observed answers.`);
        default:
          break;
      }
      const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
      if (!prompt || prompt.length > MAX_PROMPT_CHARS) return failed("ai-search", `A prompt of 1 to ${MAX_PROMPT_CHARS} characters is required.`, false);
      if (!Number.isInteger(args.repeatIndex) || args.repeatIndex < 0) return failed("ai-search", "repeatIndex must be a non-negative integer.", false);
      const clean: Ask = { ...args, prompt };
      switch (args.platform) {
        case "chatgpt":
          return askChatGpt(clean, ctx);
        case "perplexity":
          return askPerplexity(clean, ctx);
        case "google_ai_overview":
          return askGoogle(clean, ctx, "overview");
        case "google_ai_mode":
          return askGoogle(clean, ctx, "mode");
        default:
          return unavailable("ai-search", "unsupported", `${args.platform} is not supported.`);
      }
    },
  };
}
