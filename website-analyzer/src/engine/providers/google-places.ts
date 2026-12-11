import type { LocalListing } from "../core/evidence-kinds";
import { ok, unavailable, type ProviderResult } from "../core/provenance";
import { withBudget } from "./budget-helpers";
import { asArr, asRec, googleJsonCall, guarded, readKey, toNumber, UNVERIFIED_NOTE, type GoogleProviderOptions } from "./google-crux";
import type { PlacesProvider, ProviderContext, ProviderStatus } from "./types";

/**
 * Google Places API (New) Text Search, used only to learn whether a business has a
 * listing, whether it links a website, and coarse rating and review bands.
 * https://developers.google.com/maps/documentation/places/web-service/text-search
 *
 * LICENCE: the Google Maps Platform terms restrict storing place content. This provider
 * returns ONLY the LocalListing shape (placeId, booleans, bands, category). It never
 * returns names, addresses, phone numbers, review text or raw rating numbers, and it
 * marks its provenance licence "no_persist".
 */

export const PLACES_ENDPOINT = "https://places.googleapis.com/v1/places:searchText";
export const PLACES_DOCS = "https://developers.google.com/maps/documentation/places/web-service/text-search";
const PROVIDER = "google-places";

/**
 * Best-known list price per request. SKU: Places API (New) "Text Search Enterprise", because
 * the field mask below asks for websiteUri, rating and userRatingCount (Enterprise-tier fields).
 * List price known to us: USD 35 per 1,000 requests, before any monthly free allowance.
 * Last verified against Google's pricing page: null (not verified; the page could not be
 * reached from the build sandbox). Treat this as an estimate and re-check before budgeting.
 */
export const GOOGLE_PRICES = { placesTextSearchUsd: 0.035 } as const;
export const GOOGLE_PRICES_LAST_VERIFIED: string | null = null;

/** The minimum fields the LocalListing shape needs. Asking for more raises the SKU and the cost. */
export const PLACES_FIELD_MASK = "places.id,places.displayName,places.websiteUri,places.rating,places.userRatingCount,places.primaryTypeDisplayName,places.businessStatus";

/* ------------------------------ name matching ------------------------------ */

const STOPWORDS = new Set(["the", "inc", "llc", "ltd", "co", "company", "corp", "corporation", "limited"]);

/** Lowercase, strip accents and punctuation, spell out "&", drop legal suffixes. Deterministic. */
export function normaliseName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t && !STOPWORDS.has(t))
    .join(" ");
}

