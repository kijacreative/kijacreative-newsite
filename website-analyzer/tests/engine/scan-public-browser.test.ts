import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Browser } from "playwright-core";
import type { Db } from "@/lib/db";
import { eng } from "@/engine/db/util";
import { settings } from "@/engine/db/schema";
import { publicMeasurements } from "@/app/(kija)/_server/runtime";
import { publicBrowserEnabled } from "@/engine/browser/hosted-chromium";
import { chromiumArgs, launchIsolatedBrowser, probeUserAgent, shouldDisableSandbox } from "@/engine/browser/launch";
import { EK, type A11yEvidence, type Device, type LabPerf } from "@/engine/core/evidence-kinds";
import { failed, ok, unavailable, type ProviderResult } from "@/engine/core/provenance";
import { decideSpend, loadBudgetSettings } from "@/engine/jobs/budget";
import type { ClaimedStep } from "@/engine/jobs/queue";
import { analyzeSite, QUICK_BROWSER_CAPS_MS, type AnalyzeSiteInput, type Gap, type SiteAnalysis } from "@/engine/pipeline/analyze-site";
import { closedBudgetGate } from "@/engine/pipeline/budget";
import type { BrowserAuditProvider, ProviderContext, ProviderStatus } from "@/engine/providers/types";
import { ensurePublicOrg } from "@/engine/scan/org";
import { createScanWorker, drainQueue } from "@/engine/scan/runner";
import { getScanStatus, loadScanReport, startQuickScan } from "@/engine/scan/service";
import { liveProv, makeA11y, makeLab } from "./fixtures/evidence";
import { fakeWeb, NOW, shop } from "./fixtures/fake-web";
import { memoryDb } from "./fixtures/db";

/**
 * The public Quick Scan's browser checks behind GI_PUBLIC_BROWSER, and the launch rules they depend on. The browser is always
 * a fake here: no Chromium is started and nothing reaches the network. Each test says which half of the rule it proves.
 */

const T0 = new Date(NOW);
const web = () => fakeWeb({ "shop-one.com": shop({ brand: "Shop One", withAbout: true, withTrust: true }) });

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await memoryDb());
});
afterAll(async () => close());
afterEach(() => vi.restoreAllMocks());

type Handler<T> = (ctx: ProviderContext) => Promise<ProviderResult<T>>;

/** A browser double that records every call. Defaults give a successful mobile run of each check. */
function fakeBrowser(opts: { configured?: boolean; lighthouse?: Handler<LabPerf>; accessibility?: Handler<A11yEvidence> } = {}) {
  const calls: string[] = [];
  const configured = opts.configured ?? true;
  const browser: BrowserAuditProvider = {
    status: (): ProviderStatus => ({
      id: "fake-browser",
      label: "Fake browser",
      capability: "lighthouse",
      configured,
      missing: configured ? [] : ["CHROME_PATH"],
      paid: false,
      costModel: "Free test double.",
      docs: "https://example.test/",
    }),
    lighthouse: (args, ctx) => {
      calls.push(`lighthouse:${args.device}:${args.runs}`);
      return opts.lighthouse ? opts.lighthouse(ctx) : Promise.resolve(ok(makeLab(args.device), liveProv("fake-browser", { device: args.device })));
    },
    accessibility: (args, ctx) => {
      calls.push(`accessibility:${args.device}`);
      return opts.accessibility ? opts.accessibility(ctx) : Promise.resolve(ok(makeA11y(args.device), liveProv("fake-browser", { device: args.device })));
    },
    screenshot: async () => {
      calls.push("screenshot");
      return unavailable("fake-browser", "not_applicable", "Not used by the Quick Scan.");
    },
  };
  return { browser, calls };
}

function quickSite(input: Partial<AnalyzeSiteInput> = {}, signal = new AbortController().signal): Promise<SiteAnalysis> {
  return analyzeSite({
    siteKey: "subject",
    role: "subject",
    url: "https://shop-one.com/",
    fetcher: web().fetcher,
    providerContext: { signal, budget: closedBudgetGate("quick"), now: () => NOW },
    depth: "quick",
    ...input,
  });
}

