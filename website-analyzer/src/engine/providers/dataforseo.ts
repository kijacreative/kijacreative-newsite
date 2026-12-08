/**
 * DataForSEO: one module, three provider interfaces (SerpProvider, KeywordProvider,
 * BacklinkProvider) plus the shared request runner that the AI-visibility provider reuses.
 *
 * Rules this file follows:
 *  - Credentials come from DATAFORSEO_LOGIN and DATAFORSEO_PASSWORD, read at call time from
 *    `opts.env ?? process.env`, sent as HTTP Basic, and never placed in a message or log.
 *  - Missing credentials => unavailable("no_credentials") BEFORE the budget gate and BEFORE any request.
 *  - Every paid call goes through withBudget. DataForSEO reports the real `cost` per task; when it is
 *    present it is recorded as the actual cost (estimated:false), otherwise the pricebook estimate is used.
 *  - Two status layers exist and are kept apart: the HTTP status, and the `status_code` inside the
 *    JSON (top level and per task). 20000 is success; 4xxxx and 5xxxx are failures.
 *  - Titles and snippets are untrusted third-party text: they are sanitised and length-capped.
 *
 * DataForSEO task status codes handled (from the DataForSEO API errors appendix, confirmed through
 * web-search summaries of the official pages on 2026-12-07; the appendix itself could not be fetched):
 *   20000 ok
 *   40100 not authorised (credentials do not match)                    => unavailable("unauthorized")
 *   40101 internal search-engine error (may still be billed)           => retryable error
 *   40102 no search results                                            => unavailable("no_data")
 *   40200 payment required / insufficient balance, 40210 low balance   => unavailable("quota_exhausted")
 *   40201 account paused                                               => unavailable("unauthorized")
 *   40203 API cost limit exceeded                                      => unavailable("quota_exhausted")
 *   40204 access denied, subscription for this API is not active       => unavailable("unauthorized")
 *   40207 IP address not whitelisted                                   => unavailable("unauthorized")
 *   40202 rate limit (code recalled from the appendix, not re-confirmed) => unavailable("quota_exhausted")
 *   other 40xxx (for example 40501 invalid field)                      => non-retryable error
 *   5xxxx                                                              => retryable error
 * NOTE: 40101 and 40102 are NOT authentication errors, whatever older notes say.
 *
 * Location mapping: a location string is passed to DataForSEO as `location_name` after normalising
 * commas ("Austin, Texas, United States" => "Austin,Texas,United States") and expanding US/UK.
 * A purely numeric string, or "code:2840", is sent as `location_code` instead (the override).
 * There is no location database here: a name DataForSEO does not recognise comes back as a
 * non-retryable "invalid field" error.
 *
 * Brand heuristic (RankedKeywords.brandedShare): the brand token is the registrable domain's second-level
 * label (tldts getDomainWithoutSuffix, "www.my-brand.co.uk" => "my-brand") lower-cased with everything but
 * letters and digits removed ("mybrand"). It must be at least 3 characters or branded share is null.
 * A keyword is branded when, with the same stripping, it contains the token (tokens of 6+ characters),
 * or when one of its whole words equals the token (tokens of 3 to 5 characters, to avoid "car" in "cargo").
 * It is a heuristic: it misses misspellings and abbreviations and can flag generic words that equal a brand.
 */
import { getDomain, getDomainWithoutSuffix, getHostname } from "tldts";
import { failed, ok, unavailable, type Provenance, type ProviderResult } from "../core/provenance";
import type { BacklinkSummary, Device, KeywordMetrics, RankedKeywords, SerpItem, SerpObservation } from "../core/evidence-kinds";
import { sanitizeText } from "../crawl/sanitize";
import { withBudget } from "./budget-helpers";
import { classifyHttpFailure, networkFailure, providerFetch, redactSecrets, type ProviderHttpResponse } from "./http";
import { PRICE_OPS, estimateUsd } from "./pricebook";
import type { BacklinkProvider, BudgetCapability, KeywordProvider, ProviderContext, ProviderStatus, SerpProvider } from "./types";

