import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startGuardedProxy } from "@/engine/browser/guarded-proxy";
import { BOT_TOKEN, findChromium, launchIsolatedBrowser } from "@/engine/browser/launch";
import { createUrlGuard } from "@/engine/net";
import type { UrlGuard } from "@/engine/net/types";
import { createBrowserAuditProvider } from "@/engine/providers/browser-audit";
import type { BudgetDecision, BudgetGate, ProviderContext } from "@/engine/providers/types";

/**
 * Real end-to-end checks with a real Chromium, a local page and a stub guard. Skipped when no
 * Chromium is installed. The page deliberately tries to reach the cloud metadata address, a
 * private address and a second local port the guard refuses; none of those requests may leave
 * the proxy, and every audit must still complete.
 */

const chromiumPath = findChromium();
const NOW = "2026-12-07T12:00:00.000Z";
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

let pagePort = 0;
let secondPort = 0;
const pageRequests: Array<{ url?: string; ua?: string; cookie?: string }> = [];
const secondHits: string[] = [];
const servers: http.Server[] = [];
let baselineBrowsers = 0;

function liveGuard(): UrlGuard & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async check(url, opts) {
      calls.push(url);
      const u = new URL(url);
      const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
      const portAllowed = (opts?.allowedPorts ?? [80, 443]).includes(port);
      // 127.0.0.1 is the only host allowed, and the second local port is refused by policy even if the proxy allows it.
      if (u.hostname === "127.0.0.1" && portAllowed && port !== secondPort) return { ok: true, url: u, addresses: ["127.0.0.1"] };
      return { ok: false, reason: "blocked_by_policy", message: `blocked ${u.hostname}:${port}` };
    },
  };
}

const makeCtx = (decision?: BudgetDecision, signal: AbortSignal = new AbortController().signal) => {
  const reserved: Array<Parameters<BudgetGate["reserve"]>[0]> = [];
  const budget: BudgetGate = {
    reserve: async (args) => {
      reserved.push(args);
      return decision ?? { ok: true, release: () => undefined };
    },
    record: async () => undefined,
  };
  const ctx: ProviderContext = { signal, budget, now: () => NOW };
  return { ctx, reserved };
};

/** Sends a raw CONNECT to the proxy and resolves with the HTTP status of its answer. */
function connectStatus(proxyPort: number, authority: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(proxyPort, "127.0.0.1");
    let buf = "";
    socket.on("error", reject);
    socket.on("data", (chunk) => {
      buf += chunk.toString("latin1");
      if (!buf.includes("\r\n\r\n")) return;
      socket.destroy();
      resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(buf)?.[1]));
    });
    socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
  });
}

function listen(handler: http.RequestListener): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer(handler);
  servers.push(server);
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as AddressInfo).port })));
}

