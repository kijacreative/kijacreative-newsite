/**
 * Technical health rules: lab page experience per device, field data, payload and delivery,
 * and reliability (HTTPS, links, redirects, mobile basics, automated accessibility, render parity, crawl access).
 *
 * Wording rule: lab results are a simulation of page experience under stated throttling. They are never
 * presented as a search ranking measurement, and missing field data is "not available", never a failure.
 * Accessibility is scored only here, and only from automated checks, which are not proof of WCAG conformance.
 */
import { isPlatformOwnedHost } from "../crawl/platform";
import { EK, type Device, type Evidence, type LabPerf } from "../core/evidence-kinds";
import { linear, pct, plural, seconds } from "../scoring/helpers";
import type { Impact, RuleContext, RuleDef } from "../scoring/types";
import {
  aggregatePageScores,
  buildNotApplicable,
  buildScored,
  buildUnavailable,
  formatBytes,
  formatMs,
  medianOfValues,
  pageSetFor,
  roundTo,
  uniqueSorted,
  vitalBand,
  vitalScore,
  type PageEv,
} from "./shared";

type LabEv = Evidence<typeof EK.LAB_PERF>;
type FieldEv = Evidence<typeof EK.FIELD_PERF>;

/** Confidence ceiling for a lab result that is one run rather than a median of several. */
const SINGLE_RUN_CONFIDENCE = 0.6;
/** The same page whether or not the address ends in a slash or carries a fragment. */
const sameUrl = (u: string): string => u.replace(/#.*$/, "").replace(/\/+$/, "");
const LAB_NOTE = "Lab data is a simulated test under the stated conditions, not a measurement of real visitors.";

/* ============================ lab performance per device ============================ */

function labConditions(recs: ReadonlyArray<LabEv>): string {
  const devices = uniqueSorted(recs.map((r) => r.payload.device)).join("+");
  const versions = uniqueSorted(recs.map((r) => r.payload.lighthouseVersion)).join("+");
  const throttling = uniqueSorted(recs.map((r) => r.payload.conditions.throttling)).join("+");
  return `${devices}|lighthouse ${versions}|${throttling}`;
}

type LabMetric = {
  key: "lcp" | "cls" | "tbt" | "fcp" | "ttfb";
  short: string;
  name: string;
  good: number;
  poor: number;
  read: (m: LabPerf["metrics"]) => number | null;
  fmt: (v: number) => string;
  weight: Record<Device, number>;
  impact: Impact;
  source: string;
  advice: (device: Device) => string;
};

const fmtSeconds = (ms: number) => seconds(ms);
const fmtCls = (v: number) => v.toFixed(3);

const LAB_METRICS: LabMetric[] = [
  {
    key: "lcp",
    short: "LCP",
    name: "Largest Contentful Paint",
    good: 2500,
    poor: 4000,
    read: (m) => m.lcpMs,
    fmt: fmtSeconds,
    weight: { mobile: 3, desktop: 1.5 },
    impact: "major",
    source: "web.dev: Largest Contentful Paint (LCP) thresholds; Lighthouse documentation",
    advice: (d) => `Make the main above-the-fold image or heading appear sooner on ${d}: compress and size the hero image correctly, preload it without lazy loading, and remove render-blocking scripts and stylesheets that load before it.`,
  },
  {
    key: "cls",
    short: "CLS",
    name: "Cumulative Layout Shift",
    good: 0.1,
    poor: 0.25,
    read: (m) => m.cls,
    fmt: fmtCls,
    weight: { mobile: 2, desktop: 1 },
    impact: "moderate",
    source: "web.dev: Cumulative Layout Shift (CLS) thresholds; Lighthouse documentation",
    advice: (d) => `Stop layout jumps on ${d}: set explicit width and height (or CSS aspect-ratio) on images, video and embeds, reserve space for banners and ads, and avoid inserting content above existing content after load.`,
  },
  {
    key: "tbt",
    short: "TBT",
    name: "Total Blocking Time",
    good: 200,
    poor: 600,
    read: (m) => m.tbtMs,
    fmt: formatMs,
    weight: { mobile: 2, desktop: 1 },
    impact: "moderate",
    source: "web.dev: Total Blocking Time (TBT); Lighthouse documentation",
    advice: (d) => `Reduce main-thread work on ${d}: defer or remove non-essential JavaScript such as chat widgets, tag manager scripts and unused bundles, and split long tasks.`,
  },
  {
    key: "fcp",
    short: "FCP",
    name: "First Contentful Paint",
    good: 1800,
    poor: 3000,
    read: (m) => m.fcpMs,
    fmt: fmtSeconds,
    weight: { mobile: 1, desktop: 0.5 },
    impact: "minor",
    source: "web.dev: First Contentful Paint (FCP); Lighthouse documentation",
    advice: (d) => `Get the first content on screen sooner on ${d}: inline the critical CSS, defer non-critical stylesheets and scripts, and preconnect to the origins the page needs early.`,
  },
  {
    key: "ttfb",
    short: "TTFB",
    name: "Time to First Byte",
    good: 800,
    poor: 1800,
    read: (m) => m.ttfbMs,
    fmt: formatMs,
    weight: { mobile: 1.5, desktop: 0.75 },
    impact: "moderate",
    source: "web.dev: Time to First Byte (TTFB); Lighthouse documentation",
    advice: (d) => `Cut server response time on ${d}: look at what happens before the HTML is sent (full page caching, slow database queries, plugins and redirects), and ask the host whether a content delivery network already sits in front of the site.`,
  },
];

function labRule(metric: LabMetric, device: Device): RuleDef {
  const goodText = metric.fmt(metric.good);
  const poorText = metric.fmt(metric.poor);
  const badText = metric.fmt(metric.good + 2 * (metric.poor - metric.good));
  return {
    id: `technical.lab.${device}.${metric.key}`,
    // v2: a single lab run is capped in confidence, and server response time checks a single slow run against the
    // crawler's own request to the same page.
    version: 2,
    category: "technical",
    group: "readiness",
    title: `${metric.name} on ${device} (lab test)`,
    weight: metric.weight[device],
    impact: metric.impact,
    signalFamily: `tech:${metric.key}-${device}`,
    methodology: `Takes the ${device} Lighthouse results stored for this site and uses the median ${metric.short} across all tested URLs (each result is itself the median of its runs; with one tested URL that is simply its value). Thresholds are Google's published ones: good is ${goodText} or less, poor is over ${poorText}. The score is 1 at the good threshold or better, 0.5 at the poor threshold, and falls on the same slope to 0 at ${badText}. ${LAB_NOTE} It describes page experience under the recorded throttling and is not the experience of real visitors; field data is scored separately. The test conditions (device, Lighthouse version, throttling) are recorded and only results with the same conditions are compared.`,
    source: metric.source,
    needs: [EK.LAB_PERF],
    evaluate: (ctx) => {
      const recs = ctx.bundle.labPerf(device);
      if (!recs.length) return buildUnavailable(`No ${device} lab test results are available for this site.`);
      const measured = recs.filter((r) => metric.read(r.payload.metrics) !== null);
      const labValue = medianOfValues(measured.map((r) => metric.read(r.payload.metrics)));
      if (labValue === null) return buildUnavailable(`The ${device} lab tests did not report ${metric.short}.`);
      // Server response time from one lab run can catch a single slow first request. The check that can tell is the
      // crawler's own request to the very same page: when every lab result is a single run and the crawler's request
      // to each tested page answered in less than half the lab time, the crawler's reading of those pages is the
      // better one and the label says both were seen. A median over other pages says nothing about the tested page,
      // so it is not used, and the same rule applies to both devices.
      let value = labValue;
      let reconciled = "";
      const singleRun = measured.every((r) => r.payload.runs < 3);
      if (metric.key === "ttfb" && singleRun) {
        // The lab runs on the address the home page ended at, the crawler records the one it asked for: a page is known by both.
        const crawlByUrl = new Map(ctx.bundle.pages().flatMap((p) => [p.payload.url, p.payload.finalUrl].filter(Boolean).map((u) => [sameUrl(u), p.payload.tech.ttfbMs] as const)));
        const paired = measured.map((r) => crawlByUrl.get(sameUrl(r.payload.url))).filter((n): n is number => typeof n === "number" && n > 0);
        const crawlMedian = paired.length === measured.length ? medianOfValues(paired) : null;
        if (crawlMedian !== null && labValue > 2 * crawlMedian) {
          value = crawlMedian;
          const nRuns = Math.max(...measured.map((r) => r.payload.runs));
          const ran = nRuns <= 1 ? "in a single run" : `as the median of only ${nRuns} runs`;
          reconciled = ` The lab test measured ${metric.fmt(labValue)} ${ran}, but the crawler's own request to ${paired.length === 1 ? "the same page" : `the same ${paired.length} pages`} took ${paired.length === 1 ? "" : "a median of "}${metric.fmt(crawlMedian)}, so that is used: a lab test with so few runs can catch a slow first request.`;
        }
      }
      const band = vitalBand(value, metric.good, metric.poor);
      const over = measured.filter((r) => (metric.read(r.payload.metrics) ?? 0) > metric.good).map((r) => r.payload.url);
      return buildScored({
        score: vitalScore(value, metric.good, metric.poor),
        measured: roundTo(value),
        label: `${reconciled ? "Server response time" : `Simulated ${device} ${metric.short}`} is ${metric.fmt(value)}, which rates ${band} (good is ${goodText} or less, poor is over ${poorText})${measured.length > 1 ? `; median of ${measured.length} tested URLs` : ""}.${reconciled || ` ${LAB_NOTE}`}`,
        evidence: measured,
        urls: over,
        conditions: reconciled ? `crawl|median of page requests|${device}` : labConditions(measured),
        // A single lab run is one sample of a noisy simulation, however it was collected.
        confidenceCap: singleRun ? SINGLE_RUN_CONFIDENCE : 1,
      });
    },
    recommend: () => metric.advice(device),
  };
}

const LAB_RULES: RuleDef[] = (["mobile", "desktop"] as const).flatMap((device) => LAB_METRICS.map((m) => labRule(m, device)));

/* ============================ field data (Chrome UX Report) ============================ */

type FieldMetricDef = {
  key: "lcp" | "inp" | "cls";
  short: string;
  name: string;
  good: number;
  poor: number;
  fmt: (v: number) => string;
  weight: number;
  impact: Impact;
  source: string;
  advice: string;
};

const FIELD_METRICS: FieldMetricDef[] = [
  {
    key: "lcp",
    short: "LCP",
    name: "Largest Contentful Paint",
    good: 2500,
    poor: 4000,
    fmt: fmtSeconds,
    weight: 3,
    impact: "major",
    source: "web.dev: Core Web Vitals thresholds; Chrome UX Report documentation",
    advice: "Real visitors wait too long for the main content: serve the hero image from a CDN in a modern format at the right size, preload it, and reduce server response time and render-blocking resources.",
  },
  {
    key: "inp",
    short: "INP",
    name: "Interaction to Next Paint",
    good: 200,
    poor: 500,
    fmt: formatMs,
    weight: 3,
    impact: "major",
    source: "web.dev: Interaction to Next Paint (INP) thresholds; Chrome UX Report documentation",
    advice: "Real visitors see slow responses to taps and clicks: break up long JavaScript tasks, remove or delay heavy third-party scripts, and keep event handlers light.",
  },
  {
    key: "cls",
    short: "CLS",
    name: "Cumulative Layout Shift",
    good: 0.1,
    poor: 0.25,
    fmt: fmtCls,
    weight: 2,
    impact: "moderate",
    source: "web.dev: Cumulative Layout Shift (CLS) thresholds; Chrome UX Report documentation",
    advice: "Real visitors see the page move while it loads: set dimensions on images and embeds, reserve space for late content such as banners and reviews, and avoid injecting content above existing content.",
  },
];

const NO_FIELD_DATA =
  "No field data was available for this run: the Chrome UX Report was not queried, or it holds no record for this site (it covers only sites with enough real Chrome visitors). Absence is not a failure and says nothing about the site's traffic.";

function pickFieldRecord(evs: ReadonlyArray<FieldEv>, key: FieldMetricDef["key"]): FieldEv | undefined {
  const rank = (e: FieldEv) => (e.payload.scope === "origin" ? 0 : 3) + (e.payload.formFactor === "PHONE" ? 0 : e.payload.formFactor === "ALL" ? 1 : 2);
  return evs
    .filter((e) => e.payload.metrics[key].p75 !== null)
    .sort((a, b) => rank(a) - rank(b) || (a.payload.target < b.payload.target ? -1 : 1))[0];
}

const formFactorText = (f: "PHONE" | "DESKTOP" | "ALL") => (f === "PHONE" ? "phone visitors" : f === "DESKTOP" ? "desktop visitors" : "all visitors");

function fieldRule(metric: FieldMetricDef): RuleDef {
  const goodText = metric.fmt(metric.good);
  const poorText = metric.fmt(metric.poor);
  return {
    id: `technical.field.${metric.key}`,
    version: 1,
    category: "technical",
    group: "readiness",
    title: `${metric.name} for real visitors (field data)`,
    weight: metric.weight,
    impact: metric.impact,
    signalFamily: `tech:field-${metric.key}`,
    methodology: `Reads Chrome UX Report field data, which summarises real Chrome visitors over a 28 day window. The metric passes when the 75th percentile (p75) is ${goodText} or less; over ${poorText} is poor. The score is 1 at the good threshold or better, 0.5 at the poor threshold, and falls on the same slope to 0. Origin level data (the whole site) is preferred over a single page, and phone data over all devices or desktop; the label states which was used, and whether it describes the page or the origin. When no field data exists for the site the rule is unavailable, not a failure: low traffic sites often have none. Field data describes page experience as visitors had it; it is not a lab simulation.`,
    source: metric.source,
    needs: [EK.FIELD_PERF],
    evaluate: (ctx) => {
      const all = ctx.bundle.all(EK.FIELD_PERF);
      if (!all.length) return buildUnavailable(NO_FIELD_DATA);
      const pick = pickFieldRecord(all, metric.key);
      if (!pick) return buildUnavailable(`Field data exists for this site but has no ${metric.short} value at the 75th percentile yet, so it cannot be assessed.`);
      const f = pick.payload;
      const p75 = f.metrics[metric.key].p75 as number;
      const band = vitalBand(p75, metric.good, metric.poor);
      const level = f.scope === "origin" ? `origin level (all pages of ${f.target})` : `page level (${f.target} only)`;
      return buildScored({
        score: vitalScore(p75, metric.good, metric.poor),
        measured: roundTo(p75),
        label: `Real visitor data from the Chrome UX Report, ${level}, ${formFactorText(f.formFactor)}, ${f.period.firstDate} to ${f.period.lastDate}: ${metric.short} at p75 is ${metric.fmt(p75)}, which ${band === "good" ? "passes" : "does not pass"} the threshold of ${goodText} (rated ${band}).`,
        evidence: [pick],
        urls: f.scope === "url" && band !== "good" ? [f.target] : [],
        conditions: `field|crux|${f.scope}|${f.formFactor}|${f.period.firstDate} to ${f.period.lastDate}`,
      });
    },
    recommend: () => metric.advice,
  };
}

const FIELD_RULES: RuleDef[] = FIELD_METRICS.map(fieldRule);

/* ============================ payload and delivery (lab transfer data) ============================ */

/** Payload rules read the mobile lab results when they exist, otherwise desktop. */
function payloadLab(ctx: RuleContext): { recs: LabEv[]; device: Device } | null {
  const mobile = ctx.bundle.labPerf("mobile");
  if (mobile.length) return { recs: mobile, device: "mobile" };
  const desktop = ctx.bundle.labPerf("desktop");
  return desktop.length ? { recs: desktop, device: "desktop" } : null;
}

const NO_LAB = "No lab test results are available for this site, so page payload could not be measured.";
const medianNote = (n: number) => (n > 1 ? ` (median of ${n} tested URLs)` : "");
const PAYLOAD_BASIS = "Uses the mobile lab results when present, otherwise desktop, and the median across tested URLs. ";

const totalWeight: RuleDef = {
  id: "technical.payload.total-weight",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "Total page weight",
  weight: 2,
  impact: "moderate",
  signalFamily: "tech:payload-total",
  methodology: `${PAYLOAD_BASIS}Total transfer size of the tested page: 1.8 MB or less scores 1, 4.5 MB or more scores 0, linear between. ${LAB_NOTE} The thresholds are a Kija heuristic informed by the Lighthouse audit for enormous network payloads and HTTP Archive medians.`,
  source: "Kija heuristic informed by Lighthouse: Avoid enormous network payloads",
  needs: [EK.LAB_PERF],
  evaluate: (ctx) => {
    const lab = payloadLab(ctx);
    if (!lab) return buildUnavailable(NO_LAB);
    const recs = lab.recs.filter((r) => r.payload.transfer.totalBytes !== null);
    const bytes = medianOfValues(recs.map((r) => r.payload.transfer.totalBytes));
    if (bytes === null) return buildUnavailable("The lab tests did not report total transfer size.");
    const requests = medianOfValues(recs.map((r) => r.payload.transfer.requests));
    return buildScored({
      score: linear(bytes, 4_500_000, 1_800_000),
      measured: Math.round(bytes),
      label: `The tested page transfers ${formatBytes(bytes)} on ${lab.device}${requests !== null ? ` in about ${Math.round(requests)} requests` : ""}${medianNote(recs.length)}; 1.8 MB or less is scored as good.`,
      evidence: recs,
      urls: recs.filter((r) => (r.payload.transfer.totalBytes ?? 0) > 1_800_000).map((r) => r.payload.url),
      conditions: labConditions(recs),
    });
  },
  recommend: () => "Reduce what the page downloads: resize and compress images, load below-the-fold media on demand, remove unused scripts and fonts, and replace heavy sliders or video backgrounds with lighter alternatives.",
};

const jsWeight: RuleDef = {
  id: "technical.payload.js-weight",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "JavaScript weight",
  weight: 2,
  impact: "moderate",
  signalFamily: "tech:payload-js",
  methodology: `${PAYLOAD_BASIS}JavaScript transfer size of the tested page: 350 KB or less scores 1, 1.2 MB or more scores 0, linear between. Unused JavaScript reported by Lighthouse is shown in the label for context and not scored separately. ${LAB_NOTE} The thresholds are a Kija heuristic informed by HTTP Archive medians.`,
  source: "Kija heuristic informed by Lighthouse: Reduce unused JavaScript and HTTP Archive Web Almanac (JavaScript)",
  needs: [EK.LAB_PERF],
  evaluate: (ctx) => {
    const lab = payloadLab(ctx);
    if (!lab) return buildUnavailable(NO_LAB);
    const recs = lab.recs.filter((r) => r.payload.transfer.jsBytes !== null);
    const bytes = medianOfValues(recs.map((r) => r.payload.transfer.jsBytes));
    if (bytes === null) return buildUnavailable("The lab tests did not report JavaScript size.");
    const unused = medianOfValues(recs.map((r) => r.payload.audits.unusedJsBytes));
    return buildScored({
      score: linear(bytes, 1_200_000, 350_000),
      measured: Math.round(bytes),
      label: `The tested page loads ${formatBytes(bytes)} of JavaScript on ${lab.device}${unused !== null ? `, of which about ${formatBytes(unused)} is unused on load` : ""}${medianNote(recs.length)}; 350 KB or less is scored as good.`,
      evidence: recs,
      urls: recs.filter((r) => (r.payload.transfer.jsBytes ?? 0) > 350_000).map((r) => r.payload.url),
      conditions: labConditions(recs),
    });
  },
  recommend: () => "Remove or defer JavaScript the page does not need at load: audit apps and plugins, drop unused libraries, load chat, review and tracking scripts after interaction, and split large bundles.",
};

const renderBlocking: RuleDef = {
  id: "technical.payload.render-blocking",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "Render-blocking resources",
  weight: 1.5,
  impact: "moderate",
  signalFamily: "tech:render-blocking",
  methodology: `${PAYLOAD_BASIS}Uses the time Lighthouse estimates could be saved by removing render-blocking stylesheets and scripts: 200 ms or less scores 1, 1500 ms or more scores 0, linear between. Crawled pages with 3 or more render-blocking scripts in the HTML are listed. ${LAB_NOTE}`,
  source: "Lighthouse: Eliminate render-blocking resources; web.dev: Render-blocking resources",
  needs: [EK.LAB_PERF, EK.PAGE],
  evaluate: (ctx) => {
    const lab = payloadLab(ctx);
    if (!lab) return buildUnavailable(NO_LAB);
    const recs = lab.recs.filter((r) => r.payload.audits.renderBlockingMs !== null);
    const ms = medianOfValues(recs.map((r) => r.payload.audits.renderBlockingMs));
    if (ms === null) return buildUnavailable("The lab tests did not report render-blocking time.");
    const heavy = ctx.bundle.pages().filter((p) => p.payload.tech.renderBlockingScripts >= 3);
    return buildScored({
      score: linear(ms, 1500, 200),
      measured: Math.round(ms),
      label: `Lighthouse estimates about ${formatMs(ms)} could be saved on ${lab.device} by not blocking rendering${medianNote(recs.length)}${heavy.length ? `; ${plural(heavy.length, "crawled page")} ${heavy.length === 1 ? "has" : "have"} 3 or more render-blocking scripts` : ""}.`,
      evidence: [...recs, ...heavy],
      urls: heavy.map((p) => p.payload.url),
      conditions: labConditions(recs),
    });
  },
  recommend: () => "Add defer or async to scripts that are not needed for first paint, inline the small critical CSS, and load the rest of the stylesheets without blocking rendering.",
};

const imageDelivery: RuleDef = {
  id: "technical.images.delivery",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "Image delivery (size, format and loading)",
  weight: 2,
  impact: "moderate",
  signalFamily: "tech:image-delivery",
  methodology: `${PAYLOAD_BASIS}Adds the savings Lighthouse estimates from resizing or compressing images, deferring offscreen images and serving modern formats (WebP or AVIF): 100 KB or less in total scores 1, 1 MB or more scores 0, linear between. Crawled pages with 5 or more images where fewer than 30% use a modern format are listed. ${LAB_NOTE}`,
  source: "Lighthouse: Properly size images, Defer offscreen images, Serve images in next-gen formats; web.dev: Optimize images",
  needs: [EK.LAB_PERF, EK.PAGE],
  evaluate: (ctx) => {
    const lab = payloadLab(ctx);
    if (!lab) return buildUnavailable(NO_LAB);
    const sums = lab.recs
      .map((r) => {
        const a = r.payload.audits;
        const parts = [a.unoptimisedImagesBytes, a.offscreenImagesBytes, a.nextGenFormatBytes];
        return parts.every((x) => x === null) ? null : parts.reduce<number>((s, x) => s + (x ?? 0), 0);
      })
      .filter((x): x is number => x !== null);
    const savings = medianOfValues(sums);
    if (savings === null) return buildUnavailable("The lab tests did not report image savings.");
    const a0 = lab.recs[0].payload.audits;
    const legacy = ctx.bundle.pages().filter((p) => p.payload.images.total >= 5 && p.payload.images.modernFormat / p.payload.images.total < 0.3);
    return buildScored({
      score: linear(savings, 1_000_000, 100_000),
      measured: Math.round(savings),
      label: `Lighthouse estimates about ${formatBytes(savings)} could be saved on ${lab.device} by resizing or compressing images, loading offscreen images later and using modern formats${medianNote(sums.length)}${a0.nextGenFormatBytes ? ` (modern formats alone: ${formatBytes(a0.nextGenFormatBytes)} on the first tested URL)` : ""}.`,
      evidence: [...lab.recs, ...legacy],
      urls: legacy.map((p) => p.payload.url),
      conditions: labConditions(lab.recs),
    });
  },
  recommend: () => "Serve images at the size they are displayed, convert them to WebP or AVIF with compression, add width and height attributes, and lazy load only images below the first screen.",
};

const fontLoading: RuleDef = {
  id: "technical.fonts.loading",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "Web font weight and loading",
  weight: 1,
  impact: "minor",
  signalFamily: "tech:fonts",
  methodology: `${PAYLOAD_BASIS}Font transfer size scores 1 at 100 KB or less and 0 at 400 KB or more, linear between. When fonts are used (more than 0 bytes) and a home page was crawled, 20% of the score depends on the home page preloading at least one font. Sites using only system fonts score 1. ${LAB_NOTE}`,
  source: "web.dev: Best practices for fonts; Lighthouse: Ensure text remains visible during webfont load",
  needs: [EK.LAB_PERF, EK.PAGE],
  evaluate: (ctx) => {
    const lab = payloadLab(ctx);
    if (!lab) return buildUnavailable(NO_LAB);
    const recs = lab.recs.filter((r) => r.payload.transfer.fontBytes !== null);
    const bytes = medianOfValues(recs.map((r) => r.payload.transfer.fontBytes));
    if (bytes === null) return buildUnavailable("The lab tests did not report font size.");
    const home = ctx.bundle.home();
    const preloaded = home ? home.payload.tech.preloadedFonts > 0 : null;
    const sizeScore = linear(bytes, 400_000, 100_000);
    const usesFonts = bytes > 0;
    // The score reads one device. If the other device did transfer fonts, say so rather than asserting a site-wide fact.
    const otherDevice: Device = lab.device === "mobile" ? "desktop" : "mobile";
    const otherBytes = Math.max(0, ...ctx.bundle.labPerf(otherDevice).map((r) => r.payload.transfer.fontBytes ?? 0));
    const otherFontNote = !usesFonts && otherBytes > 0 ? `; the ${otherDevice} test did transfer ${formatBytes(otherBytes)} of fonts` : "";
    const score = !usesFonts ? 1 : preloaded === null ? sizeScore : 0.8 * sizeScore + 0.2 * (preloaded ? 1 : 0);
    return buildScored({
      score,
      measured: Math.round(bytes),
      label: usesFonts
        ? `Fonts transfer ${formatBytes(bytes)} on ${lab.device}${medianNote(recs.length)}; ${preloaded === null ? "preloading could not be checked" : preloaded ? "the home page preloads a font" : "the home page does not preload any font"}.`
        : `No font files were transferred in the ${lab.device} test${otherFontNote}.`,
      evidence: home ? [...recs, home] : recs,
      urls: usesFonts && preloaded === false && home ? [home.payload.url] : [],
      conditions: labConditions(recs),
    });
  },
  recommend: () => "Limit the site to two or three font files in WOFF2, subset them to the characters needed, preload the main text font, and set font-display: swap so text stays visible while fonts load.",
};

const REAL_ENCODINGS = /gzip|br|zstd|deflate/i;

const compression: RuleDef = {
  id: "technical.delivery.compression",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "Text compression",
  weight: 1.5,
  impact: "moderate",
  signalFamily: "tech:compression",
  methodology: `${PAYLOAD_BASIS}Two measurements are averaged when available: the savings Lighthouse estimates from enabling text compression (10 KB or less scores 1, 300 KB or more scores 0), and the share of crawled pages whose HTML response was compressed with gzip, brotli, zstd or deflate (95% or more scores 1, 50% or less scores 0). Pages served without compression are listed.`,
  source: "Lighthouse: Enable text compression; web.dev: Use compression to reduce network payloads",
  needs: [EK.LAB_PERF, EK.PAGE],
  evaluate: (ctx) => {
    const parts: number[] = [];
    const notes: string[] = [];
    const evidence: Array<{ id: string; provenance: LabEv["provenance"] }> = [];
    const lab = payloadLab(ctx);
    let conditions: string | undefined;
    if (lab) {
      const recs = lab.recs.filter((r) => r.payload.audits.textCompressionBytes !== null);
      const bytes = medianOfValues(recs.map((r) => r.payload.audits.textCompressionBytes));
      if (bytes !== null) {
        parts.push(linear(bytes, 300_000, 10_000));
        notes.push(bytes > 10_000 ? `Lighthouse estimates ${formatBytes(bytes)} could be saved by compressing text` : "Lighthouse found no meaningful text compression savings");
        evidence.push(...recs);
        conditions = labConditions(recs);
      }
    }
    const pages = ctx.bundle.pages();
    const uncompressed: PageEv[] = pages.filter((p) => !REAL_ENCODINGS.test(p.payload.tech.responseHeaders.contentEncoding ?? ""));
    if (pages.length) {
      const compressedShare = 1 - uncompressed.length / pages.length;
      parts.push(linear(compressedShare, 0.5, 0.95));
      notes.push(`${pages.length - uncompressed.length} of ${plural(pages.length, "crawled page")} were served compressed`);
      evidence.push(...pages);
    }
    if (!parts.length) return buildUnavailable("Neither lab results nor crawled pages are available to check text compression.");
    return buildScored({
      score: parts.reduce((s, v) => s + v, 0) / parts.length,
      measured: roundTo(parts.reduce((s, v) => s + v, 0) / parts.length),
      label: `${notes.join("; ")}.`,
      evidence,
      urls: uncompressed.map((p) => p.payload.url),
      conditions,
    });
  },
  recommend: () => "Turn on brotli or gzip compression for HTML, CSS, JavaScript and JSON at the server, CDN or hosting panel, then recheck the response headers of the pages listed.",
};

const cachePolicy: RuleDef = {
  id: "technical.delivery.cache-policy",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "Browser caching of static files",
  weight: 1,
  impact: "minor",
  signalFamily: "tech:cache-policy",
  methodology: `${PAYLOAD_BASIS}Uses the bytes Lighthouse flags as served without an efficient cache policy: 100 KB or less scores 1, 1.5 MB or more scores 0, linear between. This affects repeat visits more than first visits. ${LAB_NOTE}`,
  source: "Lighthouse: Serve static assets with an efficient cache policy; web.dev: HTTP Cache",
  needs: [EK.LAB_PERF],
  evaluate: (ctx) => {
    const lab = payloadLab(ctx);
    if (!lab) return buildUnavailable(NO_LAB);
    const recs = lab.recs.filter((r) => r.payload.audits.cachePolicyBytes !== null);
    const bytes = medianOfValues(recs.map((r) => r.payload.audits.cachePolicyBytes));
    if (bytes === null) return buildUnavailable("The lab tests did not report cache policy savings.");
    return buildScored({
      score: linear(bytes, 1_500_000, 100_000),
      measured: Math.round(bytes),
      label: bytes < 1000 ? `No static files on ${lab.device} were flagged for a missing efficient cache policy${medianNote(recs.length)}.` : `About ${formatBytes(bytes)} of files on ${lab.device} lack an efficient cache policy${medianNote(recs.length)}; 100 KB or less is scored as good.`,
      evidence: recs,
      urls: recs.filter((r) => (r.payload.audits.cachePolicyBytes ?? 0) > 100_000).map((r) => r.payload.url),
      conditions: labConditions(recs),
    });
  },
  recommend: () => "Send Cache-Control headers with a long max-age (for example one year) on versioned images, fonts, CSS and JavaScript, and a short or revalidating policy on HTML.",
};

const thirdParty: RuleDef = {
  id: "technical.thirdparty.weight",
  version: 2,
  category: "technical",
  group: "readiness",
  title: "Third-party weight and number of hosts",
  weight: 1.5,
  impact: "moderate",
  signalFamily: "tech:third-party",
  methodology: `${PAYLOAD_BASIS}Combines third-party transfer size (60%: 200 KB or less scores 1, 900 KB or more scores 0) and the number of third-party hosts contacted (40%: 8 or fewer scores 1, 25 or more scores 0). The host count comes from the lab results, or from the crawled home page when the lab results list none. When only one of the two is known it is used alone. For a store on a hosted platform (for example Shopify, Wix or Squarespace) the hosts that platform itself serves the store from are set aside, in bytes and in the host count, because the owner did not add them and cannot remove them; the same is done for every platform listed, and the label says how much was set aside. This needs the lab's request log, so it is not applied without one. ${LAB_NOTE}`,
  source: "Kija heuristic informed by Lighthouse: Reduce the impact of third-party code",
  needs: [EK.LAB_PERF, EK.PAGE],
  evaluate: (ctx) => {
    const lab = payloadLab(ctx);
    if (!lab) return buildUnavailable(NO_LAB);
    // Hosts the platform itself serves the store from are not an add-on. Only set aside when the request log gave bytes by host.
    const platform = ctx.site.platform;
    const ownHost = (h: string) => isPlatformOwnedHost(platform, h);
    const canSplit = !!platform && lab.recs.every((r) => !!r.payload.transfer.thirdPartyByHost);
    const bytesOf = (r: (typeof lab.recs)[number]) => {
      const t = r.payload.transfer;
      if (t.thirdPartyBytes === null) return null;
      const own = canSplit ? Object.entries(t.thirdPartyByHost ?? {}).filter(([h]) => ownHost(h)).reduce((a, [, n]) => a + n, 0) : 0;
      return Math.max(0, t.thirdPartyBytes - own);
    };
    const ownBytes = canSplit ? medianOfValues(lab.recs.map((r) => (r.payload.transfer.thirdPartyBytes === null ? null : r.payload.transfer.thirdPartyBytes - (bytesOf(r) ?? 0)))) : null;
    const bytes = medianOfValues(lab.recs.map(bytesOf));
    const hostsOf = (r: (typeof lab.recs)[number]) => r.payload.transfer.thirdPartyHosts.filter((h) => !canSplit || !ownHost(h));
    const ownHosts = canSplit ? [...new Set(lab.recs.flatMap((r) => r.payload.transfer.thirdPartyHosts.filter(ownHost)))].sort() : [];
    const labHosts = medianOfValues(lab.recs.map((r) => hostsOf(r).length));
    const home = ctx.bundle.home();
    const hostCount = labHosts !== null && (labHosts > 0 || ownHosts.length > 0) ? labHosts : home ? home.payload.tech.thirdPartyHosts.filter((h) => !canSplit || !ownHost(h)).length : labHosts;
    const topAddOns = canSplit
      ? Object.entries(lab.recs[0].payload.transfer.thirdPartyByHost ?? {}).filter(([h]) => !ownHost(h)).slice(0, 3).map(([h]) => h)
      : [];
    if (bytes === null && hostCount === null) return buildUnavailable("The lab tests did not report third-party transfer or hosts.");
    const bytesScore = bytes === null ? null : linear(bytes, 900_000, 200_000);
    const hostScore = hostCount === null ? null : linear(hostCount, 25, 8);
    const score = bytesScore === null ? (hostScore as number) : hostScore === null ? bytesScore : 0.6 * bytesScore + 0.4 * hostScore;
    return buildScored({
      score,
      measured: bytes === null ? Math.round(hostCount as number) : Math.round(bytes),
      label: `${bytes !== null ? `Third-party code transfers ${formatBytes(bytes)} on ${lab.device}` : "Third-party transfer size is not reported"}${hostCount !== null ? `, from ${plural(Math.round(hostCount), "host")}` : ""}${topAddOns.length && bytes !== null && bytes > 0 ? `, mostly ${topAddOns.join(", ")}` : ""}${medianNote(lab.recs.length)}${ownHosts.length ? `; ${formatBytes(ownBytes ?? 0)} from ${plural(ownHosts.length, "host")} run by the ${platform} platform itself (${ownHosts.slice(0, 3).join(", ")}${ownHosts.length > 3 ? ", and others" : ""}) is not counted` : ""}.`,
      evidence: home && labHosts === 0 ? [...lab.recs, home] : lab.recs,
      urls: score < 0.95 && home ? [home.payload.url] : [],
      conditions: labConditions(lab.recs),
    });
  },
  recommend: (o) => {
    const host = "[a-z0-9-]+(?:\\.[a-z0-9-]+)+";
    const named = new RegExp(`, mostly (${host}(?:, ${host})*)`, "i").exec(o.measuredLabel)?.[1];
    return named
      ? `Review what loads from ${named}: remove what is no longer used, load the rest after interaction, and consolidate overlapping tools.`
      : "Review each third-party script (tag manager, chat, reviews, social, ad and analytics tags): remove those no longer used, load the rest after interaction, and consolidate overlapping tools.";
  },
};

const http2: RuleDef = {
  id: "technical.delivery.http2",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "HTTP/2 or later is used",
  weight: 0.75,
  impact: "minor",
  signalFamily: "tech:http2",
  methodology: `${PAYLOAD_BASIS}Each lab result reports whether the page's resources were served over HTTP/2 or later: yes scores 1, no scores 0.3. The rule score is the average over results that reported a value. HTTP/1.1 still works, so this is a minor delivery check.`,
  source: "Lighthouse: Use HTTP/2; web.dev: Performance benefits of HTTP/2",
  needs: [EK.LAB_PERF],
  evaluate: (ctx) => {
    const lab = payloadLab(ctx);
    if (!lab) return buildUnavailable(NO_LAB);
    const recs = lab.recs.filter((r) => r.payload.audits.usesHttp2 !== null);
    if (!recs.length) return buildUnavailable("The lab tests did not report the HTTP version.");
    const yes = recs.filter((r) => r.payload.audits.usesHttp2 === true).length;
    const score = (yes + 0.3 * (recs.length - yes)) / recs.length;
    return buildScored({
      score,
      measured: yes === recs.length,
      label: yes === recs.length ? "Resources are served over HTTP/2 or later." : `${recs.length - yes} of ${plural(recs.length, "tested URL")} loaded resources over HTTP/1.1.`,
      evidence: recs,
      urls: recs.filter((r) => r.payload.audits.usesHttp2 === false).map((r) => r.payload.url),
      conditions: labConditions(recs),
    });
  },
  recommend: () => "Enable HTTP/2 or HTTP/3 at the host, CDN or load balancer; most CDNs and current hosting plans provide it through a settings change.",
};

/* ============================ reliability ============================ */

const httpsEnforced: RuleDef = {
  id: "technical.https.enforced",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "HTTPS is enforced with a valid certificate",
  weight: 3,
  impact: "major",
  signalFamily: "tech:https",
  methodology:
    "Combines three checks and averages those that could be determined: http:// requests redirect to https:// (55%), the certificate is valid (30%), and the www and non-www versions resolve consistently (15%). An invalid certificate caps the score at 0.1, and a home page that ends on http:// caps it at 0.2.",
  source: "Google Search Central: Secure your site with HTTPS; web.dev: What is mixed content (HTTPS background)",
  needs: [EK.HTTPS, EK.PAGE],
  evaluate: (ctx) => {
    const evd = ctx.bundle.first(EK.HTTPS);
    if (!evd) return buildUnavailable("The HTTPS configuration was not checked for this site.");
    const h = evd.payload;
    const parts: Array<{ w: number; v: number }> = [];
    if (h.httpRedirectsToHttps !== null) parts.push({ w: 0.55, v: h.httpRedirectsToHttps ? 1 : 0 });
    if (h.certificateValid !== null) parts.push({ w: 0.3, v: h.certificateValid ? 1 : 0 });
    if (h.wwwCanonicalisation !== "unknown") parts.push({ w: 0.15, v: h.wwwCanonicalisation === "consistent" ? 1 : 0 });
    if (!parts.length) return buildUnavailable("The HTTPS redirect, certificate and www handling could not be determined.");
    let score = parts.reduce((s, p) => s + p.w * p.v, 0) / parts.reduce((s, p) => s + p.w, 0);
    const insecure = ctx.bundle.pages().filter((p) => p.payload.finalUrl.toLowerCase().startsWith("http://"));
    if (h.certificateValid === false) score = Math.min(score, 0.1);
    const home = ctx.bundle.home();
    if (home && home.payload.finalUrl.toLowerCase().startsWith("http://")) score = Math.min(score, 0.2);
    const issues: string[] = [];
    if (h.httpRedirectsToHttps === false) issues.push("http:// requests are not redirected to https://");
    if (h.certificateValid === false) issues.push("the certificate is not valid");
    if (h.wwwCanonicalisation === "split") issues.push("www and non-www versions both respond separately");
    if (insecure.length) issues.push(`${plural(insecure.length, "crawled page")} ended on http://`);
    return buildScored({
      score,
      measured: roundTo(score),
      label: issues.length ? `HTTPS problems: ${issues.join("; ")}.` : "http:// redirects to https://, the certificate is valid and the www handling is consistent.",
      evidence: [evd, ...insecure],
      urls: insecure.map((p) => p.payload.url),
    });
  },
  recommend: () => "Redirect all http:// URLs to their https:// equivalents with a single 301, install a valid certificate that covers the www and non-www names, and pick one canonical host name.",
};

const mixedContent: RuleDef = {
  id: "technical.https.mixed-content",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "No mixed content on secure pages",
  weight: 2,
  impact: "moderate",
  signalFamily: "tech:mixed-content",
  methodology:
    "Counts crawled pages that load images, scripts or other resources over http:// while the page itself is https. The score is 1 with none; each affected page share costs three times its size (1 page in 20 costs 0.15), reaching 0 when a third of pages are affected. Any mixed content caps the score at 0.9 because browsers may block or warn on those resources.",
  source: "web.dev: What is mixed content?; MDN: Mixed content",
  needs: [EK.HTTPS, EK.PAGE],
  evaluate: (ctx) => {
    const evd = ctx.bundle.first(EK.HTTPS);
    if (!evd) return buildUnavailable("The HTTPS configuration was not checked for this site.");
    const affected = evd.payload.mixedContentPages;
    const total = Math.max(ctx.bundle.pages().length, affected.length, 1);
    const shareAffected = affected.length / total;
    const score = affected.length === 0 ? 1 : Math.min(0.9, Math.max(0, 1 - shareAffected * 3));
    return buildScored({
      score,
      measured: affected.length,
      label: affected.length ? `${plural(affected.length, "crawled page")} load resources over http:// on a secure page.` : "No crawled page loads resources over http:// on a secure page.",
      evidence: [evd],
      urls: affected,
    });
  },
  recommend: () => "Change the http:// image, script and stylesheet addresses on the listed pages to https:// (often hard-coded in theme files, old posts or embedded widgets) and re-crawl to confirm.",
};

const hsts: RuleDef = {
  id: "technical.https.hsts",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "HSTS header is set",
  weight: 0.5,
  impact: "minor",
  signalFamily: "tech:hsts",
  methodology:
    "Checks whether the site sends a Strict-Transport-Security header. Present scores 1, absent 0. This is a minor hardening check; the security headers rule under Authority and trust deliberately leaves HSTS out so it is counted once.",
  source: "RFC 6797: HTTP Strict Transport Security; MDN: Strict-Transport-Security",
  needs: [EK.HTTPS],
  evaluate: (ctx) => {
    const evd = ctx.bundle.first(EK.HTTPS);
    if (!evd) return buildUnavailable("The HTTPS configuration was not checked for this site.");
    const on = evd.payload.hstsHeader;
    return buildScored({ score: on ? 1 : 0, measured: on, label: on ? "The site sends a Strict-Transport-Security header." : "The site does not send a Strict-Transport-Security header.", evidence: [evd] });
  },
  recommend: () => "Add a Strict-Transport-Security header (for example max-age=31536000) once every page and subdomain works over https.",
};

const brokenLinks: RuleDef = {
  id: "technical.links.broken",
  version: 2,
  category: "technical",
  group: "readiness",
  title: "Internal links are not broken",
  weight: 2,
  impact: "moderate",
  signalFamily: "tech:broken-links",
  methodology:
    "A capped sample of internal links was requested (HEAD with a GET fallback). A link answering 4xx or 5xx counts as broken; a link that failed without a status (timeout or connection error) counts as half. The score is 1 with none and falls linearly to 0 when 10% or more of the checked links are broken. The broken target URLs are listed.",
  source: "Google Search Central: Link best practices for Google (links should be crawlable and working); Kija heuristic thresholds",
  needs: [EK.LINK_CHECK],
  evaluate: (ctx) => {
    const evd = ctx.bundle.first(EK.LINK_CHECK);
    if (!evd) return buildUnavailable("Internal links were not checked for this site.");
    const lc = evd.payload;
    // The CDN's own plumbing (for example the email-protection stub under /cdn-cgi/) is not a page of the site.
    const isPlumbing = (href: string) => {
      try {
        return /^\/cdn-cgi\//i.test(new URL(href).pathname);
      } catch {
        return false;
      }
    };
    const broken = lc.broken.filter((b) => !isPlumbing(b.href));
    const checked = lc.checked - (lc.broken.length - broken.length);
    if (checked <= 0) return buildUnavailable("No internal links were checked, so broken links could not be measured.");
    const weight = broken.reduce((s, b) => s + (b.status === null ? 0.5 : 1), 0);
    const shareBroken = weight / checked;
    const fromPages = new Set(broken.map((b) => b.from));
    return buildScored({
      score: linear(shareBroken, 0.1, 0),
      measured: broken.length,
      label: broken.length ? `${broken.length} of ${plural(checked, "internal link")} checked are broken, found on ${plural(fromPages.size, "page")}.` : `None of the ${plural(checked, "internal link")} checked are broken.`,
      evidence: [evd],
      urls: broken.map((b) => b.href),
    });
  },
  recommend: () => "Fix or remove the broken links listed (update the link to the new address, add a 301 redirect from the old URL, or delete the link), starting with those in the main navigation and footer.",
};

const redirectChains: RuleDef = {
  id: "technical.redirects.chains",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "Redirects are direct, without chains or loops",
  weight: 1.5,
  impact: "moderate",
  signalFamily: "tech:redirects",
  methodology:
    "Reads the redirect chains found while crawling. Each redirect loop costs 0.35, a chain of 4 or more hops 0.2, a chain of 3 hops 0.1 and a chain of 2 hops 0.05; each internal link that uses a temporary (302 or 307) redirect costs 0.02 up to 0.2. The score is 1 minus these costs, never below 0. A single redirect is fine and costs nothing.",
  source: "Google Search Central: Redirects and Google Search; Kija heuristic costs",
  needs: [EK.REDIRECTS],
  evaluate: (ctx) => {
    const evd = ctx.bundle.first(EK.REDIRECTS);
    if (!evd) return buildUnavailable("Redirects were not checked for this site.");
    const r = evd.payload;
    const cost = (c: (typeof r.chains)[number]) => (c.loop ? 0.35 : c.hops.length >= 4 ? 0.2 : c.hops.length === 3 ? 0.1 : c.hops.length === 2 ? 0.05 : 0);
    const bad = r.chains.filter((c) => cost(c) > 0);
    const penalty = Math.min(1, bad.reduce((s, c) => s + cost(c), 0)) + Math.min(0.2, 0.02 * r.tempRedirectsInternal);
    const loops = r.chains.filter((c) => c.loop).length;
    const parts: string[] = [];
    if (loops) parts.push(plural(loops, "redirect loop"));
    if (bad.length - loops) parts.push(`${plural(bad.length - loops, "redirect chain")} of 2 or more hops (longest ${r.longest})`);
    if (r.tempRedirectsInternal) parts.push(`${plural(r.tempRedirectsInternal, "internal link")} using a temporary redirect`);
    return buildScored({
      score: 1 - penalty,
      measured: bad.length,
      label: parts.length ? `Redirect problems: ${parts.join("; ")}.` : `No redirect chains or loops were found among ${plural(r.chains.length, "redirect")}.`,
      evidence: [evd],
      urls: bad.map((c) => c.from),
    });
  },
  recommend: () => "Point each internal link and old URL straight at the final address with a single 301 redirect, break any loops, and use 301 instead of 302 for permanent moves.",
};

const viewport: RuleDef = {
  id: "technical.mobile.viewport",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "Pages declare a mobile viewport",
  weight: 2,
  impact: "major",
  signalFamily: "tech:viewport",
  methodology:
    "Checks that each crawled page includes a viewport meta tag, which lets the page scale to a phone screen. The score is the share of crawled pages that have one. This is the basic mobile usability check; it does not test tap target size or text legibility.",
  source: "Lighthouse: Has a <meta name=\"viewport\"> tag with width or initial-scale; web.dev: Responsive web design basics",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "all");
    if (!set.ok) return set.outcome;
    const agg = aggregatePageScores(set.pages, (p) => (p.hasViewportMeta ? 1 : 0), 1);
    if (!agg) return buildUnavailable("No pages could be checked for a viewport tag.");
    return buildScored({
      score: agg.mean,
      measured: roundTo(agg.mean),
      label: agg.failing.length ? `${agg.failing.length} of ${plural(agg.items.length, "crawled page")} have no viewport meta tag.` : `All ${plural(agg.items.length, "crawled page")} declare a viewport.`,
      evidence: agg.items.map((i) => i.ev),
      urls: agg.urls,
    });
  },
  recommend: () => "Add <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"> to the head of the affected templates.",
};