export const DATAFORSEO_PROVIDER = "dataforseo";
export const DATAFORSEO_BASE_URL = "https://api.dataforseo.com/v3";
export const DATAFORSEO_ENV = { login: "DATAFORSEO_LOGIN", password: "DATAFORSEO_PASSWORD" } as const;

export type DataForSeoOptions = {
  env?: Record<string, string | undefined>;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Per-request timeout. Live SERP calls usually answer in about 6 seconds. */
  timeoutMs?: number;
};

export type DfsTask = { status_code?: unknown; status_message?: unknown; cost?: unknown; result?: unknown };
type Json = Record<string, unknown>;

const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const asString = (v: unknown): string | undefined => (typeof v === "string" && v.length > 0 ? v : undefined);
const asNumber = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pick = (o: unknown, ...path: string[]): unknown => {
  let cur: unknown = o;
  for (const key of path) {
    if (!isRecord(cur)) return undefined;
    cur = cur[key];
  }
  return cur;
};

/* --------------------------------- credentials --------------------------------- */

export type DfsAuth = { header: string; secrets: string[] };

export function readDataForSeoAuth(env: Record<string, string | undefined>): { auth: DfsAuth } | { missing: string[] } {
  const login = env[DATAFORSEO_ENV.login]?.trim();
  const password = env[DATAFORSEO_ENV.password]?.trim();
  const missing: string[] = [];
  if (!login) missing.push(DATAFORSEO_ENV.login);
  if (!password) missing.push(DATAFORSEO_ENV.password);
  if (!login || !password) return { missing };
  const encoded = Buffer.from(`${login}:${password}`, "utf8").toString("base64");
  return { auth: { header: `Basic ${encoded}`, secrets: [login, password, encoded] } };
}

/** Names of the missing credential variables (never values). Exposed for the AI-visibility status. */
export function missingDataForSeoEnv(env: Record<string, string | undefined>): string[] {
  const r = readDataForSeoAuth(env);
  return "missing" in r ? r.missing : [];
}

/* ------------------------------ request and status ------------------------------ */

export function dataForSeoFailureForCode(code: number, message: unknown, secrets: string[], api?: "backlinks"): ProviderResult<never> {
  const detail = redactSecrets(sanitizeText(typeof message === "string" ? message : "", 200), secrets);
  const tail = detail ? ` ${detail}` : "";
  const P = DATAFORSEO_PROVIDER;
  switch (code) {
    case 40100:
      return unavailable(P, "unauthorized", `DataForSEO rejected the API login or password (status 40100). Check the API credentials in the DataForSEO dashboard.${tail}`);
    case 40101:
      return failed(P, `DataForSEO reported an internal search-engine error (status 40101) after its own retries. The task may still have been billed.${tail}`, true);
    case 40102:
      return unavailable(P, "no_data", `DataForSEO found no results for these parameters (status 40102).${tail}`);
    case 40200:
    case 40210:
      return unavailable(P, "quota_exhausted", `The DataForSEO account balance is insufficient (status ${code}). Top up the balance to continue.${tail}`);
    case 40201:
      return unavailable(P, "unauthorized", `The DataForSEO account is paused (status 40201). Contact DataForSEO support.${tail}`);
    case 40202:
      return unavailable(P, "quota_exhausted", `DataForSEO rate limit reached (status 40202).${tail}`);
    case 40203:
      return unavailable(P, "quota_exhausted", `The DataForSEO API cost limit set for this account was reached (status 40203).${tail}`);
    case 40204:
      return api === "backlinks"
        ? unavailable(P, "unauthorized", `The DataForSEO Backlinks API subscription is not active for this account (status 40204). Activate it under Plans and Subscriptions; it is separate from the SERP and Labs APIs.${tail}`)
        : unavailable(P, "unauthorized", `Access to this DataForSEO API is denied: the subscription for it is not active (status 40204).${tail}`);
    case 40207:
      return unavailable(P, "unauthorized", `DataForSEO refused the request because the server IP address is not whitelisted (status 40207).${tail}`);
    default:
      if (code >= 50000) return failed(P, `DataForSEO had a server-side problem (status ${code}).${tail}`, true);
      if (code >= 40000) return failed(P, `DataForSEO rejected the request (status ${code}).${tail}`, false);
      return failed(P, `DataForSEO returned an unexpected status ${code}.${tail}`, false);
  }
}

