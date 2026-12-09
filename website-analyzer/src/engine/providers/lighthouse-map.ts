import type { Device, LabPerf } from "../core/evidence-kinds";

/**
 * Pure mapping from a Lighthouse result (LHR) to the LabPerf evidence payload.
 *
 * Lighthouse 13 moved many classic audits into "insights" (render-blocking-insight,
 * image-delivery-insight, cache-insight, document-latency-insight, dom-size-insight,
 * modern-http-insight, third-parties-insight, cls-culprits-insight, lcp-breakdown-insight)
 * and deleted others (uses-optimized-images, modern-image-formats, offscreen-images,
 * uses-text-compression, uses-long-cache-ttl, dom-size, uses-http2, render-blocking-resources,
 * third-party-summary, layout-shift-elements, largest-contentful-paint-element).
 * PageSpeed Insights can still return either generation, so every field tries the 13.x
 * insight first and falls back to the classic audit. A value that no audit provides is
 * `null`, never 0: absence of evidence is not evidence of absence.
 */

type Rec = Record<string, unknown>;

const rec = (v: unknown): Rec | null => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const round = (v: number | null, digits = 0): number | null => {
  if (v === null) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

export type MapOptions = {
  device: Device;
  /** How many runs this result represents. 1 for a single LHR. */
  runs: number;
  url: string;
  source?: LabPerf["source"];
};

function getAudit(lhr: Rec, id: string): Rec | null {
  const audit = rec(rec(lhr.audits)?.[id]);
  if (!audit) return null;
  const mode = audit.scoreDisplayMode;
  // An audit that errored or needs a human has no usable number.
  if (mode === "error" || mode === "manual") return null;
  return audit;
}

const detailsOf = (audit: Rec | null): Rec | null => rec(audit?.details);
const itemsOf = (audit: Rec | null): Rec[] => arr(detailsOf(audit)?.items).map(rec).filter((r): r is Rec => r !== null);
const debugDataOf = (audit: Rec | null): Rec | null => rec(detailsOf(audit)?.debugData);

const metricValue = (lhr: Rec, id: string): number | null => num(getAudit(lhr, id)?.numericValue);

/** First non-null result of the candidates, in order. */
function firstOf(...candidates: Array<() => number | null>): number | null {
  for (const c of candidates) {
    const v = c();
    if (v !== null) return v;
  }
  return null;
}

/* ------------------------------ conditions ------------------------------ */

type Throttling = { rttMs?: number; throughputKbps?: number; cpuSlowdownMultiplier?: number };

/**
 * States exactly what ran. The Lighthouse presets are recognised by their numbers so the
 * label is only ever "slow 4G" or "dense 4G" when the settings really are those presets.
 */
export function describeThrottling(settings: unknown): { throttling: string; cpuSlowdown?: number; network?: string } {
  const s = rec(settings);
  const t = (rec(s?.throttling) ?? {}) as Throttling;
  const method = str(s?.throttlingMethod);
  const cpu = num(t.cpuSlowdownMultiplier);
  const rtt = num(t.rttMs);
  const kbps = num(t.throughputKbps);
  const network = rtt !== null && kbps !== null ? `${round(rtt, 1)} ms RTT, ${round(kbps, 0)} Kbps throughput` : undefined;
  if (method === "provided") return { throttling: "none (observed, unthrottled)", cpuSlowdown: cpu ?? undefined, network };
  const cpuLabel = cpu === null ? "CPU slowdown not reported" : cpu <= 1 ? "no CPU slowdown" : `${cpu}x CPU slowdown`;
  let net = "network throttling not reported";
  if (rtt !== null && kbps !== null) {
    if (Math.abs(rtt - 150) < 1 && Math.abs(kbps - 1638.4) < 1) net = "slow 4G";
    else if (Math.abs(rtt - 40) < 1 && Math.abs(kbps - 10240) < 1) net = "dense 4G";
    else net = `${round(rtt, 0)} ms RTT / ${round(kbps, 0)} Kbps`;
  }
  const prefix = method === "devtools" ? "applied" : "simulated";
  return { throttling: `${prefix} ${net}, ${cpuLabel}`, cpuSlowdown: cpu ?? undefined, network };
}

/* ------------------------------ transfer ------------------------------ */

type Transfer = LabPerf["transfer"];

function firstPartyOrigins(lhr: Rec): Set<string> {
  const out = new Set<string>();
  for (const e of arr(lhr.entities).map(rec)) if (e && e.isFirstParty === true) for (const o of arr(e.origins)) if (typeof o === "string") out.add(o);
  return out;
}

function hostOf(value: string): string | null {
  try {
    return new URL(value).hostname || null;
  } catch {
    return null;
  }
}

function thirdPartyHosts(lhr: Rec): string[] {
  const hosts = new Set<string>();
  for (const e of arr(lhr.entities).map(rec)) {
    if (!e || e.isFirstParty === true) continue;
    for (const o of arr(e.origins)) {
      const h = typeof o === "string" ? hostOf(o) : null;
      if (h) hosts.add(h);
    }
  }
  if (hosts.size === 0) {
    for (const item of itemsOf(getAudit(lhr, "third-parties-insight"))) {
      for (const sub of arr(rec(item.subItems)?.items).map(rec)) {
        const h = typeof sub?.url === "string" ? hostOf(sub.url) : null;
        if (h) hosts.add(h);
      }
    }
  }
  return [...hosts].sort().slice(0, 25);
}

function mapTransfer(lhr: Rec): Transfer {
  const byType = new Map<string, { requestCount: number | null; transferSize: number | null }>();
  for (const item of itemsOf(getAudit(lhr, "resource-summary"))) {
    const type = str(item.resourceType);
    if (type) byType.set(type, { requestCount: num(item.requestCount), transferSize: num(item.transferSize) });
  }
  const summarised = byType.size > 0;

  // Fallback: rebuild the same numbers from the network request log.
  const requests = itemsOf(getAudit(lhr, "network-requests"));
  const derived = new Map<string, number>();
  let derivedTotal = 0;
  let derivedThirdParty = 0;
  const thirdByHost = new Map<string, number>();
  const first = firstPartyOrigins(lhr);
  for (const r of requests) {
    const size = num(r.transferSize) ?? 0;
    const type = (str(r.resourceType) ?? "other").toLowerCase();
    derived.set(type, (derived.get(type) ?? 0) + size);
    derivedTotal += size;
    const origin = str(r.url) ? safeOrigin(String(r.url)) : null;
    if (origin && first.size > 0 && !first.has(origin)) {
      derivedThirdParty += size;
      const host = hostOf(origin);
      if (host) thirdByHost.set(host, (thirdByHost.get(host) ?? 0) + size);
    }
  }
  const haveRequests = requests.length > 0;

  const pick = (summaryKey: string, networkKey: string): number | null => (summarised ? (byType.get(summaryKey)?.transferSize ?? null) : haveRequests ? derived.get(networkKey) ?? 0 : null);
  const total = summarised ? (byType.get("total")?.transferSize ?? null) : null;

  return {
    totalBytes: firstOf(() => total, () => metricValue(lhr, "total-byte-weight"), () => (haveRequests ? derivedTotal : null)),
    jsBytes: pick("script", "script"),
    cssBytes: pick("stylesheet", "stylesheet"),
    imageBytes: pick("image", "image"),
    fontBytes: pick("font", "font"),
    requests: firstOf(() => (summarised ? (byType.get("total")?.requestCount ?? null) : null), () => (haveRequests ? requests.length : null)),
    thirdPartyBytes: firstOf(
      () => (summarised ? (byType.get("third-party")?.transferSize ?? null) : null),
      () => sumItems(getAudit(lhr, "third-parties-insight"), "transferSize"),
      () => (haveRequests && first.size > 0 ? derivedThirdParty : null),
    ),
    thirdPartyHosts: thirdPartyHosts(lhr),
    // Bytes by host let a report tell a platform's own delivery hosts from add-ons; only when the request log was read.
    ...(haveRequests && first.size > 0 && thirdByHost.size > 0
      ? { thirdPartyByHost: Object.fromEntries([...thirdByHost].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 25)) }
      : {}),
  };
}