const badPage = () => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Live fixture</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"></head>
<body><h1>Live fixture page</h1>
<img src="/pixel.png" width="40" height="40">
<p style="color:#cccccc;background:#ffffff">Low contrast text</p>
<img src="http://169.254.169.254/latest/meta-data/iam/security-credentials/" width="10" height="10" alt="">
<img src="http://127.0.0.1:${secondPort}/secret.png" width="10" height="10" alt="">
<iframe src="http://10.0.0.1/admin" title="internal admin" width="50" height="50"></iframe>
<div id="js"></div><script>document.getElementById("js").textContent="rendered-by-js";</script></body></html>`;

/** Chromium processes started by our launcher carry this flag; counting them proves nothing is left running. */
function isolatedBrowserProcesses(): number {
  let count = 0;
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      if (readFileSync(`/proc/${entry}/cmdline`, "latin1").includes("--proxy-bypass-list=<-loopback>")) count += 1;
    } catch {
      // the process exited while we were looking
    }
  }
  return count;
}

beforeAll(async () => {
  const second = await listen((req, res) => {
    secondHits.push(req.url ?? "");
    res.end("secret");
  });
  secondPort = second.port;
  const main = await listen((req, res) => {
    pageRequests.push({ url: req.url, ua: req.headers["user-agent"], cookie: req.headers.cookie });
    const url = req.url ?? "/";
    if (url === "/pixel.png") {
      res.setHeader("content-type", "image/png");
      return res.end(PIXEL);
    }
    if (url === "/forbidden") {
      res.statusCode = 403;
      return res.end("Access denied by bot protection");
    }
    if (url === "/redirect-internal") {
      res.statusCode = 302;
      res.setHeader("location", "http://10.0.0.1/admin");
      return res.end();
    }
    if (url === "/redirect-second-port") {
      res.statusCode = 302;
      res.setHeader("location", `http://127.0.0.1:${secondPort}/secret`);
      return res.end();
    }
    if (url === "/robots.txt" || url === "/favicon.ico") {
      res.statusCode = 404;
      return res.end("");
    }
    if (url === "/tall") {
      res.setHeader("content-type", "text/html");
      return res.end('<!doctype html><html lang="en"><head><title>Tall</title></head><body style="margin:0"><div style="height:20000px;background:linear-gradient(#f00,#00f)"></div></body></html>');
    }
    if (url === "/cookie") {
      res.setHeader("set-cookie", "sid=abc123; Path=/");
      res.setHeader("content-type", "text/html");
      return res.end("<!doctype html><html lang='en'><head><title>c</title></head><body>cookie page</body></html>");
    }
    if (url === "/sw.js") {
      res.setHeader("content-type", "text/javascript");
      return res.end("self.addEventListener('fetch', () => {});");
    }
    if (url === "/style.css") {
      res.setHeader("content-type", "text/css");
      return res.end("body{font-family:sans-serif;background:#fff;color:#111}");
    }
    if (url === "/css-ok") {
      res.setHeader("content-type", "text/html");
      return res.end('<!doctype html><html lang="en"><head><title>Styled</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head><body><h1>Styled page</h1></body></html>');
    }
    if (url === "/css-blocked") {
      // The stylesheet lives on a port the guard refuses, so it cannot load: the page would render unstyled.
      res.setHeader("content-type", "text/html");
      return res.end(`<!doctype html><html lang="en"><head><title>Unstyled</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="http://127.0.0.1:${secondPort}/style.css"></head><body><h1>Unstyled page</h1></body></html>`);
    }
    res.setHeader("content-type", "text/html");
    res.end(badPage());
  });
  pagePort = main.port;
  baselineBrowsers = isolatedBrowserProcesses();
});

afterAll(async () => {
  await Promise.all(servers.map((s) => new Promise<void>((r) => (s.closeAllConnections(), s.close(() => r())))));
});

const base = () => `http://127.0.0.1:${pagePort}`;
const provider = () => createBrowserAuditProvider({ guard: liveGuard(), allowedPorts: [pagePort, secondPort], navigationTimeoutMs: 30_000 });

/* ---- checks that need no browser: they run even where Chromium is missing ---- */