/** Codes that are honoured from a non-2xx HTTP response body before the generic HTTP classifier. */
const BODY_CODES_OVER_HTTP = new Set([40200, 40201, 40203, 40204, 40207, 40210]);

export type DfsCallOutcome =
  | { ok: true; task: DfsTask; result: unknown[]; cost: number | null }
  | { ok: false; failure: ProviderResult<never>; cost: number | null };

export async function dataForSeoPost(args: { options: DataForSeoOptions; auth: DfsAuth; ctx: ProviderContext; path: string; body: unknown; api?: "backlinks" }): Promise<DfsCallOutcome> {
  const { options, auth, ctx } = args;
  const url = `${(options.baseUrl ?? DATAFORSEO_BASE_URL).replace(/\/+$/, "")}${args.path}`;
  let res: ProviderHttpResponse;
  try {
    res = await providerFetch({
      url,
      method: "POST",
      headers: { authorization: auth.header },
      body: args.body,
      timeoutMs: options.timeoutMs ?? 30_000,
      signal: ctx.signal,
      secrets: auth.secrets,
      fetchImpl: options.fetchImpl,
    });
  } catch (e) {
    return { ok: false, failure: networkFailure(DATAFORSEO_PROVIDER, e, auth.secrets), cost: null };
  }

  const json = res.json;
  const topCode = isRecord(json) ? asNumber(json.status_code) : null;
  const topCost = isRecord(json) ? asNumber(json.cost) : null;

  if (!res.ok) {
    if (topCode !== null && BODY_CODES_OVER_HTTP.has(topCode) && isRecord(json)) {
      return { ok: false, failure: dataForSeoFailureForCode(topCode, json.status_message, auth.secrets, args.api), cost: topCost };
    }
    return { ok: false, failure: classifyHttpFailure(DATAFORSEO_PROVIDER, res, auth.secrets), cost: topCost };
  }
  if (json === null) return { ok: false, failure: failed(DATAFORSEO_PROVIDER, "DataForSEO returned a response that is not valid JSON.", true), cost: null };
  if (!isRecord(json)) return { ok: false, failure: failed(DATAFORSEO_PROVIDER, "DataForSEO returned an unexpected response shape.", false), cost: null };
  if (topCode !== null && topCode !== 20000) {
    return { ok: false, failure: dataForSeoFailureForCode(topCode, json.status_message, auth.secrets, args.api), cost: topCost };
  }
  const tasks = Array.isArray(json.tasks) ? json.tasks : [];
  const task = tasks[0];
  if (!isRecord(task)) return { ok: false, failure: failed(DATAFORSEO_PROVIDER, "DataForSEO returned no task in its response.", false), cost: topCost };
  const taskCost = asNumber(task.cost);
  const cost = topCost ?? taskCost;
  const taskCode = asNumber(task.status_code);
  if (taskCode === null) return { ok: false, failure: failed(DATAFORSEO_PROVIDER, "DataForSEO returned a task without a status code.", false), cost };
  if (taskCode !== 20000) return { ok: false, failure: dataForSeoFailureForCode(taskCode, task.status_message, auth.secrets, args.api), cost };
  return { ok: true, task, result: Array.isArray(task.result) ? task.result : [], cost };
}

export type DfsMapResult<T> = { kind: "ok"; data: T; provenance?: Partial<Pick<Provenance, "note" | "method" | "location" | "device">> } | { kind: "fail"; failure: ProviderResult<never> };

/**
 * Credentials check, budget gate, request, cost accounting and provenance for one DataForSEO task.
 * `map` turns the task result into evidence or into an honest failure (for example "no data").
 */