const browserGaps = (gaps: Gap[]) => gaps.filter((g) => g.capability === "lighthouse" || g.capability === "accessibility");
const kinds = (s: SiteAnalysis) => s.evidence.map((e) => e.kind);
const devicesOf = (s: SiteAnalysis, kind: string) => s.evidence.filter((e) => e.kind === kind).map((e) => (e.payload as { device: Device }).device);

describe("GI_PUBLIC_BROWSER is off unless it is exactly 1", () => {
  it("reads only the exact value 1", () => {
    expect(publicBrowserEnabled({})).toBe(false);
    expect(publicBrowserEnabled({ GI_PUBLIC_BROWSER: undefined })).toBe(false);
    for (const v of ["0", "", "true", "yes", " 1"]) expect(publicBrowserEnabled({ GI_PUBLIC_BROWSER: v })).toBe(false);
    expect(publicBrowserEnabled({ GI_PUBLIC_BROWSER: "1" })).toBe(true);
  });

  it("with no browser provider a Quick Scan records no browser gap and no browser evidence, as before", async () => {
    const s = await quickSite({ providers: {} });
    expect(browserGaps(s.gaps)).toEqual([]);
    expect(kinds(s)).not.toContain(EK.LAB_PERF);
    expect(kinds(s)).not.toContain(EK.A11Y);
    expect(s.gaps.some((g) => g.capability === "pagespeed" || g.capability === "screenshot")).toBe(false);
  });
});

describe("publicMeasurements: the flag decides whether the browser is in the provider set", () => {
  it("flag off returns only PageSpeed and CrUX, with no browser, and never resolves Chromium", async () => {
    let resolved = 0;
    const resolveChromium = async () => {
      resolved += 1;
      return { executablePath: "/nonexistent/chromium", args: [] };
    };
    for (const env of [{}, { GI_PUBLIC_BROWSER: "0" }, { GI_PUBLIC_BROWSER: "true" }]) {
      const set = await publicMeasurements({ env, resolveChromium });
      expect(Object.keys(set).sort()).toEqual(["crux", "psi"]);
      expect(set.browser).toBeUndefined();
    }
    expect(resolved).toBe(0);
  });

  it("flag on adds the browser, and when Chromium cannot start the browser checks say so with the reason", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const set = await publicMeasurements({ env: { GI_PUBLIC_BROWSER: "1" }, resolveChromium: async () => Promise.reject(new Error("unpack failed")) });
    expect(set.psi).toBeDefined();
    expect(set.crux).toBeDefined();
    expect(set.browser).toBeDefined();
    const ctx = { signal: new AbortController().signal, budget: closedBudgetGate("quick"), now: () => NOW };
    const lh = await set.browser!.lighthouse({ url: "https://shop-one.com/", device: "mobile", runs: 1 }, ctx);
    expect(lh).toMatchObject({ status: "unavailable", message: "The hosted browser could not start: unpack failed" });
    expect(errors).toHaveBeenCalled();
  });

  it("flag on with Chromium resolved provides a configured browser built from that executable", async () => {
    const set = await publicMeasurements({ env: { GI_PUBLIC_BROWSER: "1" }, resolveChromium: async () => ({ executablePath: "/opt/chromium", args: [] }) });
    expect(set.browser?.status().configured).toBe(true);
  });
});

