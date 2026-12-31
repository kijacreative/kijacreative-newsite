import { accessSync, constants as fsConstants, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { Browser, BrowserContext } from "playwright-core";
import { BOT_TOKEN } from "../brand";
import type { Device } from "../core/evidence-kinds";

/**
 * Launches Chromium so that it can only reach the network through the guarded
 * proxy. The browser is for observation: it navigates and reads. It never clicks,
 * submits forms, keeps cookies between runs, runs service workers, downloads files
 * or holds permissions.
 */

export { BOT_TOKEN };

export type DeviceProfile = { viewport: { width: number; height: number }; deviceScaleFactor: number; isMobile: boolean; hasTouch: boolean };

export const DEVICE_PROFILES: Record<Device, DeviceProfile> = {
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
};

type PlaywrightModule = typeof import("playwright-core");
type Env = Record<string, string | undefined>;

function loadPlaywright(): PlaywrightModule {
  // Loaded lazily and by name so no bundler ever pulls Playwright into app code.
  return createRequire(import.meta.url)("playwright-core") as PlaywrightModule;
}

function isExecutable(file: string | undefined | null): file is string {
  if (!file) return false;
  try {
    accessSync(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Candidate roots that hold Playwright browser downloads, most specific first. */
function browserRoots(env: Env): string[] {
  const roots = [env.PLAYWRIGHT_BROWSERS_PATH, "/opt/pw-browsers", path.join(os.homedir(), ".cache", "ms-playwright")];
  return roots.filter((r): r is string => !!r && r !== "0");
}

/** Scans each browser root for a chromium revision folder holding a chrome-linux build, newest first. */
function globChromium(env: Env): string | null {
  for (const root of browserRoots(env)) {
    let entries: string[];
    try {
      entries = readdirSync(root);
    } catch {
      continue;
    }
    const dirs = entries
      .filter((e) => /^chromium(-\d+)?$/.test(e))
      .sort((a, b) => Number(b.split("-")[1] ?? 0) - Number(a.split("-")[1] ?? 0));
    for (const dir of dirs) {
      const base = path.join(root, dir);
      let subs: string[] = [];
      try {
        subs = readdirSync(base).filter((s) => s.startsWith("chrome-linux"));
      } catch {
        // `chromium` can itself be a symlink to the binary
        if (isExecutable(base)) return base;
        continue;
      }
      for (const sub of subs) {
        const candidate = path.join(base, sub, "chrome");
        if (isExecutable(candidate)) return candidate;
      }
    }
  }
  return null;
}

/**
 * Finds a Chromium binary: env CHROME_PATH, then Playwright's own resolution,
 * then a glob of known install locations. Returns null when none is usable.
 */
export function findChromium(env: Env = process.env): string | null {
  if (isExecutable(env.CHROME_PATH)) return env.CHROME_PATH;
  try {
    const own = loadPlaywright().chromium.executablePath();
    if (isExecutable(own)) return own;
  } catch {
    // Playwright cannot locate a browser; fall through to the glob.
  }
  return globChromium(env);
}

function isRoot(): boolean {
  return typeof process.getuid === "function" && process.getuid() === 0;
}

/** The sandbox stays on unless GI_BROWSER_NO_SANDBOX is exactly 1, or the process runs as root (which cannot use it). */
export function shouldDisableSandbox(env: Env = process.env): boolean {
  return isRoot() || env.GI_BROWSER_NO_SANDBOX === "1";
}

/** Chromium never needs our secrets. Names that look like credentials are not inherited. */
const SECRET_NAME = /(key|secret|token|password|passwd|credential|database_url|dsn|auth|proxy)/i;
function browserEnv(env: Env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !SECRET_NAME.test(k)) out[k] = v;
  return out;
}

/**
 * The only recommended arguments taken from a hosted package, matched by exact text. Both only change how a page is
 * drawn or cached. Everything else the package sends is refused, including: --no-sandbox and --headless (decided here);
 * --no-zygote (the package source gives no reason for it, so the default is kept); --disable-setuid-sandbox (a root-only
 * workaround, and root is handled by shouldDisableSandbox); --disable-web-security, --allow-running-insecure-content,
 * --disable-site-isolation-trials and --disable-features (site isolation); --enable-features; and the SwiftShader WebGL
 * fallback (--enable-unsafe-swiftshader). A new flag in a future package version is refused until it is added here.
 */
const PACKAGE_ARG_ALLOWLIST: ReadonlySet<string> = new Set([
  // Same glyph rendering on every run, so screenshots and rendered text compare from one scan to the next.
  "--font-render-hinting=none",
  // Caps the disk cache of the short-lived profile.
  "--disk-cache-size=33554432",
]);

export function chromiumArgs(opts: { proxyPort: number; noSandbox: boolean; remoteDebuggingPort?: number; extra?: readonly string[] }): string[] {
  const args = [
    `--proxy-server=http://127.0.0.1:${opts.proxyPort}`,
    // The default bypass list skips loopback and link-local; `<-loopback>` removes that so they go through the proxy too.
    "--proxy-bypass-list=<-loopback>",
    // Belt and braces: the browser itself resolves no names. Everything must be named to the proxy, which resolves through the guard.
    "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
    "--disable-dev-shm-usage",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--disable-background-networking",
    "--disable-extensions",
    "--mute-audio",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-sync",
    "--disable-component-update",
    "--disable-domain-reliability",
    "--disable-client-side-phishing-detection",
    "--no-pings",
  ];
  // Recommended args from a hosted Chromium package are refused unless they are on PACKAGE_ARG_ALLOWLIST, matched exactly.
  for (const a of opts.extra ?? []) if (PACKAGE_ARG_ALLOWLIST.has(a) && !args.includes(a)) args.push(a);
  if (opts.noSandbox) args.push("--no-sandbox");
  if (opts.remoteDebuggingPort !== undefined) args.push(`--remote-debugging-port=${opts.remoteDebuggingPort}`);
  return args;
}

/** Asks the OS for a free loopback port (used for the Lighthouse remote-debugging connection). */
export function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error("No free port"))));
    });
  });
}