export async function runDataForSeoTask<T>(args: {
  options: DataForSeoOptions;
  ctx: ProviderContext;
  capability: BudgetCapability;
  operation: string;
  estimatedUsd: number;
  units: number;
  path: string;
  body: unknown;
  api?: "backlinks";
  provenanceBase: { device?: Device; location?: string; method: string };
  map: (result: unknown[], task: DfsTask) => DfsMapResult<T>;
}): Promise<ProviderResult<T>> {
  const { options, ctx } = args;
  const creds = readDataForSeoAuth(options.env ?? process.env);
  if ("missing" in creds) {
    return unavailable(DATAFORSEO_PROVIDER, "no_credentials", `DataForSEO is not configured: set ${creds.missing.join(" and ")} on the server.`);
  }
  const { auth } = creds;
  return withBudget<T>(ctx, { provider: DATAFORSEO_PROVIDER, operation: args.operation, capability: args.capability, estimatedUsd: args.estimatedUsd, units: args.units }, async () => {
    const out = await dataForSeoPost({ options, auth, ctx, path: args.path, body: args.body, api: args.api });
    if (!out.ok) return { result: out.failure, costUsd: out.cost ?? 0, estimated: out.cost === null, units: args.units };
    const mapped = args.map(out.result, out.task);
    const costUsd = out.cost ?? args.estimatedUsd;
    const estimated = out.cost === null;
    if (mapped.kind === "fail") return { result: mapped.failure, costUsd, estimated, units: args.units };
    const provenance: Provenance = { mode: "live", provider: DATAFORSEO_PROVIDER, collectedAt: ctx.now(), ...args.provenanceBase, ...mapped.provenance };
    return { result: ok(mapped.data, provenance, { costUsd, units: args.units }), costUsd, estimated, units: args.units };
  });
}

/* -------------------------------- input mapping -------------------------------- */

const LOCATION_ALIASES: Record<string, string> = {
  us: "United States",
  usa: "United States",
  "u.s.": "United States",
  "u.s.a.": "United States",
  "united states of america": "United States",
  uk: "United Kingdom",
  "u.k.": "United Kingdom",
  gb: "United Kingdom",
  "great britain": "United Kingdom",
};

export function mapLocation(location: string): { location_name: string } | { location_code: number } | null {
  const raw = sanitizeText(location, 200);
  if (!raw) return null;
  const code = /^(?:code:)?(\d{3,7})$/i.exec(raw);
  if (code) return { location_code: Number(code[1]) };
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => LOCATION_ALIASES[p.toLowerCase()] ?? p);
  return parts.length ? { location_name: parts.join(",") } : null;
}

export function languageCode(language: string): string {
  const raw = language.trim().replace("_", "-");
  if (!raw) return "en";
  if (/^zh-(cn|hans)$/i.test(raw)) return "zh-CN";
  if (/^zh-(tw|hant)$/i.test(raw)) return "zh-TW";
  return raw.split("-")[0]!.toLowerCase();
}

export const osForDevice = (device: Device): "android" | "windows" => (device === "mobile" ? "android" : "windows");

/** DataForSEO bills per 10 results: round up to a multiple of 10, minimum 10, maximum 100. */
export function normaliseDepth(depth: number): number {
  const d = Number.isFinite(depth) ? Math.ceil(depth / 10) * 10 : 10;
  return Math.min(100, Math.max(10, d));
}

export function hostFromTarget(target: string): string | null {
  const host = getHostname(target.trim());
  return host ? host.replace(/^www\./, "") : null;
}

const domainKey = (value: string | undefined): string | null => {
  if (!value) return null;
  const registrable = getDomain(value);
  if (registrable) return registrable.toLowerCase();
  const host = getHostname(value);
  return host ? host.toLowerCase().replace(/^www\./, "") : null;
};

function httpUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2000) return undefined;
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function brandTokenFromDomain(domainOrUrl: string): string | null {
  const label = getDomainWithoutSuffix(domainOrUrl);
  if (!label) return null;
  const token = label.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
  return token.length >= 3 ? token : null;
}

export function isBrandedKeyword(keyword: string, token: string | null): boolean {
  if (!token) return false;
  const lowered = keyword.toLowerCase().normalize("NFKD");
  if (token.length >= 6) return lowered.replace(/[^a-z0-9]/g, "").includes(token);
  return lowered.split(/[^a-z0-9]+/).includes(token);
}