describe("with the flag on and a browser provider (a fake)", () => {
  it("a Quick Scan records mobile Lighthouse and accessibility evidence, and runs nothing else in the browser", async () => {
    const fake = fakeBrowser();
    const s = await quickSite({ providers: { browser: fake.browser } });
    expect(fake.calls).toEqual(["lighthouse:mobile:1", "accessibility:mobile"]);
    expect(devicesOf(s, EK.LAB_PERF)).toEqual(["mobile"]);
    expect(devicesOf(s, EK.A11Y)).toEqual(["mobile"]);
    expect(kinds(s)).not.toContain(EK.SCREENSHOT);
    expect(browserGaps(s.gaps)).toEqual([]);
  });

  it("through the public worker, the report shows the mobile lab result", async () => {
    const fake = fakeBrowser();
    const w = web();
    const started = await startQuickScan(db, { url: "shop-one.com", visitorHash: "browser-visitor", now: T0 });
    if (!started.ok) throw new Error("scan did not start");
    await drainQueue(createScanWorker(db, { owner: "browser-test", fetcher: w.fetcher, providers: { browser: fake.browser }, now: () => T0 }), { budgetMs: 30_000 });
    expect((await getScanStatus(db, started.token, T0))?.state).toBe("done");
    const r = (await loadScanReport(db, started.token, T0))!.report;
    expect(r.performance?.lab.map((l) => l.device)).toEqual(["mobile"]);
    expect(fake.calls).toContain("lighthouse:mobile:1");
  });

  it("a check that comes back cancelled becomes a gap, the other check still runs, and nothing throws", async () => {
    const fake = fakeBrowser({ lighthouse: async () => failed("fake-browser", "Cancelled", false) });
    const s = await quickSite({ providers: { browser: fake.browser } });
    const lh = s.gaps.find((g) => g.capability === "lighthouse");
    expect(lh).toMatchObject({ status: "error", message: "Cancelled", device: "mobile" });
    expect(devicesOf(s, EK.LAB_PERF)).toEqual([]);
    expect(devicesOf(s, EK.A11Y)).toEqual(["mobile"]);
  });

  it("a scan that is cancelled before the browser checks start records both as skipped gaps and calls nothing", async () => {
    const fake = fakeBrowser();
    const controller = new AbortController();
    controller.abort();
    const s = await quickSite({ providers: { browser: fake.browser } }, controller.signal);
    expect(fake.calls).toEqual([]);
    expect(browserGaps(s.gaps).map((g) => [g.capability, g.status])).toEqual([
      ["lighthouse", "skipped"],
      ["accessibility", "skipped"],
    ]);
  });

  it("a check that runs past its cap is stopped and recorded as a timeout gap", async () => {
    const fake = fakeBrowser({
      // A slow check: it waits until its signal is aborted, then reports what a real provider reports after an abort.
      lighthouse: (ctx) => new Promise((resolve) => ctx.signal.addEventListener("abort", () => resolve(failed("fake-browser", "Cancelled", false)), { once: true })),
    });
    const s = await quickSite({ providers: { browser: fake.browser }, quickBrowserCapsMs: { lighthouse: 50 } });
    expect(s.gaps.find((g) => g.capability === "lighthouse")).toMatchObject({ status: "error", reason: "timeout", device: "mobile" });
    expect(devicesOf(s, EK.A11Y)).toEqual(["mobile"]);
  });

  it("a browser that never resolves is ended at each cap as a timeout gap, and the scan does not hang", async () => {
    // Neither check ever settles and neither honours its signal. Only the cap can end them.
    const fake = fakeBrowser({
      lighthouse: () => new Promise<never>(() => {}),
      accessibility: () => new Promise<never>(() => {}),
    });
    const started = Date.now();
    const s = await quickSite({ providers: { browser: fake.browser }, quickBrowserCapsMs: { lighthouse: 50, accessibility: 50 } });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(s.gaps.find((g) => g.capability === "lighthouse")).toMatchObject({ status: "error", reason: "timeout", device: "mobile" });
    expect(s.gaps.find((g) => g.capability === "accessibility")).toMatchObject({ status: "error", reason: "timeout", device: "mobile" });
    expect(devicesOf(s, EK.LAB_PERF)).toEqual([]);
    expect(devicesOf(s, EK.A11Y)).toEqual([]);
  });

  it("a check that throws becomes a gap and never reaches the caller", async () => {
    const fake = fakeBrowser({ accessibility: async () => Promise.reject(new Error("axe failed to load")) });
    const s = await quickSite({ providers: { browser: fake.browser } });
    expect(s.gaps.find((g) => g.capability === "accessibility")).toMatchObject({ status: "error", message: "axe failed to load" });
    expect(devicesOf(s, EK.LAB_PERF)).toEqual(["mobile"]);
  });

  it("a browser that is not configured records both checks as not configured and calls nothing", async () => {
    const fake = fakeBrowser({ configured: false });
    const s = await quickSite({ providers: { browser: fake.browser } });
    expect(fake.calls).toEqual([]);
    expect(browserGaps(s.gaps).map((g) => [g.capability, g.status])).toEqual([
      ["lighthouse", "not_configured"],
      ["accessibility", "not_configured"],
    ]);
  });

  it("the Quick Scan caps are 45 seconds for Lighthouse and 20 seconds for accessibility", () => {
    expect(QUICK_BROWSER_CAPS_MS).toEqual({ lighthouse: 45_000, accessibility: 20_000 });
  });
});