function safeOrigin(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function sumItems(audit: Rec | null, key: string): number | null {
  if (!audit) return null;
  const items = itemsOf(audit);
  if (items.length === 0 && !detailsOf(audit)) return null;
  return items.reduce((acc, item) => acc + (num(item[key]) ?? 0), 0);
}

/* ------------------------------ audits ------------------------------ */

/** Bytes an `opportunity`-style audit says could be saved. Row sums are a last resort, and an empty table is not evidence of 0. */
function opportunityBytes(audit: Rec | null): number | null {
  if (!audit) return null;
  const d = detailsOf(audit);
  return firstOf(
    () => num(d?.overallSavingsBytes),
    () => num(debugDataOf(audit)?.wastedBytes),
    () => num(rec(d?.summary)?.wastedBytes),
    () => (audit.numericUnit === "byte" ? num(audit.numericValue) : null),
    () => (itemsOf(audit).length > 0 ? sumItems(audit, "wastedBytes") : null),
  );
}

function opportunityMs(audit: Rec | null): number | null {
  if (!audit) return null;
  return firstOf(
    () => num(detailsOf(audit)?.overallSavingsMs),
    () => (audit.numericUnit === "millisecond" ? num(audit.numericValue) : null),
  );
}

type ImageSplit = { modernFormat: number; other: number };

/** Splits image-delivery-insight savings by the reason Lighthouse gives for each item. */
function imageSavings(audit: Rec): ImageSplit {
  let modernFormat = 0;
  let other = 0;
  for (const item of itemsOf(audit)) {
    const subs = arr(rec(item.subItems)?.items).map(rec).filter((r): r is Rec => r !== null);
    if (subs.length === 0) {
      other += num(item.wastedBytes) ?? 0;
      continue;
    }
    for (const sub of subs) {
      const bytes = num(sub.wastedBytes) ?? 0;
      if (/modern image format|webp|avif/i.test(str(sub.reason) ?? "")) modernFormat += bytes;
      else other += bytes;
    }
  }
  return { modernFormat, other };
}

function usesHttp2(lhr: Rec): boolean | null {
  const insight = getAudit(lhr, "modern-http-insight");
  if (insight && itemsOf(insight).length > 0) return false;
  // The request log is the fact; the insight only lists what it estimates is worth fixing.
  const protocols = itemsOf(getAudit(lhr, "network-requests"))
    .map((r) => str(r.protocol)?.toLowerCase())
    .filter((p): p is string => !!p && p.startsWith("http/"));
  if (protocols.length > 0) return !protocols.some((p) => p === "http/1.0" || p === "http/1.1");
  if (insight && detailsOf(insight)) return true;
  const classic = getAudit(lhr, "uses-http2");
  const score = num(classic?.score);
  return score === null ? null : score >= 0.9;
}

function layoutShiftCulprits(lhr: Rec): number | null {
  // Each row of layout-shifts (13.x) or layout-shift-elements (classic) is one shifting element.
  for (const id of ["layout-shifts", "layout-shift-elements"]) {
    const d = rec(rec(rec(lhr.audits)?.[id])?.details);
    if (d && Array.isArray(d.items)) return d.items.length;
  }
  // The insight wraps the same table in a list and adds a "Total" text row that is not a culprit.
  const insight = rec(rec(lhr.audits)?.["cls-culprits-insight"]);
  const list = rec(insight?.details);
  if (list && Array.isArray(list.items)) {
    let count = 0;
    for (const table of list.items.map(rec)) for (const row of arr(table?.items).map(rec)) if (rec(row?.node)?.type === "node") count += 1;
    return count;
  }
  return null;
}

function mapAudits(lhr: Rec): LabPerf["audits"] {
  const image = getAudit(lhr, "image-delivery-insight");
  const split = image ? imageSavings(image) : null;
  const docLatency = getAudit(lhr, "document-latency-insight");
  const docChecklist = rec(detailsOf(docLatency)?.items);
  const cache = getAudit(lhr, "cache-insight");

  return {
    renderBlockingMs: round(firstOf(() => opportunityMs(getAudit(lhr, "render-blocking-insight")), () => opportunityMs(getAudit(lhr, "render-blocking-resources")))),
    unusedJsBytes: round(opportunityBytes(getAudit(lhr, "unused-javascript"))),
    unusedCssBytes: round(opportunityBytes(getAudit(lhr, "unused-css-rules"))),
    unoptimisedImagesBytes: round(firstOf(() => (split ? split.other : null), () => opportunityBytes(getAudit(lhr, "uses-optimized-images")))),
    offscreenImagesBytes: round(opportunityBytes(getAudit(lhr, "offscreen-images"))), // no 13.x replacement: null unless a classic audit ran
    nextGenFormatBytes: round(firstOf(() => (split ? split.modernFormat : null), () => opportunityBytes(getAudit(lhr, "modern-image-formats")))),
    textCompressionBytes: round(
      firstOf(
        () => num(debugDataOf(docLatency)?.wastedBytes),
        () => (docChecklist && rec(docChecklist.usesCompression)?.value === true ? 0 : null),
        () => opportunityBytes(getAudit(lhr, "uses-text-compression")),
      ),
    ),
    cachePolicyBytes: round(
      firstOf(
        () => (cache ? opportunityBytes(cache) : null),
        () => opportunityBytes(getAudit(lhr, "uses-long-cache-ttl")),
        () => num(getAudit(lhr, "uses-long-cache-ttl")?.numericValue),
      ),
    ),
    mainThreadMs: round(metricValue(lhr, "mainthread-work-breakdown")),
    domSize: round(
      firstOf(
        () => num(debugDataOf(getAudit(lhr, "dom-size-insight"))?.totalElements),
        () => metricValue(lhr, "dom-size-insight"),
        () => metricValue(lhr, "dom-size"),
      ),
    ),
    layoutShiftCulprits: layoutShiftCulprits(lhr),
    usesHttp2: usesHttp2(lhr),
  };
}

/* --------------------------- LCP element, opportunities --------------------------- */

const TEXT_TAGS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "span", "a", "li", "blockquote", "button", "label", "td", "th", "figcaption", "strong", "em"]);

