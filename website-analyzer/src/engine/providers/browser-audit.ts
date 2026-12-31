import { createHash } from "node:crypto";
import type { BrowserContext, Page, Request } from "playwright-core";
import { PROXY_REFUSAL_HEADER, startGuardedProxy, type GuardedProxy, type GuardedProxyOptions } from "../browser/guarded-proxy";
import { BOT_TOKEN, BrowserUnavailableError, DEVICE_PROFILES, findChromium, freeLoopbackPort, launchIsolatedBrowser, type IsolatedBrowser } from "../browser/launch";
import type { A11yEvidence, Device, LabPerf, ScreenshotEvidence } from "../core/evidence-kinds";
import { failed, ok, unavailable, type ProviderResult } from "../core/provenance";
import type { UrlGuard } from "../net/types";
import { withBudget } from "./budget-helpers";
import { asArr, asRec } from "./google-crux";
import { mapLighthouseResult, medianLabPerf } from "./lighthouse-map";
import { assessRenderFidelity, fidelityNote, requestsFromLighthouse, type ObservedRequest } from "./render-fidelity";
import type { BrowserAuditProvider, ProviderContext, ProviderStatus } from "./types";

/**
 * Local, free, isolated browser audits: Lighthouse, axe-core accessibility and screenshots,
 * plus the rendered HTML used for render parity. Everything runs in a Chromium that can only
 * reach the network through the guarded proxy, so a customer page cannot make the browser
 * touch an internal address by redirecting, framing or rebinding DNS.
 *
 * The browser navigates and observes. It never clicks, submits forms or dismisses banners.
 * Meant to run in a worker: it launches a browser process per call.
 */

export type BrowserAuditOptions = {
  /** The real SSRF guard, supplied by the worker. */
  guard: UrlGuard;
  /** Destination ports the browser may reach. Defaults to 80 and 443. */
  allowedPorts?: number[];
  executablePath?: string;
  /** Recommended launch arguments for that Chromium, from a hosted package. See chromiumArgs for what is refused. */
  browserArgs?: readonly string[];
  env?: Record<string, string | undefined>;
  proxy?: Partial<Omit<GuardedProxyOptions, "guard" | "allowedPorts">>;
  /** Whole-navigation budget for screenshots, axe and rendered HTML. Default 30 s. */
  navigationTimeoutMs?: number;
  /** Budget for one Lighthouse run. Default 120 s. */
  lighthouseTimeoutMs?: number;
};

export type RenderedHtml = { html: string; finalUrl: string; status: number };

export interface BrowserAuditProviderWithRender extends BrowserAuditProvider {
  renderedHtml(args: { url: string; device: Device }, ctx: ProviderContext): Promise<ProviderResult<RenderedHtml>>;
}

const LH_PROVIDER = "lighthouse-local";
const AXE_PROVIDER = "axe-local";
const SHOT_PROVIDER = "playwright-local";
const RENDER_PROVIDER = "playwright-local";

/** Recorded on a subresource our egress policy refused, so the later abort does not hide why it failed. */
const REFUSED_BY_POLICY = "refused by egress policy";

export const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];
const A11Y_NOTE = "Automated testing finds a subset of accessibility issues. It is not proof of WCAG conformance." as const;
const NAV_TIMEOUT_MS = 30_000;
const IDLE_WAIT_MS = 8_000;
const MAX_FULLPAGE_HEIGHT = 9_000;
const MAX_HTML_CHARS = 8_000_000;
const DEFAULT_RUNS = 3;
const MAX_RUNS = 5;

/* ------------------------------ helpers ------------------------------ */

class NavigationError extends Error {
  constructor(
    message: string,
    readonly result: ProviderResult<never>,
  ) {
    super(message);
  }
}

const firstLine = (s: string) => s.split("\n")[0].slice(0, 300);

function clampRuns(runs: number | undefined): number {
  if (typeof runs !== "number" || !Number.isFinite(runs)) return DEFAULT_RUNS;
  return Math.min(MAX_RUNS, Math.max(1, Math.floor(runs)));
}