/* The package's recommended arguments, as @sparticuz/chromium 158.0.1 returns them from its args getter with graphics on
 * (package build/index.js, lines 19 to 67). The test feeds these in exactly as the hosted launch does. */
const PACKAGE_ARGS = [
  "--ash-no-nudges",
  "--disable-domain-reliability",
  "--disable-print-preview",
  "--disk-cache-size=33554432",
  "--no-default-browser-check",
  "--no-pings",
  "--font-render-hinting=none",
  "--disable-features=AudioServiceOutOfProcess,IsolateOrigins,site-per-process",
  "--enable-features=SharedArrayBuffer",
  "--ignore-gpu-blocklist",
  "--in-process-gpu",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
  "--allow-running-insecure-content",
  "--disable-setuid-sandbox",
  "--disable-site-isolation-trials",
  "--disable-web-security",
  "--headless='shell'",
  "--no-sandbox",
  "--no-zygote",
];

/** Names from the package that must never reach the browser, whatever GI_BROWSER_NO_SANDBOX says. */
const REFUSED = [
  "--no-sandbox",
  "--headless",
  "--no-zygote",
  "--disable-setuid-sandbox",
  "--disable-web-security",
  "--allow-running-insecure-content",
  "--disable-site-isolation-trials",
  "--disable-features",
  "--enable-features",
  "--enable-unsafe-swiftshader",
  "--use-gl",
  "--use-angle",
  "--in-process-gpu",
  "--ignore-gpu-blocklist",
];

const named = (args: string[], name: string) => args.filter((a) => a === name || a.startsWith(`${name}=`));

describe("chromiumArgs: only allowlisted package arguments reach the browser", () => {
  it("adds exactly the two allowlisted package arguments, and strips every other one", () => {
    const base = chromiumArgs({ proxyPort: 9222, noSandbox: false });
    const withPackage = chromiumArgs({ proxyPort: 9222, noSandbox: false, extra: PACKAGE_ARGS });
    expect(withPackage.filter((a) => !base.includes(a)).sort()).toEqual(["--disk-cache-size=33554432", "--font-render-hinting=none"]);
  });

  it("never passes a refused name from the package, in any form", () => {
    const args = chromiumArgs({ proxyPort: 9222, noSandbox: false, extra: PACKAGE_ARGS });
    for (const name of REFUSED) expect(named(args, name)).toEqual([]);
  });

  it("keeps the sandbox on unless noSandbox is set, and never passes --headless from the package", () => {
    const on = chromiumArgs({ proxyPort: 1, noSandbox: false, extra: PACKAGE_ARGS });
    expect(named(on, "--no-sandbox")).toEqual([]);
    expect(named(on, "--headless")).toEqual([]);
    const off = chromiumArgs({ proxyPort: 1, noSandbox: true, extra: PACKAGE_ARGS });
    expect(named(off, "--no-sandbox")).toHaveLength(1);
    expect(named(off, "--headless")).toEqual([]);
  });

  it("does not duplicate an allowlisted argument that is already present", () => {
    const args = chromiumArgs({ proxyPort: 1, noSandbox: false, extra: ["--font-render-hinting=none", "--font-render-hinting=none"] });
    expect(named(args, "--font-render-hinting")).toHaveLength(1);
  });
});