describe("browser audit provider: refusals before any browser starts", () => {
  const blockAll: UrlGuard = { check: async () => ({ ok: false, reason: "blocked_by_policy", message: "internal address" }) };

  it("refuses non-http schemes and guard-blocked URLs without launching anything", async () => {
    const guarded = createBrowserAuditProvider({ guard: blockAll });
    const { ctx, reserved } = makeCtx();
    for (const url of ["file:///etc/passwd", "ftp://example.test/", "chrome://version", "javascript:alert(1)", "http://169.254.169.254/latest/meta-data/", "http://10.0.0.1/"]) {
      for (const call of [guarded.lighthouse({ url, device: "mobile", runs: 1 }, ctx), guarded.accessibility({ url, device: "mobile" }, ctx), guarded.screenshot({ url, device: "mobile", fullPage: false }, ctx), guarded.renderedHtml({ url, device: "mobile" }, ctx)]) {
        expect(await call, url).toMatchObject({ status: "unavailable", reason: "blocked_by_policy" });
      }
    }
    expect(reserved).toHaveLength(0);
  });

  it("maps a guard DNS failure to upstream_error", async () => {
    const dns: UrlGuard = { check: async () => ({ ok: false, reason: "dns_error", message: "no such host" }) };
    const result = await createBrowserAuditProvider({ guard: dns }).screenshot({ url: "https://nope.example.test/", device: "desktop", fullPage: false }, makeCtx().ctx);
    expect(result).toMatchObject({ status: "unavailable", reason: "upstream_error" });
  });

  it("integration with the real createUrlGuard: the provider and the proxy refuse loopback, metadata, private and mixed answers, resolving each name once", async () => {
    const lookups: string[] = [];
    const answers: Record<string, string[]> = {
      "shop.example.com": ["93.184.216.34", "10.0.0.5"], // one public and one private answer: the whole name is refused
      "intranet.example.com": ["10.1.2.3"],
      "meta.example.com": ["169.254.169.254"],
    };
    const guard = createUrlGuard({
      resolve: async (host) => {
        lookups.push(host);
        return answers[host] ?? [];
      },
    });

    const provider = createBrowserAuditProvider({ guard });
    const { ctx, reserved } = makeCtx();
    for (const url of ["http://127.0.0.1/", "http://[::1]/", "http://169.254.169.254/latest/meta-data/", "http://shop.example.com/", "http://intranet.example.com/", "http://meta.example.com/"]) {
      expect(await provider.screenshot({ url, device: "desktop", fullPage: false }, ctx), url).toMatchObject({ status: "unavailable", reason: "blocked_by_policy" });
    }
    expect(reserved).toHaveLength(0); // refused before any budget was reserved or browser started

    const proxy = await startGuardedProxy({ guard });
    try {
      lookups.length = 0;
      for (const host of ["shop.example.com", "intranet.example.com", "meta.example.com"]) {
        expect(await connectStatus(proxy.port, `${host}:443`), host).toBe(403);
      }
      expect(lookups).toEqual(["shop.example.com", "intranet.example.com", "meta.example.com"]); // one lookup per tunnel, no re-resolution
      expect(await connectStatus(proxy.port, "127.0.0.1:443")).toBe(403);
      expect(await connectStatus(proxy.port, "169.254.169.254:80")).toBe(403);
      expect(proxy.stats()).toMatchObject({ allowed: 0, blocked: 5 });
    } finally {
      await proxy.close();
    }
  });

  it("honours a kill switch and a spend cap before launching a browser", async () => {
    const guard = liveGuard();
    const p = createBrowserAuditProvider({ guard, allowedPorts: [pagePort] });
    const kill = makeCtx({ ok: false, reason: "kill_switch", message: "browser audits are off" });
    expect(await p.lighthouse({ url: base(), device: "mobile", runs: 1 }, kill.ctx)).toMatchObject({ status: "unavailable", reason: "disabled", message: "browser audits are off" });
    expect(await p.screenshot({ url: base(), device: "mobile", fullPage: false }, kill.ctx)).toMatchObject({ status: "unavailable", reason: "disabled" });
    const cap = makeCtx({ ok: false, reason: "daily_cap", message: "cap" });
    expect(await p.accessibility({ url: base(), device: "mobile" }, cap.ctx)).toMatchObject({ status: "unavailable", reason: "budget_exceeded" });
    expect(kill.reserved[0]).toMatchObject({ capability: "lighthouse", estimatedUsd: 0, operation: "lighthouse" });
    // The pre-flight check ran, but the page itself was never requested.
    expect(pageRequests.filter((r) => r.url === "/")).toHaveLength(0);
  });

  it("describes itself without secrets and says it is free", () => {
    const s = createBrowserAuditProvider({ guard: blockAll, env: { PATH: "/usr/bin" } }).status();
    expect(s).toMatchObject({ id: "browser-local", capability: "lighthouse", paid: false });
    expect(s.costModel).toContain("Free");
    expect(s.missing.every((m) => /^[A-Z_]+$/.test(m))).toBe(true);
  });

  it("reports unsupported, not a crash, when no browser can be found", async () => {
    const p = createBrowserAuditProvider({ guard: liveGuard(), allowedPorts: [pagePort], env: { PATH: "/nonexistent", PLAYWRIGHT_BROWSERS_PATH: "/nonexistent", HOME: "/nonexistent" }, executablePath: undefined });
    const status = p.status();
    if (status.configured) return; // a Chromium is discoverable through Playwright itself on this machine
    expect(status.missing).toEqual(["CHROME_PATH"]);
    expect(await p.screenshot({ url: base(), device: "mobile", fullPage: false }, makeCtx().ctx)).toMatchObject({ status: "unavailable", reason: "unsupported" });
  });
});