function parseHttp(url: string): URL | null {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

function blockedNote(proxy: GuardedProxy, status?: number): string | undefined {
  const { blocked } = proxy.stats();
  const parts = [
    status !== undefined && status >= 400 ? `The page answered HTTP ${status}.` : null,
    blocked > 0 ? `The egress guard refused ${blocked} request${blocked === 1 ? "" : "s"} to internal or disallowed addresses while the page loaded.` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/** Rejects when the signal aborts or the time runs out. The work itself is cancelled by closing the browser. */
function withDeadline<T>(work: Promise<T>, ms: number, signal: AbortSignal, onTimeout: () => Error): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(onTimeout()), ms);
    const onAbort = () => reject(new Error("Cancelled"));
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (v) => resolve(v),
      (e) => reject(e),
    ).finally(() => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    });
  });
}

export function createBrowserAuditProvider(options: BrowserAuditOptions): BrowserAuditProviderWithRender {
  const env = options.env ?? process.env;
  const allowedPorts = options.allowedPorts;
  const navTimeout = options.navigationTimeoutMs ?? NAV_TIMEOUT_MS;
  const lhTimeout = options.lighthouseTimeoutMs ?? 120_000;

  /** Pre-flight: scheme check plus the real guard, before any browser is launched. */
  async function preflight(provider: string, url: string): Promise<ProviderResult<never> | null> {
    const parsed = parseHttp(url);
    if (!parsed) return unavailable(provider, "blocked_by_policy", "Only http and https URLs can be audited.");
    const verdict = await options.guard.check(url, allowedPorts ? { allowedPorts } : undefined);
    if (verdict.ok) return null;
    if (verdict.reason === "dns_error") return unavailable(provider, "upstream_error", verdict.message);
    return unavailable(provider, "blocked_by_policy", verdict.message);
  }

  type Session = { proxy: GuardedProxy; browser: IsolatedBrowser };

  /** One guarded proxy and one isolated browser for the duration of a call. Both are always closed. */
  async function withSession<T>(wantDebugPort: boolean, signal: AbortSignal, fn: (s: Session) => Promise<T>): Promise<T> {
    const proxy = await startGuardedProxy({ guard: options.guard, allowedPorts, ...options.proxy });
    let browser: IsolatedBrowser | undefined;
    const onAbort = () => void browser?.close();
    try {
      const debugPort = wantDebugPort ? await freeLoopbackPort() : undefined;
      browser = await launchIsolatedBrowser({ proxyPort: proxy.port, executablePath: options.executablePath, remoteDebuggingPort: debugPort, extraArgs: options.browserArgs, env });
      signal.addEventListener("abort", onAbort, { once: true });
      return await fn({ proxy, browser });
    } finally {
      signal.removeEventListener("abort", onAbort);
      await browser?.close().catch(() => undefined);
      await proxy.close().catch(() => undefined);
    }
  }

  /** Maps an exception from a browser call to the honest result. */
  function toResult(provider: string, e: unknown, signal: AbortSignal, proxy?: GuardedProxy): ProviderResult<never> {
    if (e instanceof NavigationError) return e.result;
    if (signal.aborted) return failed(provider, "Cancelled", false);
    if (e instanceof BrowserUnavailableError) return unavailable(provider, "unsupported", e.message);
    const message = firstLine((e as Error).message ?? "Unknown error");
    if ((e as Error).name === "TimeoutError" || /timed? ?out/i.test(message)) return unavailable(provider, "timeout", `The page did not finish loading in time. ${message}`);
    if (proxy && proxy.stats().blocked > 0 && /ERR_TUNNEL_CONNECTION_FAILED|ERR_PROXY_CONNECTION_FAILED|ERR_EMPTY_RESPONSE/.test(message)) {
      return unavailable(provider, "blocked_by_policy", "The page, or a redirect from it, points to an address our egress policy does not allow.");
    }
    return failed(provider, message, true);
  }

  /**
   * Opens a page in a fresh context, navigates, waits for load then a bounded idle, and refuses
   * bot-challenge responses. An init script (axe) is installed before navigation so it reaches every frame
   * and is not subject to the page's CSP. The caller closes `context`.
   */
  async function openPage(provider: string, s: Session, url: string, device: Device, signal: AbortSignal, initScript?: string): Promise<{ context: BrowserContext; page: Page; status: number; finalUrl: string; fidelityNote: string | null }> {
    const context = await s.browser.newContext(device);
    try {
      if (initScript) await context.addInitScript({ content: initScript });
      const page = await context.newPage();
      page.on("dialog", (d) => void d.dismiss().catch(() => undefined));
      // Every request is tracked so a half-loaded page can be refused instead of measured.
      const seen = new Map<unknown, ObservedRequest>();
      const typeOf = (r: Request): string => {
        const t = r.resourceType();
        if (t !== "document") return t;
        // An iframe's document is not the page itself: a refused ad or widget frame must not void the audit.
        try {
          return r.frame() === page.mainFrame() ? "document" : "subframe";
        } catch {
          return "subframe";
        }
      };
      page.on("request", (r) => seen.set(r, { url: r.url(), resourceType: typeOf(r), failed: false }));
      page.on("requestfailed", (r) => {
        const o = seen.get(r);
        if (!o) return;
        o.failed = true;
        // Chromium reports a refused stylesheet as ERR_ABORTED afterwards; keep the more specific reason.
        if (o.errorText !== REFUSED_BY_POLICY) o.errorText = r.failure()?.errorText;
      });
      // A plain-HTTP subresource our egress policy refuses arrives as an ordinary 403 carrying a marker header.
      page.on("response", (res) => {
        if (res.headers()[PROXY_REFUSAL_HEADER] !== "refused") return;
        const o = seen.get(res.request());
        if (o) {
          o.failed = true;
          o.errorText = REFUSED_BY_POLICY;
        }
      });
      context.on("page", (p) => {
        if (p !== page) void p.close().catch(() => undefined);
      });
      const started = Date.now();
      let status = 0;
      try {
        const response = await page.goto(url, { waitUntil: "load", timeout: navTimeout });
        status = response?.status() ?? 0;
        // A plain-HTTP refusal arrives as an ordinary response. The marker header tells it apart from the site's own 403.
        if (response && response.headers()[PROXY_REFUSAL_HEADER] === "refused") {
          const refusal = status === 403 ? unavailable(provider, "blocked_by_policy", "The page, or a redirect from it, points to an address our egress policy does not allow.") : failed(provider, `The egress proxy could not complete the request (HTTP ${status}).`, status !== 403);
          throw new NavigationError("refused by egress proxy", refusal);
        }
      } catch (e) {
        if (e instanceof NavigationError) throw e;
        throw new NavigationError((e as Error).message, toResult(provider, e, signal, s.proxy));
      }
      // Network idle is a courtesy for late content, never a requirement: sites with polling never go idle.
      const idleBudget = Math.min(IDLE_WAIT_MS, Math.max(0, navTimeout - (Date.now() - started)));
      await page.waitForLoadState("networkidle", { timeout: idleBudget }).catch(() => undefined);
      if (status === 401 || status === 403 || status === 429) {
        throw new NavigationError("blocked", unavailable(provider, "blocked_by_site", `The site refused the request (HTTP ${status}). We do not work around bot protection.`));
      }
      const fidelity = assessRenderFidelity([...seen.values()]);
      if (!fidelity.ok) throw new NavigationError("incomplete render", unavailable(provider, "upstream_error", fidelity.reason ?? "The page did not load completely."));
      return { context, page, status, finalUrl: page.url(), fidelityNote: fidelityNote(fidelity) };
    } catch (e) {
      await context.close().catch(() => undefined);
      throw e;
    }
  }

  /* ------------------------------ lighthouse ------------------------------ */

  type LighthouseFn = (url: string, flags?: Record<string, unknown>, config?: unknown) => Promise<{ lhr: unknown } | undefined>;

  function lhRuntimeFailure(lhr: Record<string, unknown>, proxy: GuardedProxy): ProviderResult<never> | null {
    const err = asRec(lhr.runtimeError);
    if (!err) return null;
    const code = String(err.code ?? "UNKNOWN");
    const message = firstLine(String(err.message ?? ""));
    if (proxy.stats().blocked > 0 && /DOCUMENT_REQUEST/.test(code)) return unavailable(LH_PROVIDER, "blocked_by_policy", "The page, or a redirect from it, points to an address our egress policy does not allow.");
    const status = /Status code: (\d+)/.exec(message)?.[1];
    if (status && ["401", "403", "429"].includes(status)) return unavailable(LH_PROVIDER, "blocked_by_site", `The site refused the request (HTTP ${status}). We do not work around bot protection.`);
    if (/TIMEOUT|PAGE_HUNG/.test(code)) return unavailable(LH_PROVIDER, "timeout", `Lighthouse timed out (${code}).`);
    return failed(LH_PROVIDER, `Lighthouse could not complete (${code}): ${message}`, false);
  }

  async function lighthouse(args: { url: string; device: Device; runs: number }, ctx: ProviderContext): Promise<ProviderResult<LabPerf>> {
    const { url, device } = args;
    const runs = clampRuns(args.runs);
    const refused = await preflight(LH_PROVIDER, url);
    if (refused) return refused;
    if (!findChromium(env) && !options.executablePath) return unavailable(LH_PROVIDER, "unsupported", "No Chromium binary is available on this worker.");

    return withBudget(ctx, { provider: LH_PROVIDER, operation: "lighthouse", capability: "lighthouse", estimatedUsd: 0, units: runs }, async () => {
      const result = await (async (): Promise<ProviderResult<LabPerf>> => {
        let proxyRef: GuardedProxy | undefined;
        try {
          return await withSession(true, ctx.signal, async ({ proxy, browser }) => {
            proxyRef = proxy;
            // Imported here so no bundler ever pulls Lighthouse into application code.
            const lhModule = await import("lighthouse");
            const run = lhModule.default as unknown as LighthouseFn;
            const constants = await import("lighthouse/core/config/constants.js");
            const config = device === "desktop" ? (await import("lighthouse/core/config/desktop-config.js")).default : undefined;
            const flags = {
              port: browser.debuggingPort,
              output: "json",
              logLevel: "error",
              onlyCategories: ["performance", "accessibility", "best-practices", "seo"],
              emulatedUserAgent: `${constants.userAgents[device]} ${BOT_TOKEN}`,
            };
            const labs: LabPerf[] = [];
            const fidelityNotes = new Set<string>();
            let firstFailure: ProviderResult<never> | null = null;
            for (let i = 0; i < runs; i++) {
              if (ctx.signal.aborted) throw new Error("Cancelled");
              try {
                const out = await withDeadline(run(url, flags, config), lhTimeout, ctx.signal, () => new Error("Lighthouse timed out"));
                const lhr = asRec(out?.lhr);
                if (!lhr) throw new Error("Lighthouse returned no result");
                const failure = lhRuntimeFailure(lhr, proxy);
                if (failure) {
                  firstFailure ??= failure;
                  continue;
                }
                const fidelity = assessRenderFidelity(requestsFromLighthouse(lhr));
                if (!fidelity.ok) {
                  firstFailure ??= unavailable(LH_PROVIDER, "upstream_error", fidelity.reason ?? "The page did not load completely.");
                  continue;
                }
                if (fidelityNote(fidelity)) fidelityNotes.add(fidelityNote(fidelity)!);
                const lab = mapLighthouseResult(lhr, { device, runs: 1, url });
                if (lab.conditions.formFactor !== device) throw new Error(`Lighthouse ran as ${lab.conditions.formFactor} for a ${device} request`);
                labs.push(lab);
              } catch (e) {
                if (ctx.signal.aborted) throw e;
                firstFailure ??= toResult(LH_PROVIDER, e, ctx.signal, proxy);
                // A timed out run leaves the browser in an unknown state; do not run another against it.
                if (/timed out/i.test((e as Error).message)) break;
              }
            }
            if (labs.length === 0) return firstFailure ?? failed(LH_PROVIDER, "Lighthouse produced no result", true);
            const lab = medianLabPerf(labs);
            const note = [labs.length < runs ? `${labs.length} of ${runs} runs completed.` : null, blockedNote(proxy), ...fidelityNotes].filter(Boolean).join(" ");
            return ok(lab, {
              mode: "live",
              provider: LH_PROVIDER,
              providerVersion: `lighthouse ${lab.lighthouseVersion}; chromium ${browser.version}`,
              collectedAt: ctx.now(),
              sourceUrl: url,
              device,
              method: `Lighthouse ${lab.lighthouseVersion} on local Chromium, ${lab.conditions.throttling}, ${lab.aggregate === "median" ? `median of ${lab.runs} runs` : "single run"}`,
              ...(note ? { note } : {}),
            });
          });
        } catch (e) {
          return toResult(LH_PROVIDER, e, ctx.signal, proxyRef);
        }
      })();
      return { result, costUsd: 0, estimated: false, units: runs };
    });
  }

  /* ------------------------------ accessibility ------------------------------ */

  function mapAxe(raw: unknown, args: { url: string; device: Device; fallbackVersion: string }): A11yEvidence {
    const r = asRec(raw) ?? {};
    const violations: A11yEvidence["violations"] = asArr(r.violations)
      .map(asRec)
      .filter((v): v is Record<string, unknown> => v !== null)
      .map((v) => {
        const nodes = asArr(v.nodes).map(asRec);
        const impact = v.impact;
        return {
          id: String(v.id ?? "unknown"),
          impact: impact === "minor" || impact === "moderate" || impact === "serious" || impact === "critical" ? impact : null,
          help: String(v.help ?? ""),
          ...(typeof v.helpUrl === "string" ? { helpUrl: v.helpUrl } : {}),
          nodes: nodes.length,
          wcag: asArr(v.tags).filter((t): t is string => typeof t === "string" && t.startsWith("wcag")),
          sampleSelectors: nodes
            .slice(0, 3)
            .map((n) => {
              const target = n?.target;
              const flat = Array.isArray(target) ? (target.flat(Infinity) as unknown[]).map(String).join(" ") : String(target ?? "");
              return flat.slice(0, 200);
            })
            .filter((s) => s.length > 0),
        };
      });
    const engineVersion = String(asRec(r.testEngine)?.version ?? args.fallbackVersion);
    return {
      url: args.url,
      device: args.device,
      engine: "axe-core",
      engineVersion,
      violations,
      passes: asArr(r.passes).length,
      incomplete: asArr(r.incomplete).length,
      inapplicable: asArr(r.inapplicable).length,
      note: A11Y_NOTE,
    };
  }

  async function accessibility(args: { url: string; device: Device }, ctx: ProviderContext): Promise<ProviderResult<A11yEvidence>> {
    const { url, device } = args;
    const refused = await preflight(AXE_PROVIDER, url);
    if (refused) return refused;
    if (!findChromium(env) && !options.executablePath) return unavailable(AXE_PROVIDER, "unsupported", "No Chromium binary is available on this worker.");

    return withBudget(ctx, { provider: AXE_PROVIDER, operation: "accessibility", capability: "lighthouse", estimatedUsd: 0 }, async () => {
      const result = await (async (): Promise<ProviderResult<A11yEvidence>> => {
        let proxyRef: GuardedProxy | undefined;
        try {
          return await withSession(false, ctx.signal, async ({ proxy, browser }) => {
            proxyRef = proxy;
            const axeModule = await import("axe-core");
            const axe = axeModule.default;
            return withDeadline(
              (async () => {
                const opened = await openPage(AXE_PROVIDER, { proxy, browser }, url, device, ctx.signal, axe.source);
                try {
                  const runOptions = { runOnly: { type: "tag", values: AXE_TAGS }, resultTypes: ["violations", "incomplete"] };
                  const raw = await opened.page.evaluate(async (options) => {
                    const w = window as unknown as { axe: { run: (context: unknown, options: unknown) => Promise<unknown> } };
                    return w.axe.run(document, options);
                  }, runOptions);
                  const evidence = mapAxe(raw, { url, device, fallbackVersion: axe.version });
                  const note = blockedNote(proxy, opened.status);
                  return ok(evidence, {
                    mode: "live",
                    provider: AXE_PROVIDER,
                    providerVersion: `axe-core ${evidence.engineVersion}; chromium ${browser.version}`,
                    collectedAt: ctx.now(),
                    sourceUrl: url,
                    device,
                    method: `axe-core ${evidence.engineVersion} in local Chromium, rules tagged ${AXE_TAGS.join(", ")}`,
                    ...(note ? { note } : {}),
                  });
                } finally {
                  await opened.context.close().catch(() => undefined);
                }
              })(),
              navTimeout + 20_000,
              ctx.signal,
              () => new Error("Accessibility audit timed out"),
            );
          });
        } catch (e) {
          return toResult(AXE_PROVIDER, e, ctx.signal, proxyRef);
        }
      })();
      return { result, costUsd: 0, estimated: false };
    });
  }

  /* ------------------------------ screenshot ------------------------------ */

  function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
    if (bytes.length < 24) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }

  async function screenshot(args: { url: string; device: Device; fullPage: boolean }, ctx: ProviderContext): Promise<ProviderResult<{ evidence: Omit<ScreenshotEvidence, "storageKey">; bytes: Uint8Array }>> {
    const { url, device, fullPage } = args;
    type Out = { evidence: Omit<ScreenshotEvidence, "storageKey">; bytes: Uint8Array };
    const refused = await preflight(SHOT_PROVIDER, url);
    if (refused) return refused;
    if (!findChromium(env) && !options.executablePath) return unavailable(SHOT_PROVIDER, "unsupported", "No Chromium binary is available on this worker.");

    return withBudget(ctx, { provider: SHOT_PROVIDER, operation: "screenshot", capability: "lighthouse", estimatedUsd: 0 }, async () => {
      const result = await (async (): Promise<ProviderResult<Out>> => {
        let proxyRef: GuardedProxy | undefined;
        try {
          return await withSession(false, ctx.signal, async (session) => {
            proxyRef = session.proxy;
            return withDeadline(
              (async () => {
                const opened = await openPage(SHOT_PROVIDER, session, url, device, ctx.signal);
                try {
                  const profile = DEVICE_PROFILES[device];
                  let buffer: Buffer;
                  if (fullPage) {
                    const scrollHeight = await opened.page.evaluate(() => Math.max(document.documentElement?.scrollHeight ?? 0, document.body?.scrollHeight ?? 0));
                    const height = Math.min(MAX_FULLPAGE_HEIGHT, Math.max(profile.viewport.height, Math.ceil(scrollHeight)));
                    buffer = await opened.page.screenshot({ type: "png", fullPage: true, clip: { x: 0, y: 0, width: profile.viewport.width, height } });
                  } else {
                    buffer = await opened.page.screenshot({ type: "png", fullPage: false });
                  }
                  const bytes = new Uint8Array(buffer);
                  const size = pngSize(bytes) ?? { width: profile.viewport.width * profile.deviceScaleFactor, height: profile.viewport.height * profile.deviceScaleFactor };
                  const note = blockedNote(session.proxy, opened.status);
                  return ok<Out>(
                    {
                      evidence: {
                        device,
                        url,
                        width: size.width,
                        height: size.height,
                        fullPage,
                        capturedAt: ctx.now(),
                        sha256: createHash("sha256").update(bytes).digest("hex"),
                        bytes: bytes.length,
                        viewport: { width: profile.viewport.width, height: profile.viewport.height, deviceScaleFactor: profile.deviceScaleFactor },
                      },
                      bytes,
                    },
                    {
                      mode: "live",
                      provider: SHOT_PROVIDER,
                      providerVersion: `chromium ${session.browser.version}`,
                      collectedAt: ctx.now(),
                      sourceUrl: url,
                      device,
                      method: `Playwright screenshot, ${profile.viewport.width}x${profile.viewport.height} at ${profile.deviceScaleFactor}x${fullPage ? `, full page capped at ${MAX_FULLPAGE_HEIGHT} px` : ""}`,
                      ...(note ? { note } : {}),
                    },
                  );
                } finally {
                  await opened.context.close().catch(() => undefined);
                }
              })(),
              navTimeout + 20_000,
              ctx.signal,
              () => new Error("Screenshot timed out"),
            );
          });
        } catch (e) {
          return toResult(SHOT_PROVIDER, e, ctx.signal, proxyRef);
        }
      })();
      return { result, costUsd: 0, estimated: false };
    });
  }

  /* ------------------------------ rendered HTML ------------------------------ */

  async function renderedHtml(args: { url: string; device: Device }, ctx: ProviderContext): Promise<ProviderResult<RenderedHtml>> {
    const { url, device } = args;
    const refused = await preflight(RENDER_PROVIDER, url);
    if (refused) return refused;
    if (!findChromium(env) && !options.executablePath) return unavailable(RENDER_PROVIDER, "unsupported", "No Chromium binary is available on this worker.");

    return withBudget(ctx, { provider: RENDER_PROVIDER, operation: "renderedHtml", capability: "lighthouse", estimatedUsd: 0 }, async () => {
      const result = await (async (): Promise<ProviderResult<RenderedHtml>> => {
        let proxyRef: GuardedProxy | undefined;
        try {
          return await withSession(false, ctx.signal, async (session) => {
            proxyRef = session.proxy;
            return withDeadline(
              (async () => {
                const opened = await openPage(RENDER_PROVIDER, session, url, device, ctx.signal);
                try {
                  const html = (await opened.page.content()).slice(0, MAX_HTML_CHARS);
                  const note = blockedNote(session.proxy, opened.status);
                  return ok(
                    { html, finalUrl: opened.finalUrl, status: opened.status },
                    {
                      mode: "live",
                      provider: RENDER_PROVIDER,
                      providerVersion: `chromium ${session.browser.version}`,
                      collectedAt: ctx.now(),
                      sourceUrl: url,
                      device,
                      method: "Playwright page.content() after load and up to 8 s of network idle, JavaScript enabled",
                      ...(note ? { note } : {}),
                    },
                  );
                } finally {
                  await opened.context.close().catch(() => undefined);
                }
              })(),
              navTimeout + 20_000,
              ctx.signal,
              () => new Error("Rendering timed out"),
            );
          });
        } catch (e) {
          return toResult(RENDER_PROVIDER, e, ctx.signal, proxyRef);
        }
      })();
      return { result, costUsd: 0, estimated: false };
    });
  }

  return {
    status(): ProviderStatus {
      const found = findChromium(env) !== null || !!options.executablePath;
      return {
        id: "browser-local",
        label: "Local headless browser audits (Lighthouse, axe-core, screenshots)",
        capability: "lighthouse",
        configured: found,
        missing: found ? [] : ["CHROME_PATH"],
        paid: false,
        costModel: "Free: runs on our own worker with a network-isolated Chromium. Costs CPU time and about 10 to 40 seconds per Lighthouse run; no third-party fee.",
        docs: "https://github.com/GoogleChrome/lighthouse/blob/main/docs/readme.md#using-programmatically",
      };
    },
    lighthouse,
    accessibility,
    screenshot,
    renderedHtml,
  };
}
