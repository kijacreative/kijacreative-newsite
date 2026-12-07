/**
 * Provenance travels with every piece of data. The rule that matters most:
 * a demo, manual, cached or estimated value must never be able to pass as a
 * live measurement. The UI reads `mode` to label it; the scorer reads it to
 * lower confidence; tests assert demo data never reaches a live report.
 */
export type DataMode =
  | "live" //      measured by us, now, in this run
  | "cached" //    measured earlier; carries its original collectedAt
  | "demo" //      fixture data for local development. Always labelled DEMO
  | "manual" //    entered or imported by a person or analyst, with a stated source
  | "estimate"; // third-party or modelled estimate

export type Provenance = {
  mode: DataMode;
  provider: string; //                 e.g. "lighthouse-local", "psi", "dataforseo", "analyst"
  providerVersion?: string;
  collectedAt: string; //              ISO timestamp of the measurement itself
  sourceUrl?: string;
  device?: "mobile" | "desktop";
  location?: string; //                search or AI geo context
  method?: string; //                  short human description of test conditions
  /** "no_persist": licence forbids storing the raw value (Google Places). Only derived outcomes are kept. */
  licence?: "standard" | "no_persist" | "client_authorised";
  note?: string;
};

export type UnavailableReason =
  | "no_credentials"
  | "quota_exhausted"
  | "blocked_by_site" //   the site's own bot protection refused us; we do not bypass it
  | "blocked_by_robots" // robots.txt disallows the path
  | "blocked_by_policy" // our SSRF/egress policy refused the target
  | "disabled" //          a kill switch or setting turned it off
  | "budget_exceeded"
  | "unsupported"
  | "unauthorized" //     credentials present but rejected, or the API is not enabled for the key
  | "no_data" //          the provider answered and has nothing for this target (for example CrUX for a low-traffic site)
  | "timeout"
  | "upstream_error"
  | "not_applicable";

/** Every provider returns this. It never throws and never fabricates data. */
export type ProviderResult<T> =
  | { status: "ok"; data: T; provenance: Provenance; costUsd?: number; units?: number }
  | { status: "unavailable"; reason: UnavailableReason; message: string; provider: string }
  | { status: "error"; message: string; provider: string; retryable: boolean };

export const ok = <T>(data: T, provenance: Provenance, extra: { costUsd?: number; units?: number } = {}): ProviderResult<T> => ({
  status: "ok",
  data,
  provenance,
  ...extra,
});
export const unavailable = (provider: string, reason: UnavailableReason, message: string): ProviderResult<never> => ({
  status: "unavailable",
  reason,
  message,
  provider,
});
export const failed = (provider: string, message: string, retryable = true): ProviderResult<never> => ({
  status: "error",
  message,
  provider,
  retryable,
});

export const isoNow = () => new Date().toISOString();
