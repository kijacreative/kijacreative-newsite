import type {
  A11yEvidence,
  AiAnswer,
  AiPlatform,
  BacklinkSummary,
  Device,
  FieldPerf,
  KeywordMetrics,
  LabPerf,
  LocalListing,
  RankedKeywords,
  ScreenshotEvidence,
  SerpObservation,
} from "../core/evidence-kinds";
import type { ProviderResult } from "../core/provenance";

/**
 * Every external capability sits behind one of these interfaces. A provider:
 *  - reads its credentials from the server environment only, never from a request;
 *  - returns `unavailable` (not a guess) when credentials, quota or permission are missing;
 *  - asks the BudgetGate before any paid call and records usage after;
 *  - never throws for an expected failure.
 * Implementations are replaceable: swap DataForSEO for another SERP vendor by
 * implementing SerpProvider, nothing else changes.
 */

export type BudgetDecision = { ok: true; release: (actualUsd?: number) => void } | { ok: false; reason: "kill_switch" | "scan_cap" | "daily_cap" | "disabled"; message: string };

/** Names an admin kill switch. A paid or optional capability can be turned off without a deploy. */
export type BudgetCapability = "serp" | "keywords" | "backlinks" | "ai_visibility" | "llm" | "lighthouse" | "places" | "discovery" | "crm_push" | "psi" | "other";

export interface BudgetGate {
  /** Reserve spend before a paid call. A refusal must be honoured: the caller reports `budget_exceeded`. */
  reserve(args: { provider: string; operation: string; capability: BudgetCapability; estimatedUsd: number; units?: number }): Promise<BudgetDecision>;
  /** Record what actually happened, including free and failed calls, for the usage report. */
  record(args: { provider: string; operation: string; units?: number; costUsd: number; estimated: boolean; outcome: "ok" | "unavailable" | "error" | "blocked_by_budget" }): Promise<void>;
}

export type ProviderContext = {
  signal: AbortSignal;
  budget: BudgetGate;
  /** ISO timestamp source, injectable for tests. */
  now: () => string;
};

export interface ProviderStatus {
  id: string;
  label: string;
  capability: string;
  configured: boolean;
  /** Names of environment variables that are missing, never their values. */
  missing: string[];
  paid: boolean;
  /** Plain-language cost model shown in the studio and the docs. */
  costModel: string;
  /** Link to the official docs the integration follows. */
  docs: string;
}

export interface Provider {
  readonly status: () => ProviderStatus;
}

export interface PageSpeedProvider extends Provider {
  run(args: { url: string; device: Device }, ctx: ProviderContext): Promise<ProviderResult<{ lab: LabPerf; field?: FieldPerf }>>;
}

export interface CruxProvider extends Provider {
  query(args: { target: string; scope: "url" | "origin"; device: Device | "all" }, ctx: ProviderContext): Promise<ProviderResult<FieldPerf>>;
}

/** Local headless Lighthouse + axe + screenshots, run in an isolated worker. */
export interface BrowserAuditProvider extends Provider {
  lighthouse(args: { url: string; device: Device; runs: number }, ctx: ProviderContext): Promise<ProviderResult<LabPerf>>;
  accessibility(args: { url: string; device: Device }, ctx: ProviderContext): Promise<ProviderResult<A11yEvidence>>;
  screenshot(args: { url: string; device: Device; fullPage: boolean }, ctx: ProviderContext): Promise<ProviderResult<{ evidence: Omit<ScreenshotEvidence, "storageKey">; bytes: Uint8Array }>>;
}

export interface SerpProvider extends Provider {
  search(args: { query: string; location: string; language: string; device: Device; depth: number; subjectDomain: string }, ctx: ProviderContext): Promise<ProviderResult<SerpObservation>>;
}

export interface KeywordProvider extends Provider {
  rankedKeywords(args: { target: string; location: string; language: string; limit: number }, ctx: ProviderContext): Promise<ProviderResult<RankedKeywords>>;
  keywordMetrics(args: { keywords: string[]; location: string; language: string }, ctx: ProviderContext): Promise<ProviderResult<KeywordMetrics>>;
}

export interface BacklinkProvider extends Provider {
  summary(args: { target: string }, ctx: ProviderContext): Promise<ProviderResult<BacklinkSummary>>;
}

export interface PlacesProvider extends Provider {
  /** Returns derived booleans and bands only. Place details are not persisted. */
  lookup(args: { name: string; city?: string; region?: string }, ctx: ProviderContext): Promise<ProviderResult<LocalListing>>;
}

export interface AiSearchProvider extends Provider {
  readonly platforms: AiPlatform[];
  ask(args: { platform: AiPlatform; prompt: string; geo?: string; promptIntent: AiAnswer["promptIntent"]; repeatIndex: number }, ctx: ProviderContext): Promise<ProviderResult<Omit<AiAnswer, "mentions">>>;
}

export type LlmRequest = {
  /** Fixed instructions written by us. Crawled content never goes here. */
  system: string;
  /** Untrusted material is passed as quoted data blocks, never as instructions. */
  untrusted: Array<{ label: string; text: string }>;
  task: string;
  /** JSON schema the answer must satisfy. */
  schema?: Record<string, unknown>;
  maxOutputTokens: number;
};
export interface LlmProvider extends Provider {
  /** Used to classify, interpret and write. It is never asked for, and never allowed to set, a score. */
  complete(args: LlmRequest, ctx: ProviderContext): Promise<ProviderResult<{ text: string; json?: unknown; model: string; inputTokens: number; outputTokens: number }>>;
}

/** Client-authorised first-party data. Only usable with a connection the client has granted. */
export interface FirstPartyProvider extends Provider {
  fetch(args: { connectionId: string; period: { start: string; end: string } }, ctx: ProviderContext): Promise<ProviderResult<import("../core/evidence-kinds").FirstPartySearch>>;
}