const lazyHero: RuleDef = {
  id: "technical.mobile.lazy-hero",
  version: 2,
  category: "technical",
  group: "readiness",
  title: "Above-the-fold images are not lazy loaded",
  weight: 1.5,
  impact: "moderate",
  signalFamily: "tech:lazy-hero",
  methodology:
    "Counts lazy loaded images among the first two content images in page order (logos, icons, data URIs and images in the header, navigation or footer are skipped), on crawled pages that have images. Page order is only a stand-in for what is in the first screen, so this is a rough check and its confidence is capped; the Lighthouse test names the real largest image where one was run. Lazy loading the main image delays Largest Contentful Paint. A page with none scores 1, one scores 0.4 and two or more score 0. The rule score is the average over pages with images.",
  source: "web.dev: Optimize Largest Contentful Paint (do not lazy load the LCP image); web.dev: Browser-level image lazy-loading",
  needs: [EK.PAGE],
  evaluate: (ctx) => {
    const set = pageSetFor(ctx, "all");
    if (!set.ok) return set.outcome;
    const agg = aggregatePageScores(set.pages, (p) => (p.images.total > 0 ? (p.images.aboveFoldLazy === 0 ? 1 : p.images.aboveFoldLazy === 1 ? 0.4 : 0) : null), 1);
    if (!agg) return buildNotApplicable("No crawled page contains images.");
    return buildScored({
      score: agg.mean,
      measured: agg.failing.length,
      label: agg.failing.length ? `${agg.failing.length} of ${plural(agg.items.length, "page")} with images lazy load at least one of the first content images.` : `None of the first content images is lazy loaded across ${plural(agg.items.length, "page")} with images.`,
      evidence: agg.items.map((i) => i.ev),
      urls: agg.urls,
      confidenceCap: 0.6,
    });
  },
  recommend: () => "Remove loading=lazy from the hero and other first-screen images on the listed pages, and add fetchpriority=high to the main one; keep lazy loading for images further down.",
};