function bigrams(s: string): Map<string, number> {
  const compact = s.replace(/ /g, "");
  const out = new Map<string, number>();
  for (let i = 0; i < compact.length - 1; i++) {
    const g = compact.slice(i, i + 2);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/** Sorensen-Dice similarity over character bigrams of the normalised names, 0..1. */
export function nameSimilarity(a: string, b: string): number {
  const na = normaliseName(a);
  const nb = normaliseName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ga = bigrams(na);
  const gb = bigrams(nb);
  let overlap = 0;
  let total = 0;
  for (const n of ga.values()) total += n;
  for (const n of gb.values()) total += n;
  for (const [g, n] of ga) overlap += Math.min(n, gb.get(g) ?? 0);
  return total === 0 ? 0 : (2 * overlap) / total;
}

/** True when the names are the same business under light spelling, punctuation or suffix differences. */
export function namesMatch(requested: string, listed: string): boolean {
  const a = normaliseName(requested);
  const b = normaliseName(listed);
  if (!a || !b) return false;
  if (a === b) return true;
  const ta = a.split(" ");
  const tb = b.split(" ");
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  // "Joes Pizza" inside "Joes Pizza Downtown": every token of the shorter name appears in the longer one.
  if (short.length >= 2 && short.every((t) => long.includes(t))) return true;
  return nameSimilarity(requested, listed) >= 0.8;
}

/* ------------------------------ bands ------------------------------ */

export function ratingBand(rating: number | null): NonNullable<LocalListing["ratingBand"]> {
  if (rating === null || rating <= 0) return "none";
  if (rating < 4) return "under_4";
  if (rating <= 4.5) return "4_to_4_5";
  return "above_4_5";
}

export function reviewCountBand(count: number | null): NonNullable<LocalListing["reviewCountBand"]> {
  if (count === null || count <= 0) return "none";
  if (count < 25) return "under_25";
  if (count <= 100) return "25_to_100";
  if (count <= 500) return "100_to_500";
  return "above_500";
}

/* ------------------------------ mapping ------------------------------ */

const MAX_CANDIDATES = 5;

type Place = Record<string, unknown>;
const displayNameOf = (p: Place): string => {
  const dn = asRec(p.displayName);
  return typeof dn?.text === "string" ? dn.text : "";
};

/** Chooses the candidate whose name best matches the request; the first result when none does. Deterministic. */
function pickPlace(places: Place[], requestedName: string): { place: Place; nameMatches: boolean } {
  let best = places[0];
  let bestScore = -1;
  for (const p of places.slice(0, MAX_CANDIDATES)) {
    const name = displayNameOf(p);
    const score = namesMatch(requestedName, name) ? 1 + nameSimilarity(requestedName, name) : nameSimilarity(requestedName, name);
    if (score > bestScore) {
      best = p;
      bestScore = score;
    }
  }
  return { place: best, nameMatches: namesMatch(requestedName, displayNameOf(best)) };
}

export function mapPlacesResponse(json: unknown, requestedName: string): { listing: LocalListing; statusNote?: string } {
  const places = asArr(asRec(json)?.places)
    .map(asRec)
    .filter((p): p is Place => p !== null);
  if (places.length === 0) return { listing: { found: false } };
  const { place, nameMatches } = pickPlace(places, requestedName);
  const type = asRec(place.primaryTypeDisplayName);
  const listing: LocalListing = {
    found: true,
    nameMatches,
    hasWebsiteLink: typeof place.websiteUri === "string" && place.websiteUri.length > 0,
    ratingBand: ratingBand(toNumber(place.rating)),
    reviewCountBand: reviewCountBand(toNumber(place.userRatingCount)),
    claimedOrComplete: null, // not derivable from the Places API
  };
  if (typeof place.id === "string" && place.id) listing.placeId = place.id;
  if (typeof type?.text === "string" && type.text) listing.category = type.text;
  const status = place.businessStatus;
  const statusNote = status === "CLOSED_PERMANENTLY" ? "Google marks this listing as permanently closed." : status === "CLOSED_TEMPORARILY" ? "Google marks this listing as temporarily closed." : undefined;
  return { listing, statusNote };
}

/* ------------------------------ provider ------------------------------ */

export function createPlacesProvider(opts: GoogleProviderOptions = {}): PlacesProvider {
  const env = () => opts.env ?? process.env;

  return {
    status(): ProviderStatus {
      const missing = readKey(env(), "GOOGLE_PLACES_API_KEY") ? [] : ["GOOGLE_PLACES_API_KEY"];
      return {
        id: PROVIDER,
        label: "Google Places API (New) Text Search",
        capability: "places",
        configured: missing.length === 0,
        missing,
        paid: true,
        costModel: `Paid per request. The minimal field mask includes website and rating, which bills at the Text Search Enterprise tier: about USD ${GOOGLE_PRICES.placesTextSearchUsd.toFixed(3)} per lookup at list price (estimated, price last verified: ${GOOGLE_PRICES_LAST_VERIFIED ?? "never"}). Only derived booleans and bands are stored, never place content. ${UNVERIFIED_NOTE}`,
        docs: PLACES_DOCS,
      };
    },

    async lookup({ name, city, region }, ctx: ProviderContext): Promise<ProviderResult<LocalListing>> {
      const key = readKey(env(), "GOOGLE_PLACES_API_KEY");
      if (!key) return unavailable(PROVIDER, "no_credentials", "GOOGLE_PLACES_API_KEY is not set, so no Google listing lookup was made.");
      const businessName = name.trim();
      if (!businessName) return unavailable(PROVIDER, "not_applicable", "A business name is required to look up a listing.");
      const textQuery = [businessName, city, region]
        .map((p) => p?.trim())
        .filter(Boolean)
        .join(" ");

      return withBudget(ctx, { provider: PROVIDER, operation: "searchText", capability: "places", estimatedUsd: GOOGLE_PRICES.placesTextSearchUsd, units: 1 }, () =>
        guarded(PROVIDER, [key], async () => {
          const call = await googleJsonCall({
            provider: PROVIDER,
            url: opts.baseUrl ?? PLACES_ENDPOINT,
            method: "POST",
            headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": PLACES_FIELD_MASK },
            body: { textQuery },
            key,
            signal: ctx.signal,
            fetchImpl: opts.fetchImpl,
            timeoutMs: opts.timeoutMs ?? 20_000,
          });
          if (!call.ok) return call.result;
          const { listing, statusNote } = mapPlacesResponse(call.json, businessName);
          return ok(
            listing,
            {
              mode: "live",
              provider: PROVIDER,
              providerVersion: "places-v1",
              collectedAt: ctx.now(),
              method: "Places API (New) Text Search with a minimal field mask; derived booleans and bands only",
              licence: "no_persist",
              ...(statusNote ? { note: statusNote } : {}),
            },
            { costUsd: GOOGLE_PRICES.placesTextSearchUsd, units: 1 },
          );
        }).then((result) => ({
          result,
          // A request that reached Google and was answered is billed even when it finds nothing; errors are not.
          costUsd: result.status === "ok" ? GOOGLE_PRICES.placesTextSearchUsd : 0,
          estimated: true,
        })),
      );
    },
  };
}