function lcpKind(snippet: string | null): "image" | "text" | "video" | "other" | undefined {
  if (!snippet) return undefined;
  const tag = /^<\s*([a-z0-9-]+)/i.exec(snippet)?.[1]?.toLowerCase();
  if (!tag) return undefined;
  if (tag === "img" || tag === "picture" || tag === "image") return "image";
  if (tag === "video") return "video";
  if (TEXT_TAGS.has(tag)) return "text";
  return "other";
}

function mapLcpElement(lhr: Rec): LabPerf["lcpElement"] {
  const candidates: Array<Rec | null> = [];
  for (const id of ["lcp-breakdown-insight", "lcp-discovery-insight"]) {
    for (const item of itemsOf(getAudit(lhr, id))) if (item.type === "node") candidates.push(item);
  }
  // Classic: largest-contentful-paint-element holds a table whose first row is the node.
  const classic = itemsOf(getAudit(lhr, "largest-contentful-paint-element"))[0];
  const classicNode = rec(arr(classic?.items).map(rec)[0]?.node);
  if (classicNode) candidates.push(classicNode);
  const node = candidates.find((c) => c !== null) ?? null;
  if (!node) return undefined;
  const snippet = str(node.snippet);
  const selector = str(node.selector)?.slice(0, 200);
  const kind = lcpKind(snippet);
  const src = snippet ? /\ssrc="([^"]+)"/i.exec(snippet)?.[1] : undefined;
  const out: NonNullable<LabPerf["lcpElement"]> = {};
  if (selector) out.selector = selector;
  if (kind) out.kind = kind;
  if (kind === "image" && src && !src.endsWith("...")) out.url = src;
  return Object.keys(out).length > 0 ? out : undefined;
}