const A11Y_POINTS = { critical: 4, serious: 2, moderate: 1, minor: 0.25 } as const;
const A11Y_NOTE = "Automated testing finds only a subset of accessibility issues and is not proof of WCAG conformance.";

const automatedA11y: RuleDef = {
  id: "technical.a11y.automated",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "Automated accessibility checks (axe-core)",
  weight: 2,
  impact: "moderate",
  signalFamily: "tech:a11y",
  methodology: `Reads axe-core results for the tested pages. Each violated rule adds points by impact: critical 4, serious 2, moderate 1, minor or unrated 0.25. A result scores 1 at 0 points and falls linearly to 0 at 20 points; the rule score is the average over results. ${A11Y_NOTE} A good score here does not mean the site is accessible or compliant, and a poor one is a prompt to investigate. Manual keyboard and screen reader testing is still needed. Accessibility is scored only in this rule.`,
  source: "axe-core rule documentation (Deque); W3C WCAG 2.2 for the success criteria the rules map to",
  needs: [EK.A11Y],
  evaluate: (ctx) => {
    const recs = ctx.bundle.all(EK.A11Y);
    if (!recs.length) return buildUnavailable("No automated accessibility results are available for this site.");
    const points = (r: (typeof recs)[number]) => r.payload.violations.reduce((s, v) => s + (v.impact ? A11Y_POINTS[v.impact] : 0.25), 0);
    const scores = recs.map((r) => linear(points(r), 20, 0));
    // The same page is usually scanned at two viewports and finds the same rules twice. The label counts each
    // rule once per page, at the worst impact seen, and says how many pages were scanned, not how many scans.
    const worst = new Map<string, "critical" | "serious" | "moderate" | "minor">();
    const RANK = { minor: 0, moderate: 1, serious: 2, critical: 3 } as const;
    for (const r of recs) {
      for (const v of r.payload.violations) {
        const impact = v.impact ?? "minor";
        const key = `${r.payload.url}|${v.id}`;
        const seen = worst.get(key);
        if (!seen || RANK[impact] > RANK[seen]) worst.set(key, impact);
      }
    }
    const count = (impact: "critical" | "serious" | "moderate" | "minor") => [...worst.values()].filter((i) => i === impact).length;
    // The rules that were violated, worst first, so the advice can name what was found rather than what is common.
    const ruleImpact = new Map<string, "critical" | "serious" | "moderate" | "minor">();
    for (const [key, impact] of worst) {
      const id = key.slice(key.indexOf("|") + 1);
      const seen = ruleImpact.get(id);
      if (!seen || RANK[impact] > RANK[seen]) ruleImpact.set(id, impact);
    }
    const ruleIds = [...ruleImpact].sort((a, b) => RANK[b[1]] - RANK[a[1]] || (a[0] < b[0] ? -1 : 1)).map(([id]) => id).slice(0, 6);
    const severe = recs.filter((r) => r.payload.violations.some((v) => v.impact === "critical" || v.impact === "serious"));
    const devices = uniqueSorted(recs.map((r) => r.payload.device)).join("+");
    const versions = uniqueSorted(recs.map((r) => r.payload.engineVersion)).join("+");
    const pageCount = uniqueSorted(recs.map((r) => r.payload.url)).length;
    return buildScored({
      score: scores.reduce((s, v) => s + v, 0) / scores.length,
      measured: count("critical") + count("serious"),
      label: `axe-core found ${count("critical")} critical, ${count("serious")} serious, ${count("moderate")} moderate and ${count("minor")} minor rule violations on ${plural(pageCount, "tested page")}${recs.length > pageCount ? `, scanned at ${uniqueSorted(recs.map((r) => r.payload.device)).join(" and ")} sizes` : ""}${ruleIds.length ? `, including ${ruleIds.join(", ")}` : ""}. ${A11Y_NOTE}`,
      evidence: recs,
      urls: severe.map((r) => r.payload.url),
      conditions: `axe-core ${versions}|${devices}`,
    });
  },
  recommend: (o) => {
    const named = /, including ([a-z0-9-]+(?:, [a-z0-9-]+)*)\./.exec(o.measuredLabel)?.[1];
    const what = named ? `the rules that were violated (${named})` : "the critical and serious findings";
    return `Fix ${what} first, then do a manual keyboard and screen reader pass, since automated testing is not proof of WCAG conformance.`;
  },
};