describe.skipIf(!chromiumPath)("browser isolation and audits against a real Chromium", () => {
  it("blocks internal sub-resources end to end, whichever layer refuses them, and the page still loads", async () => {
    for (const proxyPorts of [[pagePort, secondPort], [pagePort]]) {
      const guard = liveGuard();
      const proxy = await startGuardedProxy({ guard, allowedPorts: proxyPorts });
      const ib = await launchIsolatedBrowser({ proxyPort: proxy.port });
      const hitsBefore = secondHits.length;
      try {
        const context = await ib.newContext("desktop");
        const page = await context.newPage();
        const response = await page.goto(`${base()}/`, { waitUntil: "load", timeout: 30_000 });
        await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
        expect(response?.status()).toBe(200);
        expect(await page.textContent("h1")).toBe("Live fixture page");
        expect(await page.textContent("#js")).toBe("rendered-by-js"); // JavaScript runs: we measure the rendered site
        const imageState = await page.evaluate(() => Array.from(document.images).map((i) => ({ src: i.src, loaded: i.complete && i.naturalWidth > 0 })));
        expect(imageState.find((i) => i.src.endsWith("/pixel.png"))?.loaded).toBe(true);
        expect(imageState.find((i) => i.src.includes("169.254.169.254"))?.loaded).toBe(false);
        expect(imageState.find((i) => i.src.includes(`:${secondPort}`))?.loaded).toBe(false);

        const stats = proxy.stats();
        expect(stats.blockedHosts).toContain("169.254.169.254");
        expect(stats.blockedHosts).toContain("10.0.0.1"); // the iframe
        expect(stats.blockedHosts).toContain("127.0.0.1"); // the second local port
        expect(stats.blockedTargets).toContain("169.254.169.254:80");
        expect(stats.blockedTargets).toContain(`127.0.0.1:${secondPort}`);
        expect(stats.blocked).toBeGreaterThanOrEqual(3);
        expect(stats.allowed).toBeGreaterThan(0); // loopback traffic to the page itself went through the proxy too
        expect(secondHits.length).toBe(hitsBefore); // the refused server never saw a request
        await context.close();
      } finally {
        await ib.close();
        await proxy.close();
      }
    }
  }, 90_000);

  it("sends the honest bot user agent, a mobile profile, and blocks service workers", async () => {
    const proxy = await startGuardedProxy({ guard: liveGuard(), allowedPorts: [pagePort] });
    const ib = await launchIsolatedBrowser({ proxyPort: proxy.port });
    try {
      expect(ib.userAgent).toBe(`${ib.baseUserAgent} ${BOT_TOKEN}`);
      expect(ib.userAgent.endsWith(" KijaGrowthIntelligenceBot/1.0")).toBe(true);
      const context = await ib.newContext("mobile");
      const page = await context.newPage();
      pageRequests.length = 0;
      await page.goto(`${base()}/`, { waitUntil: "load" }); // this page has a viewport meta tag, so the layout width is the device width
      expect(pageRequests[0].ua).toBe(ib.userAgent);
      const env = await page.evaluate(() => ({ width: innerWidth, dpr: devicePixelRatio, touch: navigator.maxTouchPoints > 0, ua: navigator.userAgent }));
      expect(env).toEqual({ width: 390, dpr: 2, touch: true, ua: ib.userAgent });
      // Playwright implements "block" by making register() a no-op, so the call resolves but nothing is ever registered.
      const registrations = () => page.evaluate(async () => {
        await navigator.serviceWorker.register("/sw.js").catch(() => undefined);
        return (await navigator.serviceWorker.getRegistrations()).length;
      });
      expect(await registrations()).toBe(0);
      await context.close();
      // Control: the same probe does see a registration when service workers are allowed, so a 0 above is meaningful.
      const control = await ib.browser.newContext({ serviceWorkers: "allow" });
      try {
        const controlPage = await control.newPage();
        await controlPage.goto(`${base()}/`, { waitUntil: "load" });
        const count = await controlPage.evaluate(async () => {
          await navigator.serviceWorker.register("/sw.js");
          return (await navigator.serviceWorker.getRegistrations()).length;
        });
        expect(count).toBe(1);
      } finally {
        await control.close();
      }
    } finally {
      await ib.close();
      await proxy.close();
    }
  }, 60_000);

  it("keeps no cookies between runs: every context starts empty", async () => {
    const proxy = await startGuardedProxy({ guard: liveGuard(), allowedPorts: [pagePort] });
    const ib = await launchIsolatedBrowser({ proxyPort: proxy.port });
    try {
      const first = await ib.newContext("desktop");
      const p1 = await first.newPage();
      await p1.goto(`${base()}/cookie`, { waitUntil: "load" });
      pageRequests.length = 0;
      await p1.goto(`${base()}/cookie`, { waitUntil: "load" });
      expect(pageRequests[0].cookie).toContain("sid=abc123"); // control: the same context does send it back
      await first.close();
      const second = await ib.newContext("desktop");
      const p2 = await second.newPage();
      pageRequests.length = 0;
      await p2.goto(`${base()}/cookie`, { waitUntil: "load" });
      expect(pageRequests[0].cookie).toBeUndefined();
      await second.close();
    } finally {
      await ib.close();
      await proxy.close();
    }
  }, 60_000);

  it("takes screenshots with the right viewport, a valid PNG, a matching hash, and a blocked-request note", async () => {
    const p = provider();
    const mobile = await p.screenshot({ url: `${base()}/`, device: "mobile", fullPage: false }, makeCtx().ctx);
    expect(mobile.status).toBe("ok");
    if (mobile.status !== "ok") return;
    const { evidence, bytes } = mobile.data;
    expect(Array.from(bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(evidence).toMatchObject({ device: "mobile", url: `${base()}/`, width: 780, height: 1688, fullPage: false, capturedAt: NOW, bytes: bytes.length, viewport: { width: 390, height: 844, deviceScaleFactor: 2 } });
    expect(evidence.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect("storageKey" in evidence).toBe(false);
    expect(mobile.provenance).toMatchObject({ mode: "live", provider: "playwright-local", device: "mobile" });
    expect(mobile.provenance.note).toMatch(/refused \d+ requests? to internal or disallowed addresses/);

    const desktop = await p.screenshot({ url: `${base()}/`, device: "desktop", fullPage: false }, makeCtx().ctx);
    if (desktop.status !== "ok") throw new Error("expected ok");
    expect(desktop.data.evidence).toMatchObject({ width: 1440, height: 900, viewport: { width: 1440, height: 900, deviceScaleFactor: 1 } });
  }, 90_000);

  it("caps a full-page screenshot at 9000 px", async () => {
    const result = await provider().screenshot({ url: `${base()}/tall`, device: "desktop", fullPage: true }, makeCtx().ctx);
    if (result.status !== "ok") throw new Error("expected ok");
    expect(result.data.evidence).toMatchObject({ fullPage: true, width: 1440, height: 9000 });
    const short = await provider().screenshot({ url: `${base()}/cookie`, device: "desktop", fullPage: true }, makeCtx().ctx);
    if (short.status !== "ok") throw new Error("expected ok");
    expect(short.data.evidence.height).toBeGreaterThanOrEqual(900);
    expect(short.data.evidence.height).toBeLessThan(9000);
  }, 90_000);

  it("runs axe and finds the deliberate violations", async () => {
    const result = await provider().accessibility({ url: `${base()}/`, device: "desktop" }, makeCtx().ctx);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const a = result.data;
    expect(a).toMatchObject({ engine: "axe-core", device: "desktop", url: `${base()}/`, note: "Automated testing finds a subset of accessibility issues. It is not proof of WCAG conformance." });
    expect(a.engineVersion).toMatch(/^\d+\.\d+\.\d+/);
    expect(a.violations.length).toBeGreaterThanOrEqual(1);
    const imageAlt = a.violations.find((v) => v.id === "image-alt");
    expect(imageAlt).toBeDefined();
    expect(imageAlt?.impact).toBe("critical");
    expect(imageAlt?.nodes).toBeGreaterThanOrEqual(1);
    expect(imageAlt?.help.length).toBeGreaterThan(0);
    expect(imageAlt?.helpUrl).toMatch(/^https:\/\//);
    expect(imageAlt?.wcag).toContain("wcag2a");
    expect(imageAlt?.sampleSelectors.length).toBeGreaterThanOrEqual(1);
    expect(imageAlt?.sampleSelectors.length).toBeLessThanOrEqual(3);
    expect(a.passes).toBeGreaterThan(0);
    expect(a.inapplicable).toBeGreaterThan(0);
    expect(a.incomplete).toBeGreaterThanOrEqual(0);
    expect(result.provenance).toMatchObject({ mode: "live", provider: "axe-local", device: "desktop" });
    expect(result.provenance.note).toMatch(/refused/);
  }, 90_000);

  it("returns the rendered HTML with the JavaScript-added content, the final URL and the status", async () => {
    const result = await provider().renderedHtml({ url: `${base()}/`, device: "mobile" }, makeCtx().ctx);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.data.status).toBe(200);
    expect(result.data.finalUrl).toBe(`${base()}/`);
    expect(result.data.html).toContain("rendered-by-js");
    expect(result.data.html).toContain("Live fixture page");
  }, 60_000);

  it("refuses a redirect into an internal address or a refused port, and never contacts it", async () => {
    const hitsBefore = secondHits.length;
    const p = provider();
    expect(await p.renderedHtml({ url: `${base()}/redirect-internal`, device: "desktop" }, makeCtx().ctx)).toMatchObject({ status: "unavailable", reason: "blocked_by_policy" });
    expect(await p.screenshot({ url: `${base()}/redirect-second-port`, device: "desktop", fullPage: false }, makeCtx().ctx)).toMatchObject({ status: "unavailable", reason: "blocked_by_policy" });
    expect(await p.accessibility({ url: `${base()}/redirect-second-port`, device: "desktop" }, makeCtx().ctx)).toMatchObject({ status: "unavailable", reason: "blocked_by_policy" });
    expect(secondHits.length).toBe(hitsBefore);
  }, 90_000);

  it("reports a site's own 403 as blocked_by_site and does not work around it", async () => {
    const p = provider();
    expect(await p.screenshot({ url: `${base()}/forbidden`, device: "desktop", fullPage: false }, makeCtx().ctx)).toMatchObject({ status: "unavailable", reason: "blocked_by_site" });
    expect(await p.renderedHtml({ url: `${base()}/forbidden`, device: "desktop" }, makeCtx().ctx)).toMatchObject({ status: "unavailable", reason: "blocked_by_site" });
  }, 60_000);

  it("cancels cleanly when the signal aborts, and the browser is gone by the time the call returns", async () => {
    // Two abort times so that at least one lands after the browser exists: an abort handler and the
    // cleanup block both close the browser, and the call must not return until the process has exited.
    for (const delayMs of [300, 700]) {
      const controller = new AbortController();
      const pending = provider().screenshot({ url: `${base()}/`, device: "desktop", fullPage: false }, makeCtx(undefined, controller.signal).ctx);
      setTimeout(() => controller.abort(), delayMs);
      const result = await pending;
      expect(["error", "ok"]).toContain(result.status); // aborted mid-flight or already finished, never a throw or a hang
      if (result.status === "error") expect(result.message).toBe("Cancelled");
      expect(isolatedBrowserProcesses()).toBe(baselineBrowsers);
    }
  }, 60_000);

  it("runs one Lighthouse pass through the isolated browser, honestly labelled, while the page's internal requests stay blocked", async () => {
    const hitsBefore = secondHits.length;
    pageRequests.length = 0;
    const result = await provider().lighthouse({ url: `${base()}/`, device: "mobile", runs: 1 }, makeCtx().ctx);
    if (result.status !== "ok") throw new Error(`lighthouse did not complete: ${JSON.stringify(result)}`);
    const lab = result.data;
    expect(lab).toMatchObject({ source: "lighthouse-local", device: "mobile", url: `${base()}/`, runs: 1, aggregate: "single" });
    expect(lab.lighthouseVersion).toMatch(/^13\./);
    expect(lab.conditions).toMatchObject({ formFactor: "mobile", throttling: "simulated slow 4G, 4x CPU slowdown", cpuSlowdown: 4 });
    expect(lab.conditions.userAgent).toContain(BOT_TOKEN);
    for (const score of Object.values(lab.scores)) {
      expect(score).not.toBeNull();
      expect(score as number).toBeGreaterThanOrEqual(0);
      expect(score as number).toBeLessThanOrEqual(100);
    }
    expect(lab.scores.accessibility as number).toBeLessThan(100); // the missing alt text and low contrast cost points
    expect(lab.metrics.fcpMs).toBeGreaterThan(0);
    expect(lab.metrics.lcpMs).toBeGreaterThan(0);
    expect(lab.transfer.requests).toBeGreaterThan(0);
    expect(result.provenance).toMatchObject({ mode: "live", provider: "lighthouse-local", device: "mobile" });
    expect(result.provenance.method).toContain("slow 4G");
    expect(result.provenance.note).toMatch(/refused/);
    expect(pageRequests.some((r) => r.url === "/" && r.ua?.includes(BOT_TOKEN))).toBe(true);
    expect(secondHits.length).toBe(hitsBefore);
  }, 120_000);

  it("leaves no browser process behind after any of the calls above", () => {
    expect(isolatedBrowserProcesses()).toBe(baselineBrowsers);
  });

  it("refuses to report a screenshot or accessibility result for a page whose stylesheet could not load", async () => {
    const p = provider();
    const shot = await p.screenshot({ url: `${base()}/css-blocked`, device: "desktop", fullPage: false }, makeCtx().ctx);
    expect(shot).toMatchObject({ status: "unavailable", reason: "upstream_error" });
    if (shot.status === "unavailable") {
      expect(shot.message).toMatch(/stylesheet/);
      expect(shot.message).toMatch(/discarded/);
    }
    const a11y = await p.accessibility({ url: `${base()}/css-blocked`, device: "desktop" }, makeCtx().ctx);
    expect(a11y).toMatchObject({ status: "unavailable", reason: "upstream_error" });
  });

  it("still reports a page whose stylesheet loaded", async () => {
    const result = await provider().screenshot({ url: `${base()}/css-ok`, device: "desktop", fullPage: false }, makeCtx().ctx);
    expect(result.status).toBe("ok");
  });
});