/* ------------------------------------ SERP ------------------------------------ */

const SERP_NOTE: SerpObservation["note"] = "Absence within the sampled depth does not mean the page is not indexed.";

const SERP_TYPE_MAP: Record<string, SerpItem["type"]> = {
  organic: "organic",
  local_pack: "local_pack",
  shopping: "shopping",
  popular_products: "shopping",
  ai_overview: "ai_overview",
  featured_snippet: "featured_snippet",
  people_also_ask: "people_also_ask",
  video: "video",
  images: "image",
  image: "image",
};

function mapSerpItem(raw: unknown, index: number): SerpItem | null {
  if (!isRecord(raw)) return null;
  const rawType = asString(raw.type) ?? "other";
  const type = SERP_TYPE_MAP[rawType] ?? "other";
  const rank = asNumber(raw.rank_absolute) ?? asNumber(raw.rank_group) ?? index + 1;
  const url = httpUrl(raw.url);
  const item: SerpItem = { rank, type };
  if (url) {
    item.url = url;
    const domain = domainKey(url) ?? asString(raw.domain);
    if (domain) item.domain = domain;
  }
  const title = asString(raw.title);
  if (title) item.title = sanitizeText(title, 300);
  const snippet = asString(raw.description) ?? (type === "ai_overview" ? asString(raw.markdown) : undefined);
  if (snippet) item.snippet = sanitizeText(snippet, 600);
  return item;
}

export function createDataForSeoSerpProvider(opts: DataForSeoOptions = {}): SerpProvider {
  const env = () => opts.env ?? process.env;
  return {
    status: (): ProviderStatus =>
      dfsStatus(env(), {
        id: "dataforseo-serp",
        label: "DataForSEO Google SERP",
        capability: "serp",
        costModel: `Pay per request. Google organic live results cost about $0.002 per 10 results (a depth of 10 is one page, 100 is ten pages). The cost DataForSEO reports for each task is recorded as the actual cost.`,
        docs: "https://docs.dataforseo.com/v3/serp/google/organic/live/advanced/",
      }),
    async search(args, ctx) {
      const query = sanitizeText(args.query, 700);
      if (!query) return failed(DATAFORSEO_PROVIDER, "A search query is required.", false);
      const location = mapLocation(args.location);
      if (!location) return failed(DATAFORSEO_PROVIDER, "A search location is required.", false);
      const depth = normaliseDepth(args.depth);
      const language = languageCode(args.language);
      const subjectKey = domainKey(args.subjectDomain);
      return runDataForSeoTask<SerpObservation>({
        options: { ...opts, env: env() },
        ctx,
        capability: "serp",
        operation: PRICE_OPS.dfsSerpOrganic,
        estimatedUsd: estimateUsd(DATAFORSEO_PROVIDER, PRICE_OPS.dfsSerpOrganic, depth / 10),
        units: depth / 10,
        path: "/serp/google/organic/live/advanced",
        body: [{ keyword: query, ...location, language_code: language, device: args.device, os: osForDevice(args.device), depth }],
        provenanceBase: {
          device: args.device,
          location: args.location,
          method: "DataForSEO Google organic live advanced. item.rank is rank_absolute; subject.rank is rank_group (position among organic results). Absence is not evidence of non-indexation.",
        },
        map: (result) => {
          const first = result[0];
          const rawItems = isRecord(first) && Array.isArray(first.items) ? first.items : [];
          const items = rawItems.map(mapSerpItem).filter((i): i is SerpItem => i !== null);
          if (items.length === 0) return { kind: "fail", failure: unavailable(DATAFORSEO_PROVIDER, "no_data", "DataForSEO returned no SERP items for this query, location and device.") };
          const declared = isRecord(first) && Array.isArray(first.item_types) ? first.item_types.filter((t): t is string => typeof t === "string") : [];
          const features = [...new Set((declared.length ? declared : rawItems.map((r) => (isRecord(r) ? asString(r.type) : undefined)).filter((t): t is string => !!t)).filter((t) => t !== "organic"))];
          let subject: SerpObservation["subject"] = { rank: null, inSampledDepth: false };
          if (subjectKey) {
            let best: { group: number | null; absolute: number; url?: string } | null = null;
            for (const r of rawItems) {
              if (!isRecord(r) || r.type !== "organic") continue;
              const url = httpUrl(r.url);
              if (!url || domainKey(url) !== subjectKey) continue;
              const absolute = asNumber(r.rank_absolute) ?? Number.MAX_SAFE_INTEGER;
              if (!best || absolute < best.absolute) best = { group: asNumber(r.rank_group), absolute, url };
            }
            if (best) {
              const rank = best.group ?? (best.absolute === Number.MAX_SAFE_INTEGER ? null : best.absolute);
              subject = { rank, url: best.url, inSampledDepth: rank !== null };
            }
          }
          return {
            kind: "ok",
            data: { query, engine: "google", location: args.location, language, device: args.device, depth, fetchedAt: ctx.now(), items, features, subject, note: SERP_NOTE },
          };
        },
      });
    },
  };
}