const renderParity: RuleDef = {
  id: "technical.render.parity",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "Content is present before JavaScript runs",
  weight: 1.5,
  impact: "moderate",
  signalFamily: "tech:render-parity",
  methodology:
    "Compares each tested page's initial HTML with the page after JavaScript runs. The share of words that only appear after JavaScript scores 1 at 10% or less and 0 at 60% or more, linear between. Then 0.1 is deducted if JavaScript changes the canonical, and 0.05 each if it changes the title, the meta description or adds structured data. The rule score is the average over tested pages. Google can render JavaScript, but rendering is deferred and some other crawlers and tools do not run it, so content that depends on it is less reliably seen.",
  source: "Google Search Central: Understand JavaScript SEO basics; Kija heuristic thresholds",
  needs: [EK.RENDER_PARITY],
  evaluate: (ctx) => {
    const recs = ctx.bundle.all(EK.RENDER_PARITY);
    if (!recs.length) return buildUnavailable("Rendered and initial page content were not compared for this site.");
    const scoreOf = (r: (typeof recs)[number]) => {
      const p = r.payload;
      let s = linear(p.contentOnlyAfterJs, 0.6, 0.1);
      if (p.canonicalChangedByJs) s -= 0.1;
      if (p.titleChangedByJs) s -= 0.05;
      if (p.metaChangedByJs) s -= 0.05;
      if (p.structuredDataAddedByJs) s -= 0.05;
      return Math.max(0, s);
    };
    const scores = recs.map(scoreOf);
    const mean = scores.reduce((s, v) => s + v, 0) / scores.length;
    const avgShare = recs.reduce((s, r) => s + r.payload.contentOnlyAfterJs, 0) / recs.length;
    const heavy = recs.filter((r) => r.payload.contentOnlyAfterJs > 0.3);
    return buildScored({
      score: mean,
      measured: roundTo(avgShare),
      label: `On average ${pct(avgShare)} of page text only appears after JavaScript runs, across ${plural(recs.length, "tested page")}${heavy.length ? `; ${heavy.length} ${heavy.length === 1 ? "has" : "have"} more than 30%` : ""}.`,
      evidence: recs,
      urls: heavy.map((r) => r.payload.url),
      conditions: `render-parity|${uniqueSorted(recs.map((r) => r.payload.device)).join("+")}`,
    });
  },
  recommend: () => "Serve the main content, headings, links and structured data in the initial HTML (server-side rendering or pre-rendering) for the listed pages instead of building them in the browser.",
};

