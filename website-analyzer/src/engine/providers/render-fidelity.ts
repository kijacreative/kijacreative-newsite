/**
 * Did the page render the way a visitor would see it?
 *
 * A lab test or screenshot taken while the stylesheet or the main scripts failed to load describes
 * a half-built page: it looks fast, it looks broken, and neither is true of the real site. Such a
 * result must be discarded, not scored and not shown to a client. This module makes that call from
 * the list of requests the browser made. It is pure so every threshold is tested.
 *
 * Failure here means "could not be fetched from this worker" (DNS, connection, timeout). A resource
 * the site itself serves as an error (a 404 script) is the site's own problem and is a finding, not
 * a measurement fault, so HTTP error statuses are not counted.
 */

export type ObservedRequest = {
  url: string;
  /** Lowercase resource type: document, stylesheet, script, font, image, xhr, fetch, other. */
  resourceType: string;
  /** True when the browser could not complete the request at the network level. */
  failed: boolean;
  /** Browser error text, for example net::ERR_NAME_NOT_RESOLVED. Optional. */
  errorText?: string;
};

export type RenderFidelity = {
  ok: boolean;
  /** Plain-language reason, present when ok is false. */
  reason?: string;
  total: number;
  failedCount: number;
  failedHosts: string[];
  failedByType: Record<string, number>;
};

/** Failures that are the page's own doing (cancelled prefetches, its own CSP) rather than a fault in measurement. */
const BENIGN_ERROR = /ERR_ABORTED|ERR_BLOCKED_BY_(CSP|CLIENT|ORB|RESPONSE)|ERR_INSUFFICIENT_RESOURCES/i;

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return "unknown";
  }
};

/** Normalises Lighthouse resource types ("Stylesheet") and Chromium ones ("stylesheet"). */
export const normaliseResourceType = (t: string | undefined): string => (t ?? "other").toLowerCase();

export const SCRIPT_FAILURE_MIN = 2;
export const SCRIPT_FAILURE_SHARE = 0.3;

export function assessRenderFidelity(requests: readonly ObservedRequest[]): RenderFidelity {
  const failed = requests.filter((r) => r.failed && !(r.errorText && BENIGN_ERROR.test(r.errorText)));
  const failedByType: Record<string, number> = {};
  for (const r of failed) failedByType[r.resourceType] = (failedByType[r.resourceType] ?? 0) + 1;
  const failedHosts = [...new Set(failed.map((r) => hostOf(r.url)))].sort();
  const base = { total: requests.length, failedCount: failed.length, failedHosts, failedByType };

  const docFailed = failedByType.document ?? 0;
  const cssFailed = failedByType.stylesheet ?? 0;
  const scriptFailed = failedByType.script ?? 0;
  const scriptTotal = requests.filter((r) => r.resourceType === "script").length;

  const where = failedHosts.length ? ` (${failedHosts.slice(0, 4).join(", ")}${failedHosts.length > 4 ? ", and others" : ""})` : "";
  if (docFailed > 0) return { ...base, ok: false, reason: `The page itself could not be loaded completely${where}.` };
  if (cssFailed > 0) {
    return { ...base, ok: false, reason: `${cssFailed} stylesheet${cssFailed === 1 ? "" : "s"} could not be loaded from this worker${where}, so the page did not render as a visitor would see it. The result was discarded rather than reported.` };
  }
  if (scriptFailed >= SCRIPT_FAILURE_MIN && scriptTotal > 0 && scriptFailed / scriptTotal >= SCRIPT_FAILURE_SHARE) {
    return { ...base, ok: false, reason: `${scriptFailed} of ${scriptTotal} scripts could not be loaded from this worker${where}, so the page did not behave as a visitor would see it. The result was discarded rather than reported.` };
  }
  return { ...base, ok: true };
}

/** A short note for results that passed but had minor load failures, so the omission is visible. */
export function fidelityNote(f: RenderFidelity): string | null {
  if (!f.ok || f.failedCount === 0) return null;
  return `${f.failedCount} of ${f.total} requests could not be loaded (${f.failedHosts.slice(0, 4).join(", ")}). None were stylesheets or a large share of scripts.`;
}

/** Lighthouse "network-requests" items: failed requests have statusCode -1. */
export function requestsFromLighthouse(lhr: unknown): ObservedRequest[] {
  const audits = (lhr as { audits?: Record<string, { details?: { items?: unknown[] } }> } | null)?.audits;
  const items = audits?.["network-requests"]?.details?.items;
  if (!Array.isArray(items)) return [];
  const out: ObservedRequest[] = [];
  for (const raw of items) {
    const i = raw as { url?: unknown; resourceType?: unknown; statusCode?: unknown; experimentalFromMainFrame?: unknown };
    if (typeof i?.url !== "string") continue;
    let resourceType = normaliseResourceType(typeof i.resourceType === "string" ? i.resourceType : undefined);
    // Only the main frame's document is the page. A tracker or ad iframe that is blocked or unreachable also shows
    // up as a document, and Lighthouse leaves the main-frame flag off such a request rather than setting it to
    // false (seen with Lighthouse 13.7), so anything not marked as the main frame is a subframe. If the page's own
    // document had failed, Lighthouse would not have produced a result at all.
    if (resourceType === "document" && i.experimentalFromMainFrame !== true) resourceType = "subframe";
    out.push({ url: i.url, resourceType, failed: typeof i.statusCode === "number" && i.statusCode === -1 });
  }
  return out;
}