/* --------------------------------- keywords --------------------------------- */

const posCount = (organic: unknown, key: string): number | null => asNumber(pick(organic, key));

export function createDataForSeoKeywordProvider(opts: DataForSeoOptions = {}): KeywordProvider {
  const env = () => opts.env ?? process.env;
  return {
    status: (): ProviderStatus =>
      dfsStatus(env(), {
        id: "dataforseo-keywords",
        label: "DataForSEO ranked keywords and search volume",
        capability: "keywords",
        costModel: "Pay per request. Ranked keywords: a small per-task fee plus a fraction of a cent per returned keyword (placeholder estimate, not yet confirmed against DataForSEO pricing). Google Ads search volume: about $0.09 per request of up to 1,000 keywords.",
        docs: "https://docs.dataforseo.com/v3/dataforseo_labs/google/ranked_keywords/live/",
      }),

    async rankedKeywords(args, ctx) {
      const host = hostFromTarget(args.target);
      if (!host) return failed(DATAFORSEO_PROVIDER, "A target domain is required.", false);
      const location = mapLocation(args.location);
      if (!location) return failed(DATAFORSEO_PROVIDER, "A location is required.", false);
      const limit = Math.min(1000, Math.max(1, Math.floor(Number.isFinite(args.limit) ? args.limit : 100)));
      const token = brandTokenFromDomain(host);
      const estimatedUsd = estimateUsd(DATAFORSEO_PROVIDER, PRICE_OPS.dfsRankedKeywordsTask, 1) + estimateUsd(DATAFORSEO_PROVIDER, PRICE_OPS.dfsRankedKeywordsItem, limit);
      return runDataForSeoTask<RankedKeywords>({
        options: { ...opts, env: env() },
        ctx,
        capability: "keywords",
        operation: PRICE_OPS.dfsRankedKeywordsTask,
        estimatedUsd,
        units: limit,
        path: "/dataforseo_labs/google/ranked_keywords/live",
        body: [{ target: host, ...location, language_code: languageCode(args.language), limit }],
        provenanceBase: { location: args.location, method: "DataForSEO Labs Google ranked keywords live (organic positions from the Labs database, not a live SERP check)" },
        map: (result) => {
          const first = result[0];
          const total = isRecord(first) ? asNumber(first.total_count) : null;
          const rawItems = isRecord(first) && Array.isArray(first.items) ? first.items : [];
          if (!isRecord(first) || ((total ?? 0) === 0 && rawItems.length === 0)) {
            return {
              kind: "fail",
              failure: unavailable(DATAFORSEO_PROVIDER, "no_data", "DataForSEO's database has no ranked keywords for this domain. That does not mean the site ranks for nothing."),
            };
          }
          const items: RankedKeywords["items"] = [];
          for (const raw of rawItems) {
            const keyword = asString(pick(raw, "keyword_data", "keyword"));
            const serp = pick(raw, "ranked_serp_element", "serp_item");
            const rank = asNumber(pick(serp, "rank_group")) ?? asNumber(pick(serp, "rank_absolute"));
            const serpType = asString(pick(serp, "type"));
            if (!keyword || rank === null || (serpType && serpType !== "organic")) continue;
            const entry: RankedKeywords["items"][number] = { keyword: sanitizeText(keyword, 200), rank, volume: asNumber(pick(raw, "keyword_data", "keyword_info", "search_volume")) };
            const url = httpUrl(pick(serp, "url"));
            if (url) entry.url = url;
            if (token) entry.branded = isBrandedKeyword(keyword, token);
            items.push(entry);
          }
          items.sort((a, b) => a.rank - b.rank || a.keyword.localeCompare(b.keyword));
          const organic = pick(first, "metrics", "organic");
          const p1 = posCount(organic, "pos_1");
          const p23 = posCount(organic, "pos_2_3");
          const p410 = posCount(organic, "pos_4_10");
          const p1120 = posCount(organic, "pos_11_20");
          const haveBuckets = p1 !== null && p23 !== null && p410 !== null && p1120 !== null;
          const top3 = haveBuckets ? p1 + p23 : items.filter((i) => i.rank <= 3).length;
          const top10 = haveBuckets ? p1 + p23 + p410 : items.filter((i) => i.rank <= 10).length;
          const top20 = haveBuckets ? p1 + p23 + p410 + p1120 : items.filter((i) => i.rank <= 20).length;
          const branded = items.filter((i) => i.branded).length;
          return {
            kind: "ok",
            data: {
              target: host,
              location: args.location,
              total: total ?? items.length,
              top3,
              top10,
              top20,
              brandedShare: token && items.length > 0 ? branded / items.length : null,
              items,
            },
            provenance: {
              note: `Estimates from the DataForSEO Labs database; positions can lag live results. ${haveBuckets ? "top3, top10 and top20 cover all organic keywords of the target." : "top3, top10 and top20 were counted from the returned sample only (no bucket metrics in the response)."} brandedShare and items cover only the returned sample of ${items.length}.${token ? "" : " The domain label is too short for a brand token, so brandedShare is null."}`,
            },
          };
        },
      });
    },

    async keywordMetrics(args, ctx) {
      const location = mapLocation(args.location);
      if (!location) return failed(DATAFORSEO_PROVIDER, "A location is required.", false);
      const seen = new Set<string>();
      const keywords: string[] = [];
      let skipped = 0;
      for (const k of args.keywords) {
        const kw = sanitizeText(k, 200).toLowerCase();
        if (!kw || seen.has(kw)) continue;
        seen.add(kw);
        if (kw.length > 80 || kw.split(" ").length > 10 || keywords.length >= 1000) skipped += 1;
        else keywords.push(kw);
      }
      if (keywords.length === 0) return failed(DATAFORSEO_PROVIDER, "At least one usable keyword is required (80 characters or fewer, 10 words or fewer).", false);
      return runDataForSeoTask<KeywordMetrics>({
        options: { ...opts, env: env() },
        ctx,
        capability: "keywords",
        operation: PRICE_OPS.dfsSearchVolume,
        estimatedUsd: estimateUsd(DATAFORSEO_PROVIDER, PRICE_OPS.dfsSearchVolume, 1),
        units: 1,
        path: "/keywords_data/google_ads/search_volume/live",
        body: [{ keywords, ...location, language_code: languageCode(args.language) }],
        provenanceBase: { location: args.location, method: "DataForSEO Google Ads search volume live (Keyword Planner monthly averages)" },
        map: (result) => {
          if (result.length === 0) return { kind: "fail", failure: unavailable(DATAFORSEO_PROVIDER, "no_data", "DataForSEO returned no keyword metrics.") };
          const byKeyword = new Map<string, KeywordMetrics["items"][number]>();
          for (const raw of result) {
            if (!isRecord(raw)) continue;
            const keyword = asString(raw.keyword);
            if (!keyword) continue;
            const index = asNumber(raw.competition_index);
            byKeyword.set(keyword.toLowerCase(), {
              keyword: sanitizeText(keyword, 200),
              volume: asNumber(raw.search_volume),
              cpc: asNumber(raw.cpc),
              competition: index === null ? null : Math.round(index) / 100,
            });
          }
          const items = keywords.map((k) => byKeyword.get(k) ?? { keyword: k, volume: null, cpc: null, competition: null });
          return {
            kind: "ok",
            data: { items, location: args.location },
            provenance: { note: `Volume null means Google Ads reported no figure for that keyword; it is never shown as 0.${skipped ? ` ${skipped} keyword(s) were skipped (duplicates, over 80 characters, over 10 words or beyond 1,000).` : ""}` },
          };
        },
      });
    },
  };
}