export type IsolatedBrowserOptions = {
  proxyPort: number;
  executablePath?: string;
  /** Opens Chromium's DevTools port on 127.0.0.1 so the Lighthouse API can attach. */
  remoteDebuggingPort?: number;
  /** Recommended launch arguments from a hosted Chromium package. Merged by chromiumArgs; see there for what is refused. */
  extraArgs?: readonly string[];
  env?: Env;
};

export type IsolatedBrowser = {
  browser: Browser;
  executablePath: string;
  /** Chromium version string, e.g. "158.0.8127.88". */
  version: string;
  /** The browser's default user agent plus our bot token. */
  userAgent: string;
  /** Default user agent without the bot token. */
  baseUserAgent: string;
  debuggingPort?: number;
  /** A fresh, empty context (no cookies, storage or cache from any earlier run). */
  newContext(device: Device): Promise<BrowserContext>;
  close(): Promise<void>;
};

export class BrowserUnavailableError extends Error {}

/** Closes the browser and waits for its process to exit, but never for more than 10 seconds. */
async function shutDown(browser: Browser): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, 10_000);
  });
  try {
    await Promise.race([browser.close().catch(() => undefined), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/** The start-up probe must answer within this long, so a browser that stalls fails the launch instead of the scan. */
const PROBE_MS = 15_000;

async function readBaseUserAgent(browser: Browser): Promise<string> {
  const probe = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
  try {
    const page = await probe.newPage();
    return await page.evaluate(() => navigator.userAgent);
  } finally {
    await probe.close().catch(() => undefined);
  }
}

/**
 * Reads the browser's default user agent from an about:blank page. No network is involved. Rejects if the browser does
 * not answer within `ms`; the caller then closes the browser, which ends the pending probe.
 */
export async function probeUserAgent(browser: Browser, ms: number = PROBE_MS): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`The browser did not answer its start-up probe within ${ms / 1000} seconds.`)), ms);
  });
  try {
    return await Promise.race([readBaseUserAgent(browser), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export async function launchIsolatedBrowser(opts: IsolatedBrowserOptions): Promise<IsolatedBrowser> {
  const env = opts.env ?? process.env;
  const executablePath = opts.executablePath ?? findChromium(env);
  if (!executablePath) throw new BrowserUnavailableError("No Chromium binary was found. Set CHROME_PATH or install a Playwright Chromium.");
  const noSandbox = shouldDisableSandbox(env);
  if (noSandbox && isRoot()) console.warn("[browser] Running as root turns the Chromium sandbox off. Run the browser worker as an unprivileged user where you can.");
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    chromiumSandbox: !noSandbox,
    args: chromiumArgs({ proxyPort: opts.proxyPort, noSandbox, remoteDebuggingPort: opts.remoteDebuggingPort, extra: opts.extraArgs }),
    env: browserEnv(env),
    timeout: 30_000,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
  let closing: Promise<void> | undefined;
  try {
    const baseUserAgent = await probeUserAgent(browser);
    const userAgent = `${baseUserAgent} ${BOT_TOKEN}`;
    return {
      browser,
      executablePath,
      version: browser.version(),
      userAgent,
      baseUserAgent,
      debuggingPort: opts.remoteDebuggingPort,
      newContext: (device) => {
        const profile = DEVICE_PROFILES[device];
        return browser.newContext({
          userAgent,
          viewport: profile.viewport,
          deviceScaleFactor: profile.deviceScaleFactor,
          isMobile: profile.isMobile,
          hasTouch: profile.hasTouch,
          javaScriptEnabled: true,
          serviceWorkers: "block",
          acceptDownloads: false,
          permissions: [],
          locale: "en-US",
          ignoreHTTPSErrors: false,
          bypassCSP: false,
        });
      },
      // Idempotent: an abort handler and a finally block may both call close(), and the second caller
      // must wait for the same shutdown instead of returning while the browser is still exiting.
      close: () => (closing ??= shutDown(browser)),
    };
  } catch (e) {
    await browser.close().catch(() => undefined);
    throw e;
  }
}