const crawlAccess: RuleDef = {
  id: "technical.crawl.access",
  version: 1,
  category: "technical",
  group: "readiness",
  title: "Pages can be fetched without errors",
  weight: 2,
  impact: "moderate",
  signalFamily: "tech:crawl-access",
  methodology:
    "Scores fetch reliability from the crawl: the share of attempted pages that returned a server error or failed (crawl errors, or pages answering 5xx). 2% or less scores 1 and 30% or more scores 0, linear between. Pages that the site's bot protection refused (403 or 429), URLs that robots.txt disallows for our crawler, and a crawl cut short by its page limit are recorded as measurement limitations in the label and are never scored as defects of the site. When no page could be fetched because of such a block, the rule is unavailable.",
  source: "RFC 9309: Robots Exclusion Protocol; Kija heuristic thresholds",
  needs: [EK.CRAWL_SUMMARY, EK.ROBOTS, EK.PAGE],
  evaluate: (ctx) => {
    const cs = ctx.bundle.first(EK.CRAWL_SUMMARY);
    if (!cs) return buildUnavailable("The crawl summary is not available for this site.");
    const s = cs.payload;
    const robots = ctx.bundle.first(EK.ROBOTS);
    const blocked = s.blockedBySite.length;
    if (s.pagesFetched === 0) {
      if (blocked > 0) return buildUnavailable(`The site's bot protection refused our crawler (${plural(blocked, "page")}, HTTP 403 or 429), so crawlability could not be measured. This is recorded as a measurement limitation, not a defect of the site.`);
      if (robots?.payload.blocksOurBot) return buildUnavailable("robots.txt disallows our crawler, so crawlability could not be measured. This is recorded as a measurement limitation, not a defect of the site.");
      return buildUnavailable("The crawl fetched no pages, so crawl reliability could not be measured.");
    }
    const serverErrors = ctx.bundle.all(EK.PAGE).filter((p) => p.payload.status >= 500);
    const errors = Math.max(s.errors, serverErrors.length);
    const errorShare = errors / (s.pagesFetched + errors);
    const limits: string[] = [];
    if (blocked) limits.push(`${plural(blocked, "page")} refused our crawler (403 or 429), recorded as a limitation and not scored`);
    if (s.skippedByRobots) limits.push(`${plural(s.skippedByRobots, "URL")} skipped because robots.txt disallows them, not scored`);
    if (s.truncated) limits.push(`the crawl stopped at its limit of ${s.limits.maxPages} pages`);
    return buildScored({
      score: linear(errorShare, 0.3, 0.02),
      measured: errors,
      label: `${plural(s.pagesFetched, "page")} fetched and ${plural(errors, "error")}${limits.length ? `. Limitations: ${limits.join("; ")}` : ""}.`,
      evidence: [cs, ...serverErrors],
      urls: serverErrors.map((p) => p.payload.url),
    });
  },
  recommend: () => "Check the server logs for the URLs that returned errors or timed out, fix or redirect them, and make sure the host can handle normal crawler traffic without 5xx responses.",
};

export const TECHNICAL_RULES: RuleDef[] = [
  ...LAB_RULES,
  ...FIELD_RULES,
  totalWeight,
  jsWeight,
  renderBlocking,
  imageDelivery,
  fontLoading,
  compression,
  cachePolicy,
  thirdParty,
  http2,
  httpsEnforced,
  mixedContent,
  hsts,
  brokenLinks,
  redirectChains,
  viewport,
  lazyHero,
  automatedA11y,
  renderParity,
  crawlAccess,
];
