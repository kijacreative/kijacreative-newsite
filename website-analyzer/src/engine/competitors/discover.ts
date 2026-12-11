import { getDomain } from "tldts";
import type { SerpObservation } from "../core/evidence-kinds";
import { isAggregator } from "./peers";
import { topTerms, type BusinessProfile } from "./profile";

/**
 * Candidate discovery. Candidates are only ever businesses that were OBSERVED, either in sampled search
 * results or in a seed list a person supplied with sources. A model is never asked to name competitors,
 * because it can invent plausible ones. Each candidate is then verified by reading its own site.
 */

export type DiscoveryQuery = { query: string; intent: "commercial" | "informational" | "local" | "branded"; purpose: string; branded: boolean };

const NOISE = new Set(["brand", "brands", "company", "official", "online", "shop"]);

/** Product and category phrases worth searching for, preferring two-word phrases the site itself uses. */
export function productPhrases(profile: BusinessProfile, n = 4): string[] {
  const entries = Object.entries(profile.terms)
    .filter(([t]) => !t.split(" ").some((w) => NOISE.has(w)))
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const bigrams = entries.filter(([t]) => t.includes(" ")).slice(0, n).map(([t]) => t);
  const unigrams = topTerms(profile, 12).filter((t) => !t.includes(" ") && !bigrams.some((b) => b.includes(t)));
  return [...bigrams, ...unigrams].slice(0, n);
}

export function generateDiscoveryQueries(profile: BusinessProfile, opts: { max?: number } = {}): DiscoveryQuery[] {
  const max = opts.max ?? 8;
  const phrases = productPhrases(profile, 3);
  const local = profile.businessModel === "local_physical" || profile.businessModel === "local_service";
  const place = [profile.geo?.city, profile.geo?.region].filter(Boolean).join(" ");
  const out: DiscoveryQuery[] = [];
  const push = (q: DiscoveryQuery) => {
    const query = q.query.replace(/\s+/g, " ").trim();
    if (query && !out.some((o) => o.query === query)) out.push({ ...q, query });
  };

  for (const p of phrases) {
    if (local) {
      push({ query: `${p} near me`, intent: "local", purpose: "A nearby customer looking for this", branded: false });
      if (place) push({ query: `${p} ${place}`, intent: "local", purpose: "A customer searching by town", branded: false });
    } else {
      push({ query: p, intent: "commercial", purpose: "A customer searching for what you sell", branded: false });
      push({ query: `best ${p}`, intent: "commercial", purpose: "A customer comparing options", branded: false });
      push({ query: `${p} brands`, intent: "commercial", purpose: "A customer looking for who sells this", branded: false });
    }
  }
  if (profile.geo?.region && profile.businessModel !== "national_ecommerce" && phrases[0]) push({ query: `${phrases[0]} ${profile.geo.region}`, intent: "commercial", purpose: "A regional customer", branded: false });
  // The branded query is always kept: it shows whether the business is found when its own name is searched.
  const brandHead = profile.name.replace(/\s*[|:-].*$/, "").trim();
  const discovery = out.slice(0, Math.max(0, max - 1));
  return brandHead ? [...discovery, { query: brandHead.replace(/\s+/g, " "), intent: "branded", purpose: "Whether the business is found when its own name is searched", branded: true }] : discovery;
}

export type SerpCandidate = { domain: string; url: string; appearances: number; queries: string[]; bestRank: number; titles: string[] };

export function candidatesFromSerp(observations: SerpObservation[], subjectDomain: string): { candidates: SerpCandidate[]; marketplaces: Array<{ domain: string; appearances: number }>; queriesSampled: number } {
  const map = new Map<string, SerpCandidate>();
  const market = new Map<string, number>();
  const sampled = observations.filter((o) => o.intent !== "branded");
  for (const o of sampled) {
    const seenThisQuery = new Set<string>();
    for (const it of o.items) {
      if (it.type !== "organic" || !it.url) continue;
      const domain = it.domain ? (getDomain(it.domain) ?? it.domain) : getDomain(new URL(it.url).hostname);
      if (!domain || domain === subjectDomain || seenThisQuery.has(domain)) continue;
      seenThisQuery.add(domain);
      if (isAggregator(domain)) {
        market.set(domain, (market.get(domain) ?? 0) + 1);
        continue;
      }
      const cur = map.get(domain) ?? { domain, url: `https://${domain}`, appearances: 0, queries: [], bestRank: Infinity, titles: [] };
      cur.appearances += 1;
      cur.queries.push(o.query);
      cur.bestRank = Math.min(cur.bestRank, it.rank);
      if (it.title && cur.titles.length < 3) cur.titles.push(it.title);
      map.set(domain, cur);
    }
  }
  return {
    candidates: [...map.values()].sort((a, b) => b.appearances - a.appearances || a.bestRank - b.bestRank || (a.domain < b.domain ? -1 : 1)),
    marketplaces: [...market.entries()].map(([domain, appearances]) => ({ domain, appearances })).sort((a, b) => b.appearances - a.appearances),
    queriesSampled: sampled.length,
  };
}
