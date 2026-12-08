import { describe, expect, it } from "vitest";
import desktopFixture from "./fixtures/providers/google/lhr-desktop.json";
import mobileFixture from "./fixtures/providers/google/lhr-mobile.json";
import type { LabPerf } from "@/engine/core/evidence-kinds";
import { describeThrottling, mapLighthouseResult, median, medianLabPerf } from "@/engine/providers/lighthouse-map";

/**
 * The fixtures are real Lighthouse 13.7.0 results, trimmed, from a local page with deliberate
 * problems (render-blocking files, oversized images, no cache headers, no compression, unused
 * code, a simulated third party). The classic-audit tests use hand-built results because
 * Lighthouse 13 no longer produces those audit ids; PageSpeed Insights can still return them.
 */

type Json = Record<string, unknown>;
type Lhr = { audits: Record<string, Json>; categories: Record<string, Json>; entities?: Json[]; configSettings: Json } & Json;
const clone = (v: unknown): Lhr => structuredClone(v) as Lhr;
const mobile = () => clone(mobileFixture);
const desktop = () => clone(desktopFixture);
const URL_UNDER_TEST = "http://127.0.0.1:4000/";
const map = (lhr: unknown, device: "mobile" | "desktop" = "mobile") => mapLighthouseResult(lhr, { device, runs: 1, url: URL_UNDER_TEST });
const num = (v: unknown) => v as number;