const MAX_OPPORTUNITIES = 8;

function mapOpportunities(lhr: Rec): LabPerf["opportunities"] {
  const out: LabPerf["opportunities"] = [];
  for (const [id, raw] of Object.entries(rec(lhr.audits) ?? {})) {
    const audit = rec(raw);
    if (!audit) continue;
    const mode = audit.scoreDisplayMode;
    if (mode === "notApplicable" || mode === "manual" || mode === "error" || mode === "informative") continue;
    const isOpportunity = detailsOf(audit)?.type === "opportunity" || (id.endsWith("-insight") && (audit.numericUnit === "millisecond" || audit.numericUnit === "byte"));
    if (!isOpportunity) continue;
    const score = num(audit.score);
    if (score !== null && score >= 0.9) continue;
    const ms = round(opportunityMs(audit));
    const bytes = round(opportunityBytes(audit));
    const hasMs = ms !== null && ms >= 1;
    const hasBytes = bytes !== null && bytes >= 1;
    if (!hasMs && !hasBytes) continue;
    out.push({ id, title: str(audit.title) ?? id, ...(hasMs ? { savingsMs: ms } : {}), ...(hasBytes ? { savingsBytes: bytes } : {}) });
  }
  out.sort((a, b) => (b.savingsMs ?? 0) - (a.savingsMs ?? 0) || (b.savingsBytes ?? 0) - (a.savingsBytes ?? 0) || a.id.localeCompare(b.id));
  return out.slice(0, MAX_OPPORTUNITIES);
}

/* ------------------------------ entry points ------------------------------ */

const score100 = (lhr: Rec, category: string): number | null => {
  const score = num(rec(rec(lhr.categories)?.[category])?.score);
  return score === null ? null : Math.round(score * 100);
};

