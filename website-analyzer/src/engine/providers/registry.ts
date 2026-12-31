import { createUrlGuard } from "../net";
import { createBrowserAuditProvider } from "./browser-audit";
import { createDataForSeoProviders } from "./dataforseo";
import { createAiSearchProvider } from "./ai-search";
import { createCruxProvider } from "./google-crux";
import { createPlacesProvider } from "./google-places";
import { createPsiProvider } from "./google-psi";
import { createAnthropicLlmProvider } from "./llm-anthropic";
import type { AiSearchProvider, BacklinkProvider, BrowserAuditProvider, CruxProvider, KeywordProvider, LlmProvider, PageSpeedProvider, PlacesProvider, ProviderStatus, SerpProvider } from "./types";

/**
 * Builds every provider from the server environment, once, in one place. Nothing here reads
 * a request, and nothing here makes a network call: constructing a provider only records which
 * credentials are present. A provider without credentials reports itself as not configured and
 * returns `unavailable` when asked, so the rest of the system degrades instead of guessing.
 */

export type ProviderRegistry = {
  psi: PageSpeedProvider;
  crux: CruxProvider;
  places: PlacesProvider;
  serp: SerpProvider;
  keywords: KeywordProvider;
  backlinks: BacklinkProvider;
  llm: LlmProvider;
  aiSearch: AiSearchProvider;
  /** Present only when the local browser audit is enabled for this process. */
  browser?: BrowserAuditProvider;
};

export type RegistryOptions = {
  env?: Record<string, string | undefined>;
  /** Turns on the local Chromium audit (Lighthouse, axe, screenshots). Off unless the worker asks for it. */
  browser?: boolean;
  /** The Chromium to launch for the audit. Omit to search the usual places (CHROME_PATH, Playwright). */
  executablePath?: string;
  /** Extra launch arguments for that Chromium, from a hosted package. Only used when `browser` is on. */
  browserArgs?: readonly string[];
};

export function createProviders(opts: RegistryOptions = {}): ProviderRegistry {
  const env = opts.env ?? process.env;
  const dfs = createDataForSeoProviders({ env });
  const registry: ProviderRegistry = {
    psi: createPsiProvider({ env }),
    crux: createCruxProvider({ env }),
    places: createPlacesProvider({ env }),
    serp: dfs.serp,
    keywords: dfs.keywords,
    backlinks: dfs.backlinks,
    llm: createAnthropicLlmProvider({ env }),
    aiSearch: createAiSearchProvider({ env }),
  };
  if (opts.browser) registry.browser = createBrowserAuditProvider({ guard: createUrlGuard(), env, executablePath: opts.executablePath, browserArgs: opts.browserArgs });
  return registry;
}

/** What the studio and the docs show: which capabilities are live, which need a key, and what each costs. */
export function describeProviders(registry: ProviderRegistry): ProviderStatus[] {
  const list: ProviderStatus[] = [
    registry.psi.status(),
    registry.crux.status(),
    registry.places.status(),
    registry.serp.status(),
    registry.keywords.status(),
    registry.backlinks.status(),
    registry.llm.status(),
    registry.aiSearch.status(),
  ];
  if (registry.browser) list.push(registry.browser.status());
  return list;
}