describe("mapLighthouseResult on a real Lighthouse 13.7 result", () => {
  it("maps scores x100 and the lab metrics", () => {
    const lab = map(mobile());
    expect(lab).toMatchObject({ url: URL_UNDER_TEST, device: "mobile", source: "lighthouse-local", lighthouseVersion: "13.7.0", runs: 1, aggregate: "single" });
    expect(lab.scores).toEqual({ performance: Math.round(num(mobileFixture.categories.performance.score) * 100), accessibility: 100, bestPractices: 77, seo: 100 });
    const a = mobileFixture.audits;
    expect(lab.metrics.fcpMs).toBe(Math.round(a["first-contentful-paint"].numericValue));
    expect(lab.metrics.lcpMs).toBe(Math.round(a["largest-contentful-paint"].numericValue));
    expect(lab.metrics.tbtMs).toBe(Math.round(a["total-blocking-time"].numericValue));
    expect(lab.metrics.speedIndexMs).toBe(Math.round(a["speed-index"].numericValue));
    expect(lab.metrics.cls).toBe(a["cumulative-layout-shift"].numericValue);
    expect(lab.metrics.ttfbMs).toBe(Math.round(num((a.metrics.details.items[0] as Json).timeToFirstByte)));
    expect(lab.metrics.inpMs).toBeNull(); // INP is not measurable in a navigation run
  });

  it("states exactly what ran, including the bot user agent", () => {
    const lab = map(mobile());
    expect(lab.conditions).toEqual({
      formFactor: "mobile",
      throttling: "simulated slow 4G, 4x CPU slowdown",
      cpuSlowdown: 4,
      network: "150 ms RTT, 1638 Kbps throughput",
      userAgent: expect.stringContaining("KijaSignalTestBot/1.0"),
    });
    const d = map(desktop(), "desktop");
    expect(d.conditions).toMatchObject({ formFactor: "desktop", throttling: "simulated dense 4G, no CPU slowdown", cpuSlowdown: 1, network: "40 ms RTT, 10240 Kbps throughput" });
    expect(d.conditions.throttling).not.toBe(lab.conditions.throttling);
  });

  it("maps transfer sizes from the resource summary, including third parties", () => {
    const lab = map(mobile());
    const items = mobileFixture.audits["resource-summary"].details.items;
    const size = (type: string) => items.find((i) => i.resourceType === type)?.transferSize;
    expect(lab.transfer).toEqual({
      totalBytes: size("total"),
      jsBytes: size("script"),
      cssBytes: size("stylesheet"),
      imageBytes: size("image"),
      fontBytes: 0,
      requests: items.find((i) => i.resourceType === "total")?.requestCount,
      thirdPartyBytes: size("third-party"),
      thirdPartyHosts: ["cdn.example.test"],
      // Rebuilt from the request log of the real result; it agrees with the summary's third-party row.
      thirdPartyByHost: { "cdn.example.test": size("third-party") },
    });
    expect(num(lab.transfer.thirdPartyBytes)).toBeGreaterThan(0);
  });

  it("maps the insight audits that replaced the classic ones", () => {
    const lab = map(mobile());
    const a = mobileFixture.audits;
    expect(lab.audits.renderBlockingMs).toBe(Math.round(a["render-blocking-insight"].numericValue));
    expect(lab.audits.cachePolicyBytes).toBe(a["cache-insight"].numericValue);
    expect(lab.audits.domSize).toBe(a["dom-size-insight"].numericValue);
    expect(lab.audits.textCompressionBytes).toBe(a["document-latency-insight"].details.debugData.wastedBytes);
    expect(lab.audits.unusedJsBytes).toBe(a["unused-javascript"].details.overallSavingsBytes);
    expect(lab.audits.unusedCssBytes).toBe(a["unused-css-rules"].details.overallSavingsBytes);
    expect(lab.audits.mainThreadMs).toBe(Math.round(a["mainthread-work-breakdown"].numericValue));
    expect(num(lab.audits.unoptimisedImagesBytes)).toBeGreaterThan(0);
    expect(lab.audits.nextGenFormatBytes).toBe(0);
    expect(lab.audits.offscreenImagesBytes).toBeNull(); // Lighthouse 13 has no audit for it: null, not 0
    expect(lab.audits.usesHttp2).toBe(false); // the local test server speaks HTTP/1.1
  });

  it("counts layout shift culprits from the layout-shifts audit", () => {
    expect(map(desktop(), "desktop").audits.layoutShiftCulprits).toBe(1);
    expect(map(desktop(), "desktop").metrics.cls).toBeGreaterThan(0);
    expect(map(mobile()).audits.layoutShiftCulprits).toBe(0);
  });

  it("describes the LCP element", () => {
    expect(map(mobile()).lcpElement).toEqual({ selector: "body > main > p", kind: "text" });
  });

  it("lists the top opportunities, biggest first, with savings", () => {
    const lab = map(mobile());
    const ids = lab.opportunities.map((o) => o.id);
    expect(ids).toContain("render-blocking-insight");
    expect(ids).toContain("unused-javascript");
    expect(ids).toContain("cache-insight");
    expect(lab.opportunities.length).toBeLessThanOrEqual(8);
    const ms = lab.opportunities.map((o) => o.savingsMs ?? 0);
    expect(ms).toEqual([...ms].sort((x, y) => y - x));
    for (const o of lab.opportunities) {
      expect(o.title.length).toBeGreaterThan(0);
      expect((o.savingsMs ?? 0) >= 1 || (o.savingsBytes ?? 0) >= 1).toBe(true);
    }
    // an audit that passed is not an opportunity
    expect(ids).not.toContain("font-display-insight");
    expect(ids).not.toContain("dom-size-insight");
  });

  it("does not modify the input", () => {
    const input = mobile();
    const before = JSON.stringify(input);
    map(input);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe("mapLighthouseResult tolerates missing data", () => {
  it("returns null, never 0, for everything when the result is empty", () => {
    for (const empty of [{}, null, undefined, "nonsense", 42, []]) {
      const lab = map(empty);
      expect(lab.scores).toEqual({ performance: null, accessibility: null, bestPractices: null, seo: null });
      expect(lab.metrics).toEqual({ fcpMs: null, lcpMs: null, tbtMs: null, cls: null, speedIndexMs: null, ttfbMs: null, inpMs: null });
      expect(lab.transfer).toEqual({ totalBytes: null, jsBytes: null, cssBytes: null, imageBytes: null, fontBytes: null, requests: null, thirdPartyBytes: null, thirdPartyHosts: [] });
      expect(Object.values(lab.audits).every((v) => v === null)).toBe(true);
      expect(lab.opportunities).toEqual([]);
      expect(lab.lcpElement).toBeUndefined();
      expect(lab.lighthouseVersion).toBe("unknown");
      expect(lab.conditions.formFactor).toBe("mobile");
    }
  });

  it("nulls exactly the field whose audit is missing", () => {
    const lhr = mobile();
    delete lhr.audits["render-blocking-insight"];
    delete lhr.audits["largest-contentful-paint"];
    delete lhr.audits["cache-insight"];
    const lab = map(lhr);
    expect(lab.audits.renderBlockingMs).toBeNull();
    expect(lab.metrics.lcpMs).toBeNull();
    expect(lab.audits.cachePolicyBytes).toBeNull();
    expect(lab.metrics.fcpMs).not.toBeNull();
    expect(lab.audits.domSize).not.toBeNull();
  });

  it("treats errored and manual audits as no data", () => {
    const lhr = mobile();
    lhr.audits["first-contentful-paint"] = { id: "first-contentful-paint", score: null, scoreDisplayMode: "error", errorMessage: "NO_FCP" };
    lhr.audits["total-blocking-time"] = { id: "total-blocking-time", scoreDisplayMode: "manual" };
    const lab = map(lhr);
    expect(lab.metrics.fcpMs).toBeNull();
    expect(lab.metrics.tbtMs).toBeNull();
  });

  it("does not fabricate transfer numbers when only the request log exists", () => {
    const lhr = mobile();
    delete lhr.audits["resource-summary"];
    const lab = map(lhr);
    expect(lab.transfer.jsBytes).toBeGreaterThan(0); // rebuilt from network-requests
    expect(lab.transfer.requests).toBe(mobileFixture.audits["network-requests"].details.items.length);
    delete lhr.audits["network-requests"];
    const bare = map(lhr);
    expect(bare.transfer.jsBytes).toBeNull();
    expect(bare.transfer.requests).toBeNull();
  });

  it("does not turn an unreadable throttling setting into a made-up label", () => {
    const lhr = mobile();
    delete lhr.configSettings.throttling;
    expect(map(lhr).conditions.throttling).toBe("simulated network throttling not reported, CPU slowdown not reported");
  });

  it("takes the form factor Lighthouse reports so a mismatch can be detected", () => {
    expect(map(desktop(), "mobile").conditions.formFactor).toBe("desktop");
    expect(map(desktop(), "mobile").device).toBe("mobile");
  });
});

describe("mapLighthouseResult falls back to classic audits (older Lighthouse, as PageSpeed Insights may return)", () => {
  const classic = (): Lhr => ({
    lighthouseVersion: "12.6.0",
    configSettings: { formFactor: "mobile", throttlingMethod: "simulate", throttling: { rttMs: 150, throughputKbps: 1638.4, cpuSlowdownMultiplier: 4 }, emulatedUserAgent: "UA" },
    categories: { performance: { score: 0.5 } },
    entities: [
      { name: "shop.test", origins: ["https://shop.test"], isFirstParty: true },
      { name: "Google Tag Manager", origins: ["https://www.googletagmanager.com"] },
      { name: "Facebook", origins: ["https://connect.facebook.net", "https://www.facebook.com"] },
    ],
    audits: {
      "render-blocking-resources": { score: 0.2, scoreDisplayMode: "metricSavings", numericValue: 800, numericUnit: "millisecond", details: { type: "opportunity", items: [], overallSavingsMs: 812 } },
      "unused-javascript": { score: 0.1, details: { type: "opportunity", items: [], overallSavingsBytes: 50_000, overallSavingsMs: 300 } },
      "uses-optimized-images": { score: 0.3, details: { type: "opportunity", items: [], overallSavingsBytes: 12_345, overallSavingsMs: 100 } },
      "modern-image-formats": { score: 0.3, details: { type: "opportunity", items: [{ wastedBytes: 20_000 }, { wastedBytes: 5_000 }], overallSavingsBytes: 25_000, overallSavingsMs: 200 } },
      "offscreen-images": { score: 0.4, details: { type: "opportunity", items: [], overallSavingsBytes: 70_000, overallSavingsMs: 400 } },
      "uses-text-compression": { score: 0.5, details: { type: "opportunity", items: [], overallSavingsBytes: 33_333, overallSavingsMs: 150 } },
      "uses-long-cache-ttl": { score: 0.6, numericValue: 99_000, details: { type: "table", items: [] } },
      "dom-size": { score: 0.9, numericValue: 1_234 },
      "uses-http2": { score: 0, details: { type: "opportunity", items: [{ url: "https://shop.test/a.js" }] } },
      "layout-shift-elements": { score: 0.5, details: { type: "table", items: [{ node: {} }, { node: {} }, { node: {} }] } },
      "largest-contentful-paint-element": { details: { type: "list", items: [{ type: "table", items: [{ node: { type: "node", selector: "main > img.hero", snippet: '<img class="hero" src="https://shop.test/hero.jpg" alt="">' } }] }] } },
      "third-party-summary": { details: { type: "table", items: [{ entity: "Facebook", transferSize: 4_000, mainThreadTime: 10 }] } },
      "total-byte-weight": { numericValue: 2_000_000 },
    },
  });

  it("maps every classic audit to the same fields", () => {
    const lab = map(classic());
    expect(lab.lighthouseVersion).toBe("12.6.0");
    expect(lab.audits).toEqual({
      renderBlockingMs: 812,
      unusedJsBytes: 50_000,
      unusedCssBytes: null,
      unoptimisedImagesBytes: 12_345,
      offscreenImagesBytes: 70_000,
      nextGenFormatBytes: 25_000,
      textCompressionBytes: 33_333,
      cachePolicyBytes: 99_000,
      mainThreadMs: null,
      domSize: 1_234,
      layoutShiftCulprits: 3,
      usesHttp2: false,
    });
    expect(lab.transfer.totalBytes).toBe(2_000_000);
    expect(lab.transfer.thirdPartyHosts).toEqual(["connect.facebook.net", "www.facebook.com", "www.googletagmanager.com"]);
    expect(lab.lcpElement).toEqual({ selector: "main > img.hero", kind: "image", url: "https://shop.test/hero.jpg" });
  });

  it("keeps third-party bytes by host from the request log, largest first, and leaves it out without one", () => {
    const lhr = classic();
    lhr.audits["network-requests"] = {
      details: {
        type: "table",
        items: [
          { url: "https://shop.test/", transferSize: 10_000, resourceType: "Document" },
          { url: "https://cdn.shopify.com/a.js", transferSize: 40_000, resourceType: "Script" },
          { url: "https://cdn.shopify.com/b.css", transferSize: 20_000, resourceType: "Stylesheet" },
          { url: "https://www.googletagmanager.com/gtm.js", transferSize: 90_000, resourceType: "Script" },
        ],
      },
    };
    lhr.entities = [...(lhr.entities ?? []), { name: "Shopify", origins: ["https://cdn.shopify.com"] }];
    const lab = map(lhr);
    expect(lab.transfer.thirdPartyByHost).toEqual({ "www.googletagmanager.com": 90_000, "cdn.shopify.com": 60_000 });
    expect(Object.keys(lab.transfer.thirdPartyByHost ?? {})).toEqual(["www.googletagmanager.com", "cdn.shopify.com"]);
    delete lhr.audits["network-requests"];
    expect(map(lhr).transfer.thirdPartyByHost).toBeUndefined();
  });

  it("reads classic uses-http2 as true when it passed", () => {
    const lhr = classic();
    lhr.audits["uses-http2"] = { score: 1, details: { type: "opportunity", items: [] } };
    expect(map(lhr).audits.usesHttp2).toBe(true);
  });

  it("prefers the Lighthouse 13 insight when both generations are present", () => {
    const lhr = classic();
    lhr.audits["render-blocking-insight"] = { score: 0.1, scoreDisplayMode: "metricSavings", numericValue: 1500, numericUnit: "millisecond", details: { type: "table", items: [] } };
    expect(map(lhr).audits.renderBlockingMs).toBe(1500);
  });
});

describe("mapLighthouseResult: Lighthouse 13 specifics", () => {
  it("splits image-delivery savings into modern-format and other reasons", () => {
    const lhr = mobile();
    lhr.audits["image-delivery-insight"] = {
      score: 0.2,
      scoreDisplayMode: "metricSavings",
      numericValue: 90_000,
      numericUnit: "byte",
      details: {
        type: "table",
        items: [
          { url: "a.png", wastedBytes: 60_000, subItems: { items: [{ reason: "Use a modern image format (WebP, AVIF) or increase image compression.", wastedBytes: 40_000 }, { reason: "This image file is larger than it needs to be (700x700) for its displayed dimensions (350x350).", wastedBytes: 20_000 }] } },
          { url: "b.jpg", wastedBytes: 30_000 },
        ],
      },
    };
    const lab = map(lhr);
    expect(lab.audits.nextGenFormatBytes).toBe(40_000);
    expect(lab.audits.unoptimisedImagesBytes).toBe(50_000);
  });

  it("reports an image-delivery insight with no findings as 0, not null", () => {
    const lhr = mobile();
    lhr.audits["image-delivery-insight"] = { score: 1, scoreDisplayMode: "metricSavings", numericValue: 0, numericUnit: "byte", details: { type: "table", items: [] } };
    const lab = map(lhr);
    expect(lab.audits.nextGenFormatBytes).toBe(0);
    expect(lab.audits.unoptimisedImagesBytes).toBe(0);
  });

  it("reads usesHttp2 from the request log, and from the insight when it lists requests", () => {
    const lhr = mobile();
    const items = lhr.audits["network-requests"].details as { items: Array<Json> };
    for (const r of items.items) r.protocol = "h2";
    expect(map(lhr).audits.usesHttp2).toBe(true);
    items.items[0].protocol = "http/1.1";
    expect(map(lhr).audits.usesHttp2).toBe(false);
    for (const r of items.items) r.protocol = "h3";
    lhr.audits["modern-http-insight"] = { score: 0.5, scoreDisplayMode: "metricSavings", numericValue: 100, numericUnit: "millisecond", details: { type: "table", items: [{ url: "https://x.test/a", protocol: "http/1.1" }] } };
    expect(map(lhr).audits.usesHttp2).toBe(false);
  });

  it("reads INP only when a timespan audit provides it", () => {
    const lhr = mobile();
    lhr.audits["interaction-to-next-paint"] = { score: 0.8, numericValue: 240.4 };
    expect(map(lhr).metrics.inpMs).toBe(240);
  });

  it("classifies the LCP element kind from its markup", () => {
    const kindFor = (snippet: string) => {
      const lhr = mobile();
      lhr.audits["lcp-breakdown-insight"] = { score: 1, details: { type: "list", items: [{ type: "node", selector: "x", snippet }] } };
      return map(lhr).lcpElement;
    };
    expect(kindFor('<img src="/a.png" width="1">')).toEqual({ selector: "x", kind: "image", url: "/a.png" });
    expect(kindFor("<video poster=a>")?.kind).toBe("video");
    expect(kindFor("<h1 class=x>")?.kind).toBe("text");
    expect(kindFor("<div style=background>")?.kind).toBe("other");
  });

  it("caps the opportunity list at 8 and breaks ties by id", () => {
    const lhr = mobile();
    for (let i = 0; i < 12; i++) lhr.audits[`extra-${i}-insight`] = { score: 0.2, scoreDisplayMode: "metricSavings", title: `Extra ${i}`, numericValue: 500, numericUnit: "millisecond", details: { type: "table", items: [] } };
    const ids = map(lhr).opportunities.map((o) => o.id);
    expect(ids).toHaveLength(8);
    const tied = ids.filter((id) => id.startsWith("extra-"));
    expect(tied).toEqual([...tied].sort((a, b) => a.localeCompare(b)));
  });
});

describe("describeThrottling", () => {
  it("names the Lighthouse presets only when the numbers match", () => {
    expect(describeThrottling({ throttlingMethod: "simulate", throttling: { rttMs: 150, throughputKbps: 1638.4, cpuSlowdownMultiplier: 4 } }).throttling).toBe("simulated slow 4G, 4x CPU slowdown");
    expect(describeThrottling({ throttlingMethod: "simulate", throttling: { rttMs: 40, throughputKbps: 10240, cpuSlowdownMultiplier: 1 } }).throttling).toBe("simulated dense 4G, no CPU slowdown");
    expect(describeThrottling({ throttlingMethod: "simulate", throttling: { rttMs: 300, throughputKbps: 700, cpuSlowdownMultiplier: 6 } }).throttling).toBe("simulated 300 ms RTT / 700 Kbps, 6x CPU slowdown");
  });

  it("labels devtools and provided throttling honestly", () => {
    expect(describeThrottling({ throttlingMethod: "devtools", throttling: { rttMs: 150, throughputKbps: 1638.4, cpuSlowdownMultiplier: 4 } }).throttling).toBe("applied slow 4G, 4x CPU slowdown");
    expect(describeThrottling({ throttlingMethod: "provided" }).throttling).toBe("none (observed, unthrottled)");
  });
});

describe("median and medianLabPerf", () => {
  const lab = (over: Partial<LabPerf> & { lcp?: number | null; perf?: number | null; cls?: number | null } = {}): LabPerf => {
    const base = map(mobile());
    const { lcp, perf, cls, ...rest } = over;
    return {
      ...base,
      scores: { ...base.scores, performance: perf === undefined ? base.scores.performance : perf },
      metrics: { ...base.metrics, lcpMs: lcp === undefined ? base.metrics.lcpMs : lcp, cls: cls === undefined ? base.metrics.cls : cls },
      ...rest,
    };
  };

  it("takes the middle value, or the mean of the middle two, ignoring nulls", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([5, null, 1, undefined, 3])).toBe(3);
    expect(median([null, null])).toBeNull();
    expect(median([])).toBeNull();
  });

  it("aggregates scores and metrics by median and labels the result", () => {
    const out = medianLabPerf([lab({ lcp: 3000, perf: 70, cls: 0.2 }), lab({ lcp: 2000, perf: 90, cls: 0.1 }), lab({ lcp: 9000, perf: 40, cls: 0.5 })]);
    expect(out.runs).toBe(3);
    expect(out.aggregate).toBe("median");
    expect(out.metrics.lcpMs).toBe(3000);
    expect(out.scores.performance).toBe(70);
    expect(out.metrics.cls).toBe(0.2);
  });

  it("uses the run closest to the median for the descriptive fields", () => {
    const mk = (lcpMs: number, domSize: number): LabPerf => ({ ...lab({ lcp: lcpMs }), audits: { ...lab().audits, domSize } });
    const out = medianLabPerf([mk(1000, 111), mk(2000, 222), mk(9000, 999)]);
    expect(out.audits.domSize).toBe(222);
  });

  it("copes with a run that has no value for a metric", () => {
    const out = medianLabPerf([lab({ lcp: null }), lab({ lcp: 2000 }), lab({ lcp: 4000 })]);
    expect(out.metrics.lcpMs).toBe(3000);
    expect(medianLabPerf([lab({ lcp: null }), lab({ lcp: null })]).metrics.lcpMs).toBeNull();
  });

  it("returns a single run unchanged and refuses to mix devices or throttling", () => {
    const one = lab();
    expect(medianLabPerf([one])).toMatchObject({ runs: 1, aggregate: "single", metrics: one.metrics });
    const desktopRun = map(desktop(), "desktop");
    expect(() => medianLabPerf([lab(), desktopRun])).toThrow(/different devices or throttling/);
    expect(() => medianLabPerf([lab(), lab({ conditions: { ...lab().conditions, throttling: "none (observed, unthrottled)" } })])).toThrow(/different devices or throttling/);
    expect(() => medianLabPerf([])).toThrow();
  });
});
