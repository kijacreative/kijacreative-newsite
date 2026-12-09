import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import empty from "./fixtures/providers/google/places-empty.json";
import found from "./fixtures/providers/google/places-found.json";
import { createPlacesProvider, GOOGLE_PRICES, GOOGLE_PRICES_LAST_VERIFIED, namesMatch, nameSimilarity, normaliseName, PLACES_FIELD_MASK, ratingBand, reviewCountBand } from "@/engine/providers/google-places";
import type { BudgetDecision, BudgetGate, ProviderContext } from "@/engine/providers/types";

const KEY = "AIzaPlacesFixtureKey-555444333";
const NOW = "2026-12-07T12:00:00.000Z";

type Seen = { method?: string; url: string; headers: http.IncomingHttpHeaders; body: string };
type Mock = { baseUrl: string; seen: Seen[]; close(): Promise<void> };
let mocks: Mock[] = [];
afterEach(async () => {
  await Promise.all(mocks.map((m) => m.close()));
  mocks = [];
});

async function mock(handler: (req: http.IncomingMessage, res: http.ServerResponse, seen: Seen) => void): Promise<Mock> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const entry: Seen = { method: req.method, url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString() };
      seen.push(entry);
      handler(req, res, entry);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const m: Mock = {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/places:searchText`,
    seen,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
  mocks.push(m);
  return m;
}

const sendJson = (res: http.ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(typeof body === "string" ? body : JSON.stringify(body));
};

function makeCtx(decision?: BudgetDecision) {
  const reserved: Array<Parameters<BudgetGate["reserve"]>[0]> = [];
  const recorded: Array<Parameters<BudgetGate["record"]>[0]> = [];
  const budget: BudgetGate = {
    reserve: async (args) => {
      reserved.push(args);
      return decision ?? { ok: true, release: () => undefined };
    },
    record: async (args) => void recorded.push(args),
  };
  const ctx: ProviderContext = { signal: new AbortController().signal, budget, now: () => NOW };
  return { ctx, reserved, recorded };
}

const provider = (m: Mock, env: Record<string, string | undefined> = { GOOGLE_PLACES_API_KEY: KEY }, extra: { timeoutMs?: number } = {}) => createPlacesProvider({ env, baseUrl: m.baseUrl, ...extra });
const dump = (v: unknown) => JSON.stringify(v);
const lookup = (m: Mock, name = "Joe's Pizza", where: { city?: string; region?: string } = { city: "Austin", region: "TX" }, extra: { timeoutMs?: number } = {}) => provider(m, undefined, extra).lookup({ name, ...where }, makeCtx().ctx);

describe("Places provider: request", () => {
  it("POSTs a text query with the key and the minimal field mask in headers, never in the URL", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, found));
    await lookup(m);
    expect(m.seen).toHaveLength(1);
    const seen = m.seen[0];
    expect(seen.method).toBe("POST");
    expect(seen.headers["x-goog-api-key"]).toBe(KEY);
    expect(seen.headers["x-goog-fieldmask"]).toBe("places.id,places.displayName,places.websiteUri,places.rating,places.userRatingCount,places.primaryTypeDisplayName,places.businessStatus");
    expect(seen.headers["x-goog-fieldmask"]).toBe(PLACES_FIELD_MASK);
    expect(seen.url).not.toContain(KEY);
    expect(seen.url).not.toContain("key=");
    expect(JSON.parse(seen.body)).toEqual({ textQuery: "Joe's Pizza Austin TX" });
  });

  it("leaves out a missing city or region instead of sending 'undefined'", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, empty));
    await lookup(m, "Joe's Pizza", {});
    await lookup(m, "  Joe's Pizza ", { city: "Austin", region: "" });
    expect(JSON.parse(m.seen[0].body).textQuery).toBe("Joe's Pizza");
    expect(JSON.parse(m.seen[1].body).textQuery).toBe("Joe's Pizza Austin");
  });

  it("requests nothing beyond the fields the evidence shape needs (no address, phone, hours or reviews)", () => {
    const fields = PLACES_FIELD_MASK.split(",");
    for (const banned of ["formattedAddress", "nationalPhoneNumber", "internationalPhoneNumber", "reviews", "regularOpeningHours", "location", "photos"]) {
      expect(fields.some((f) => f.includes(banned))).toBe(false);
    }
  });
});

describe("Places provider: licence-safe mapping", () => {
  it("returns the LocalListing shape with bands and booleans only", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, found));
    const result = await lookup(m);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data).toEqual({
      placeId: "ChIJ-fixture-place-id-001",
      found: true,
      nameMatches: true,
      hasWebsiteLink: true,
      ratingBand: "above_4_5",
      reviewCountBand: "100_to_500",
      claimedOrComplete: null,
      category: "Pizza restaurant",
    });
  });

  it("leaks no place content: no names, addresses, phone numbers, review text, website or raw numbers", async () => {
    // The fixture deliberately contains fields beyond the mask, as a misbehaving server might send.
    const m = await mock((_req, res) => sendJson(res, 200, found));
    const result = await lookup(m);
    const text = dump(result);
    for (const forbidden of ["Joe's Pizza Downtown", "Joe's Plumbing", "123 Fixture Street", "Austin, TX 78701", "555-0100", "Best slice", "joespizza.example.test", "https://", "4.6", "312", "formattedAddress", "displayName", "reviews"]) {
      expect(text, forbidden).not.toContain(forbidden);
    }
    expect(Object.keys(result.status === "ok" ? result.data : {}).sort()).toEqual(["category", "claimedOrComplete", "found", "hasWebsiteLink", "nameMatches", "placeId", "ratingBand", "reviewCountBand"]);
  });

  it("marks provenance live with the no_persist licence and a stated method", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, found));
    const result = await lookup(m);
    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.provenance).toMatchObject({ mode: "live", provider: "google-places", collectedAt: NOW, licence: "no_persist" });
    expect(result.provenance.method).toContain("minimal field mask");
  });

  it("reports found:false for an empty response without inventing fields", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, empty));
    const result = await lookup(m);
    expect(result).toMatchObject({ status: "ok", data: { found: false } });
    if (result.status === "ok") expect(result.data).toEqual({ found: false });
  });

  it("picks the best name match among candidates and flags a mismatch", async () => {
    const reordered = { places: [...found.places].reverse() };
    const m = await mock((_req, res) => sendJson(res, 200, reordered));
    const good = await lookup(m, "Joes Pizza");
    expect(good).toMatchObject({ status: "ok", data: { nameMatches: true, placeId: "ChIJ-fixture-place-id-001" } });
    const bad = await lookup(m, "Totally Different Bakery");
    expect(bad).toMatchObject({ status: "ok", data: { found: true, nameMatches: false } });
  });

  it("derives bands and booleans when optional fields are absent", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, { places: [{ id: "p1", displayName: { text: "Quiet Cafe" } }] }));
    const result = await lookup(m, "Quiet Cafe");
    expect(result).toMatchObject({ status: "ok", data: { found: true, nameMatches: true, hasWebsiteLink: false, ratingBand: "none", reviewCountBand: "none", claimedOrComplete: null } });
    if (result.status === "ok") expect(result.data.category).toBeUndefined();
  });

  it("notes a permanently closed listing in provenance without storing place content", async () => {
    const closed = { places: [{ ...found.places[0], businessStatus: "CLOSED_PERMANENTLY" }] };
    const m = await mock((_req, res) => sendJson(res, 200, closed));
    const result = await lookup(m);
    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.provenance.note).toBe("Google marks this listing as permanently closed.");
  });
});

describe("Places provider: bands and name matching", () => {
  it("bands ratings at the documented edges", () => {
    expect(ratingBand(null)).toBe("none");
    expect(ratingBand(0)).toBe("none");
    expect(ratingBand(3.9)).toBe("under_4");
    expect(ratingBand(4)).toBe("4_to_4_5");
    expect(ratingBand(4.5)).toBe("4_to_4_5");
    expect(ratingBand(4.6)).toBe("above_4_5");
    expect(ratingBand(5)).toBe("above_4_5");
  });

  it("bands review counts at the documented edges", () => {
    expect(reviewCountBand(null)).toBe("none");
    expect(reviewCountBand(0)).toBe("none");
    expect(reviewCountBand(1)).toBe("under_25");
    expect(reviewCountBand(24)).toBe("under_25");
    expect(reviewCountBand(25)).toBe("25_to_100");
    expect(reviewCountBand(100)).toBe("25_to_100");
    expect(reviewCountBand(101)).toBe("100_to_500");
    expect(reviewCountBand(500)).toBe("100_to_500");
    expect(reviewCountBand(501)).toBe("above_500");
  });

  it("normalises case, accents, punctuation, ampersands and legal suffixes", () => {
    expect(normaliseName("Joe's Pizza, LLC")).toBe("joes pizza");
    expect(normaliseName("The Café & Bar Inc.")).toBe("cafe and bar");
    expect(normaliseName("  A-1   Plumbing  ")).toBe("a 1 plumbing");
  });

  it("matches the same business under light differences and rejects different ones", () => {
    const same: Array<[string, string]> = [
      ["Joe's Pizza", "Joes Pizza"],
      ["Joe's Pizza LLC", "Joe’s Pizza"],
      ["The Coffee Shop", "Coffee Shop"],
      ["Joe's Pizza", "Joe's Pizza Downtown"],
      ["Smith & Sons Plumbing", "Smith and Sons Plumbing"],
      ["Café Luna", "Cafe Luna"],
    ];
    for (const [a, b] of same) expect(namesMatch(a, b), `${a} / ${b}`).toBe(true);
    const different: Array<[string, string]> = [
      ["Joe's Pizza", "Joe's Plumbing"],
      ["Starbucks", "Stardust Motel"],
      ["Acme Dental", "Acme Auto Repair"],
      ["", "Anything"],
      ["Something", ""],
    ];
    for (const [a, b] of different) expect(namesMatch(a, b), `${a} / ${b}`).toBe(false);
  });

  it("is deterministic and symmetric in its similarity score", () => {
    expect(nameSimilarity("Joe's Pizza", "Joes Pizzeria")).toBe(nameSimilarity("Joes Pizzeria", "Joe's Pizza"));
    expect(nameSimilarity("abc", "abc")).toBe(1);
    expect(nameSimilarity("alpha", "zzzzz")).toBe(0);
    const runs = new Set(Array.from({ length: 5 }, () => nameSimilarity("Blue Door Bakery", "Blue Door Bakehouse")));
    expect(runs.size).toBe(1);
  });
});

describe("Places provider: cost, credentials and budget", () => {
  it("states the price constant with a verification date field and uses it for the reservation", async () => {
    expect(GOOGLE_PRICES.placesTextSearchUsd).toBeGreaterThan(0);
    expect(GOOGLE_PRICES_LAST_VERIFIED).toBeNull(); // not verified: the pricing page was unreachable when this was written
    const m = await mock((_req, res) => sendJson(res, 200, found));
    const { ctx, reserved, recorded } = makeCtx();
    const result = await provider(m).lookup({ name: "Joe's Pizza", city: "Austin", region: "TX" }, ctx);
    expect(reserved).toEqual([{ provider: "google-places", operation: "searchText", capability: "places", estimatedUsd: GOOGLE_PRICES.placesTextSearchUsd, units: 1 }]);
    expect(recorded).toEqual([{ provider: "google-places", operation: "searchText", units: 1, costUsd: GOOGLE_PRICES.placesTextSearchUsd, estimated: true, outcome: "ok" }]);
    if (result.status === "ok") expect(result.costUsd).toBe(GOOGLE_PRICES.placesTextSearchUsd);
  });

  it("records no cost for a failed request, still flagged as an estimate", async () => {
    const m = await mock((_req, res) => sendJson(res, 500, { error: { message: "boom" } }));
    const { ctx, recorded } = makeCtx();
    await provider(m).lookup({ name: "Joe's Pizza" }, ctx);
    expect(recorded[0]).toMatchObject({ costUsd: 0, estimated: true, outcome: "error" });
  });

  it("returns no_credentials with zero requests and no budget reservation when the key is missing", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, found));
    for (const env of [{}, { GOOGLE_PLACES_API_KEY: "" }]) {
      const { ctx, reserved } = makeCtx();
      expect(await provider(m, env).lookup({ name: "Joe's Pizza" }, ctx)).toMatchObject({ status: "unavailable", reason: "no_credentials", provider: "google-places" });
      expect(reserved).toHaveLength(0);
    }
    expect(m.seen).toHaveLength(0);
  });

  it("does not look up a blank name", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, found));
    expect(await lookup(m, "   ")).toMatchObject({ status: "unavailable", reason: "not_applicable" });
    expect(m.seen).toHaveLength(0);
  });

  it("honours a kill switch and a daily cap with zero requests", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, found));
    const kill = makeCtx({ ok: false, reason: "kill_switch", message: "places off" });
    expect(await provider(m).lookup({ name: "Joe's Pizza" }, kill.ctx)).toMatchObject({ status: "unavailable", reason: "disabled", message: "places off" });
    const cap = makeCtx({ ok: false, reason: "daily_cap", message: "cap" });
    expect(await provider(m).lookup({ name: "Joe's Pizza" }, cap.ctx)).toMatchObject({ status: "unavailable", reason: "budget_exceeded" });
    expect(m.seen).toHaveLength(0);
  });
});

describe("Places provider: failures", () => {
  it("maps 401 and 403 to unauthorized", async () => {
    for (const status of [401, 403]) {
      const m = await mock((_req, res) => sendJson(res, status, { error: { code: status, message: "Places API (New) has not been used in project 1 before or it is disabled.", status: "PERMISSION_DENIED" } }));
      expect(await lookup(m)).toMatchObject({ status: "unavailable", reason: "unauthorized", provider: "google-places" });
    }
  });

  it("maps an invalid key (HTTP 400 API_KEY_INVALID) to unauthorized", async () => {
    const m = await mock((_req, res) => sendJson(res, 400, { error: { code: 400, message: "API key not valid. Please pass a valid API key.", details: [{ reason: "API_KEY_INVALID" }] } }));
    expect(await lookup(m)).toMatchObject({ status: "unavailable", reason: "unauthorized" });
  });

  it("maps 429 to quota_exhausted", async () => {
    const m = await mock((_req, res) => sendJson(res, 429, { error: { code: 429, message: "Quota exceeded", status: "RESOURCE_EXHAUSTED" } }));
    expect(await lookup(m)).toMatchObject({ status: "unavailable", reason: "quota_exhausted" });
  });

  it("maps 500 to a retryable error", async () => {
    const m = await mock((_req, res) => sendJson(res, 500, { error: { code: 500, message: "Internal" } }));
    expect(await lookup(m)).toMatchObject({ status: "error", retryable: true });
  });

  it("maps a hanging server to a timeout", async () => {
    const m = await mock(() => undefined);
    expect(await lookup(m, "Joe's Pizza", { city: "Austin", region: "TX" }, { timeoutMs: 120 })).toMatchObject({ status: "unavailable", reason: "timeout" });
  });

  it("maps malformed JSON to an error", async () => {
    const m = await mock((_req, res) => sendJson(res, 200, "{{{"));
    expect((await lookup(m)).status).toBe("error");
  });

  it("never puts the key in a returned message, even when the server echoes the request", async () => {
    const echoes: Array<(req: http.IncomingMessage, res: http.ServerResponse, seen: Seen) => void> = [
      (_req, res, seen) => sendJson(res, 500, { error: { message: `failed with X-Goog-Api-Key: ${seen.headers["x-goog-api-key"]}` } }),
      (_req, res, seen) => sendJson(res, 403, { error: { message: `denied for ${seen.headers["x-goog-api-key"]}` } }),
      (_req, res, seen) => sendJson(res, 400, `bad request ${JSON.stringify(seen.headers)}`),
      (_req, res, seen) => sendJson(res, 200, `<html>${seen.headers["x-goog-api-key"]}</html>`),
    ];
    for (const handler of echoes) {
      const m = await mock(handler);
      expect(dump(await lookup(m))).not.toContain(KEY);
    }
    const dead = { baseUrl: "http://127.0.0.1:1/v1/places:searchText", seen: [], close: async () => undefined } as Mock;
    expect(dump(await lookup(dead))).not.toContain(KEY);
  });
});

describe("Places provider: status", () => {
  it("is a paid provider and lists the missing variable name only", () => {
    expect(createPlacesProvider({ env: {} }).status()).toMatchObject({ id: "google-places", capability: "places", configured: false, missing: ["GOOGLE_PLACES_API_KEY"], paid: true });
    const s = createPlacesProvider({ env: { GOOGLE_PLACES_API_KEY: KEY } }).status();
    expect(s).toMatchObject({ configured: true, missing: [] });
    expect(dump(s)).not.toContain(KEY);
  });

  it("explains the cost, the licence limit and that it is unverified", () => {
    const s = createPlacesProvider({ env: {} }).status();
    expect(s.costModel).toContain("Paid per request");
    expect(s.costModel).toContain(GOOGLE_PRICES.placesTextSearchUsd.toFixed(3));
    expect(s.costModel).toContain("never place content");
    expect(s.costModel).toContain("verifiedAgainstDocs: false");
    expect(s.docs).toBe("https://developers.google.com/maps/documentation/places/web-service/text-search");
  });
});