/* --------------------------------- backlinks --------------------------------- */

export function createDataForSeoBacklinkProvider(opts: DataForSeoOptions = {}): BacklinkProvider {
  const env = () => opts.env ?? process.env;
  return {
    status: (): ProviderStatus =>
      dfsStatus(env(), {
        id: "dataforseo-backlinks",
        label: "DataForSEO backlinks summary",
        capability: "backlinks",
        costModel:
          "Pay per request, about $0.024 per summary. The Backlinks API needs its own DataForSEO subscription (reported minimum commitment of $100 per month, usable on any DataForSEO API); without it the capability reports as unauthorized. Counts are a third-party link index estimate.",
        docs: "https://docs.dataforseo.com/v3/backlinks/summary/live/",
      }),
    async summary(args, ctx) {
      const host = hostFromTarget(args.target);
      if (!host) return failed(DATAFORSEO_PROVIDER, "A target domain is required.", false);
      const estimatedUsd = estimateUsd(DATAFORSEO_PROVIDER, PRICE_OPS.dfsBacklinksSummary, 1) + estimateUsd(DATAFORSEO_PROVIDER, PRICE_OPS.dfsBacklinksRow, 1);
      return runDataForSeoTask<BacklinkSummary>({
        options: { ...opts, env: env() },
        ctx,
        capability: "backlinks",
        operation: PRICE_OPS.dfsBacklinksSummary,
        estimatedUsd,
        units: 1,
        path: "/backlinks/summary/live",
        api: "backlinks",
        body: [{ target: host, include_subdomains: true }],
        provenanceBase: { method: "DataForSEO Backlinks summary live (third-party link index estimate)" },
        map: (result) => {
          const first = result[0];
          if (!isRecord(first)) return { kind: "fail", failure: unavailable(DATAFORSEO_PROVIDER, "no_data", "DataForSEO returned no backlink summary for this target.") };
          const referring = asNumber(first.referring_main_domains) ?? asNumber(first.referring_domains);
          const backlinks = asNumber(first.backlinks);
          if (referring === null && backlinks === null) {
            return { kind: "fail", failure: unavailable(DATAFORSEO_PROVIDER, "no_data", "DataForSEO's link index has no backlink figures for this target.") };
          }
          return {
            kind: "ok",
            data: { target: host, referringDomains: referring, backlinks, rank: asNumber(first.rank), spamShare: null, label: "third_party_estimate" },
            provenance: {
              note: "Third-party link index estimate: counts differ between vendors. referringDomains uses referring_main_domains. spamShare is null because the summary gives an average spam score, not a share of spammy links. Top anchors need a separate paid call and are not fetched.",
            },
          };
        },
      });
    },
  };
}

/** The three providers sharing one set of options. */
export function createDataForSeoProviders(opts: DataForSeoOptions = {}): { serp: SerpProvider; keywords: KeywordProvider; backlinks: BacklinkProvider } {
  return { serp: createDataForSeoSerpProvider(opts), keywords: createDataForSeoKeywordProvider(opts), backlinks: createDataForSeoBacklinkProvider(opts) };
}

function dfsStatus(env: Record<string, string | undefined>, meta: { id: string; label: string; capability: string; costModel: string; docs: string }): ProviderStatus {
  const missing = missingDataForSeoEnv(env);
  return { id: meta.id, label: meta.label, capability: meta.capability, configured: missing.length === 0, missing, paid: true, costModel: meta.costModel, docs: meta.docs };
}