export function mapLighthouseResult(raw: unknown, opts: MapOptions): LabPerf {
  const lhr = rec(raw) ?? {};
  const settings = rec(lhr.configSettings);
  const reportedForm = settings?.formFactor === "mobile" || settings?.formFactor === "desktop" ? settings.formFactor : opts.device;
  const conditions = describeThrottling(settings);
  const userAgent = str(settings?.emulatedUserAgent);
  const metricsItem = itemsOf(getAudit(lhr, "metrics"))[0] ?? null;

  return {
    url: opts.url,
    device: opts.device,
    source: opts.source ?? "lighthouse-local",
    lighthouseVersion: str(lhr.lighthouseVersion) ?? "unknown",
    runs: opts.runs,
    aggregate: opts.runs > 1 ? "median" : "single",
    conditions: {
      formFactor: reportedForm,
      throttling: conditions.throttling,
      ...(conditions.cpuSlowdown !== undefined ? { cpuSlowdown: conditions.cpuSlowdown } : {}),
      ...(conditions.network ? { network: conditions.network } : {}),
      ...(userAgent ? { userAgent } : {}),
    },
    scores: {
      performance: score100(lhr, "performance"),
      accessibility: score100(lhr, "accessibility"),
      bestPractices: score100(lhr, "best-practices"),
      seo: score100(lhr, "seo"),
    },
    metrics: {
      fcpMs: round(metricValue(lhr, "first-contentful-paint")),
      lcpMs: round(metricValue(lhr, "largest-contentful-paint")),
      tbtMs: round(metricValue(lhr, "total-blocking-time")),
      cls: round(metricValue(lhr, "cumulative-layout-shift"), 4),
      speedIndexMs: round(metricValue(lhr, "speed-index")),
      // Simulated time to first byte under the stated conditions, the lab analogue of field TTFB; falls back to server think time.
      ttfbMs: round(firstOf(() => num(metricsItem?.timeToFirstByte), () => metricValue(lhr, "server-response-time"))),
      // INP is a field metric. Only a timespan run reports it; a navigation run leaves it null.
      inpMs: round(metricValue(lhr, "interaction-to-next-paint")),
    },
    lcpElement: mapLcpElement(lhr),
    transfer: mapTransfer(lhr),
    audits: mapAudits(lhr),
    opportunities: mapOpportunities(lhr),
  };
}

/* ------------------------------ aggregation ------------------------------ */

/** Median of the non-null values. For an even count, the mean of the two middle values. */
export function median(values: Array<number | null | undefined>): number | null {
  const v = values.filter((x): x is number => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 === 1 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * Combines several single runs of the SAME conditions into one LabPerf. Every score and
 * metric is the median across runs. The descriptive fields (transfer, audits, opportunities,
 * LCP element) come from the run whose LCP is closest to the median, so they describe a
 * real run rather than a blend. Refuses to mix devices or throttling.
 */
export function medianLabPerf(runs: LabPerf[]): LabPerf {
  if (runs.length === 0) throw new Error("medianLabPerf needs at least one run");
  const base = runs[0];
  for (const r of runs) {
    if (r.device !== base.device || r.conditions.formFactor !== base.conditions.formFactor || r.conditions.throttling !== base.conditions.throttling) {
      throw new Error("Refusing to aggregate Lighthouse runs with different devices or throttling");
    }
  }
  if (runs.length === 1) return { ...base, runs: 1, aggregate: "single" };
  const medLcp = median(runs.map((r) => r.metrics.lcpMs));
  let representative = runs[0];
  if (medLcp !== null) {
    let best = Number.POSITIVE_INFINITY;
    for (const r of runs) {
      const d = r.metrics.lcpMs === null ? Number.POSITIVE_INFINITY : Math.abs(r.metrics.lcpMs - medLcp);
      if (d < best) {
        best = d;
        representative = r;
      }
    }
  }
  const m = (pick: (r: LabPerf) => number | null | undefined, digits = 0) => round(median(runs.map(pick)), digits);
  return {
    ...representative,
    runs: runs.length,
    aggregate: "median",
    scores: {
      performance: m((r) => r.scores.performance),
      accessibility: m((r) => r.scores.accessibility),
      bestPractices: m((r) => r.scores.bestPractices),
      seo: m((r) => r.scores.seo),
    },
    metrics: {
      fcpMs: m((r) => r.metrics.fcpMs),
      lcpMs: m((r) => r.metrics.lcpMs),
      tbtMs: m((r) => r.metrics.tbtMs),
      cls: m((r) => r.metrics.cls, 4),
      speedIndexMs: m((r) => r.metrics.speedIndexMs),
      ttfbMs: m((r) => r.metrics.ttfbMs),
      inpMs: m((r) => r.metrics.inpMs),
    },
  };
}