describe("the sandbox stays on unless GI_BROWSER_NO_SANDBOX is 1 or the process runs as root", () => {
  it("is on for an unprivileged user with no override or any other value", () => {
    vi.spyOn(process, "getuid").mockReturnValue(1000);
    expect(shouldDisableSandbox({})).toBe(false);
    for (const v of ["0", "true", "yes", " 1"]) expect(shouldDisableSandbox({ GI_BROWSER_NO_SANDBOX: v })).toBe(false);
  });

  it("is off for GI_BROWSER_NO_SANDBOX=1, and for root, which cannot use the sandbox", () => {
    vi.spyOn(process, "getuid").mockReturnValue(1000);
    expect(shouldDisableSandbox({ GI_BROWSER_NO_SANDBOX: "1" })).toBe(true);
    vi.spyOn(process, "getuid").mockReturnValue(0);
    expect(shouldDisableSandbox({})).toBe(true);
  });

  it("a root launch with the sandbox off logs a warning before it starts Chromium", async () => {
    vi.spyOn(process, "getuid").mockReturnValue(0);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // An executable that does not exist makes the launch fail at once, so no browser runs.
    await expect(launchIsolatedBrowser({ proxyPort: 1, executablePath: "/nonexistent/chromium", env: {} })).rejects.toThrow();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("root"));
  });
});

describe("the start-up probe cannot stall a launch", () => {
  it("rejects within its time limit when the browser never answers", async () => {
    const never = new Promise<never>(() => {});
    const browser = { newContext: () => never } as unknown as Browser;
    const started = Date.now();
    await expect(probeUserAgent(browser, 50)).rejects.toThrow(/did not answer/);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("the public worker's budget gate", () => {
  it("stays closed even when a database settings row has caps above zero", async () => {
    const organizationId = await ensurePublicOrg(db);
    const dailyUsdCap = 50;
    const perScanUsdCap = { quick: 10, competitive: 20, growth: 30 };
    await eng(db).insert(settings).values({ organizationId, dailyUsdCap, perScanUsdCap }).onConflictDoUpdate({ target: settings.organizationId, set: { dailyUsdCap, perScanUsdCap } });

    // The row is live: the same policy, applied to the database's own settings, would allow a small paid call.
    const cfg = await loadBudgetSettings(db, organizationId);
    expect(cfg.dailyUsdCap).toBe(50);
    expect(decideSpend(cfg, { spentTodayUsd: 0, spentJobUsd: 0, reservedUsd: 0 }, { capability: "serp", estimatedUsd: 0.01 }, "quick")).toEqual({ ok: true });

    // The public worker ignores that row: a paid call is refused for the reason that nothing is enabled.
    const worker = createScanWorker(db, { owner: "budget-test", fetcher: web().fetcher, now: () => T0 });
    const step = { jobId: "no-job", organizationId } as unknown as ClaimedStep;
    const budget = worker.providerContext(step, new AbortController().signal).budget;
    expect(await budget.reserve({ provider: "dataforseo", operation: "serp", capability: "serp", estimatedUsd: 0.01 })).toMatchObject({ ok: false, reason: "disabled" });
    expect(await budget.reserve({ provider: "dataforseo", operation: "serp", capability: "serp", estimatedUsd: 5 })).toMatchObject({ ok: false, reason: "disabled" });
  });

  it("still lets a free check through, since it costs nothing", async () => {
    const organizationId = await ensurePublicOrg(db);
    const worker = createScanWorker(db, { owner: "budget-test", fetcher: web().fetcher, now: () => T0 });
    const budget = worker.providerContext({ jobId: "no-job", organizationId } as unknown as ClaimedStep, new AbortController().signal).budget;
    expect(await budget.reserve({ provider: "google-crux", operation: "queryRecord", capability: "psi", estimatedUsd: 0 })).toMatchObject({ ok: true });
  });
});
