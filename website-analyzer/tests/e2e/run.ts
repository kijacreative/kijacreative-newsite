/**
 * Browser end-to-end checks against a real production server.
 *
 *   npm run build && npm run e2e          (the build must exist; add --build to build first)
 *
 * What it does: starts `next start` on a free port with a throwaway database, drives the public pages in a
 * real Chromium at desktop and phone widths, and exits non-zero if anything fails. It needs no API key and
 * spends nothing. It reads no business site except one address that cannot exist, to prove a failed scan is
 * reported honestly.
 *
 * It is not part of `npm test` because it needs a build and a browser. CI should run it after the build.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { findChromium, shouldDisableSandbox } from "../../src/engine/browser/launch";
import { pilotInputs, seedStudio, studioChecks, verifyAudit } from "./studio";

const ROOT = join(__dirname, "..", "..");
const failures: string[] = [];
let passed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(`${name}${detail ? ` (${detail})` : ""}`);
    console.log(`  FAIL ${name}${detail ? ` (${detail})` : ""}`);
  }
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });

async function waitFor(url: string, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Server did not start at ${url}`);
}

function build() {
  // The Next command line prints a notice and stops the first time it runs; a second run proceeds.
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = spawnSync("npx", ["next", "build"], { cwd: ROOT, stdio: "inherit" });
    if (r.status === 0) return;
  }
  throw new Error("next build failed");
}

const PAGES = ["/", "/methodology", "/privacy", "/bot", "/embed"] as const;

async function main() {
  if (process.argv.includes("--build")) build();
  if (!existsSync(join(ROOT, ".next", "BUILD_ID"))) throw new Error("No production build found. Run `npm run build` first, or pass --build.");
  const chromePath = findChromium();
  if (!chromePath) throw new Error("No Chromium found. Set CHROME_PATH or install Playwright's browser.");

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  // The only screenshots are of the studio, which shows a saved private report: a missing value must not become a directory name.
  const shotsIndex = process.argv.indexOf("--shots");
  const shots = shotsIndex >= 0 ? process.argv[shotsIndex + 1] : undefined;
  if (process.argv.some((a) => a.startsWith("--shots=")) || (shotsIndex >= 0 && (!shots || shots.startsWith("--")))) throw new Error("--shots needs a directory, as in `--shots <dir>` (keep it out of git: the screenshots show the saved report)");
  let studioSkipped = false;
  const dataDir = mkdtempSync(join(tmpdir(), "kgi-e2e-"));
  const scratch = mkdtempSync(join(tmpdir(), "kgi-e2e-files-"));
  let server: ChildProcess | undefined;
  let browser: Browser | undefined;
  let hostServer: http.Server | undefined;
  const serverLog: string[] = [];

  try {
    // Staff accounts and a saved report go in through the command-line tool, before the server opens the database.
    // The snapshot and its candidate list are kept privately, not in this public repository, so without copies
    // (KIJA_PILOT_SNAPSHOT and KIJA_PILOT_CANDIDATES) the studio checks are skipped, and the run says so rather than passing silently.
    const studioChecked = pilotInputs(ROOT) === "ready";
    if (studioChecked) {
      console.log("Preparing the studio: four staff accounts and a saved report");
      seedStudio(ROOT, dataDir, join(scratch, "pilot.report.json"));
    } else {
      studioSkipped = true;
      console.log("SKIPPED: the studio checks need a saved snapshot and its candidate list. Set both KIJA_PILOT_SNAPSHOT (a pilot.analyses.json or .gz) and KIJA_PILOT_CANDIDATES (a candidates .json); neither is stored in this repository.");
    }

    server = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], {
      cwd: ROOT,
      env: { ...process.env, PGLITE_DATA_DIR: dataDir, PUBLIC_BASE_URL: base, IP_HASH_SALT: "e2e-salt", EMBED_ALLOWED_ORIGINS: "https://kijacreative.com https://www.kijacreative.com", MOCK_SOURCES: "" },
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group, so the whole tree (npx, then the Next server it starts) can be stopped together.
      detached: true,
    });
    server.stdout?.on("data", (d) => serverLog.push(String(d)));
    server.stderr?.on("data", (d) => serverLog.push(String(d)));
    await waitFor(`${base}/api/health`, 90_000);

    browser = await chromium.launch({ executablePath: chromePath, args: shouldDisableSandbox() ? ["--no-sandbox"] : [] });

    // ---------------------------------------------------------------- headers
    console.log("\nHeaders");
    const head = async (path: string) => (await fetch(base + path, { redirect: "manual" })).headers;
    for (const p of ["/", "/methodology", "/privacy", "/bot"]) {
      const h = await head(p);
      check(`${p} refuses framing`, h.get("x-frame-options") === "DENY" && /frame-ancestors 'none'/.test(h.get("content-security-policy") ?? ""));
      check(`${p} is indexable`, !h.get("x-robots-tag"));
    }
    const embedHeaders = await head("/embed");
    check("/embed allows only the listed origins", embedHeaders.get("content-security-policy") === "frame-ancestors https://kijacreative.com https://www.kijacreative.com", embedHeaders.get("content-security-policy") ?? "none");
    check("/embed is noindex and uncached", /noindex/.test(embedHeaders.get("x-robots-tag") ?? "") && /no-store/.test(embedHeaders.get("cache-control") ?? ""));
    const scanHeaders = await head("/scan/not-a-real-token-0123456789abcdef");
    check("a result page is never cached, never indexed, never leaks its address", /no-store/.test(scanHeaders.get("cache-control") ?? "") && /noindex/.test(scanHeaders.get("x-robots-tag") ?? "") && scanHeaders.get("referrer-policy") === "no-referrer");
    const robots = await (await fetch(`${base}/robots.txt`)).text();
    check("robots.txt keeps results, reports, the embed and the API out", ["/scan/", "/r/", "/embed", "/api/"].every((p) => robots.includes(`Disallow: ${p}`)));
    const sitemap = await (await fetch(`${base}/sitemap.xml`)).text();
    // The host in the sitemap is whatever PUBLIC_BASE_URL was when the app was built, so check paths only.
    const sitemapPaths = [...sitemap.matchAll(/<loc>https?:\/\/[^/<]+(\/[^<]*)<\/loc>/g)].map((m) => m[1]);
    check("the sitemap lists the four public pages and no result, report, embed or API", JSON.stringify([...sitemapPaths].sort()) === JSON.stringify(["/", "/bot", "/methodology", "/privacy"]), sitemapPaths.join(" "));

    // ---------------------------------------------------------------- pages at two widths
    for (const [label, viewport] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 780 }]] as const) {
      console.log(`\nPages (${label})`);
      const ctx = await browser.newContext({ viewport });
      for (const path of PAGES) {
        const page = await ctx.newPage();
        const errors: string[] = [];
        page.on("pageerror", (e) => errors.push(e.message));
        page.on("console", (m) => {
          // A missing favicon is a known gap and is reported in docs/known-limitations.md.
          if (m.type() === "error" && !/favicon|Failed to load resource/i.test(m.text())) errors.push(m.text());
        });
        const res = await page.goto(base + path, { waitUntil: "networkidle" });
        check(`${path} loads`, res?.status() === 200, String(res?.status()));
        check(`${path} has no script errors`, errors.length === 0, errors.join(" | ").slice(0, 200));
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        check(`${path} does not scroll sideways`, overflow <= 0, `${overflow}px`);
        check(`${path} has one h1 or is the bare embed`, path === "/embed" || (await page.locator("h1").count()) === 1);
        await page.close();
      }
      await ctx.close();
    }

    // ---------------------------------------------------------------- accessibility (axe-core)
    console.log("\nAccessibility (axe-core, serious and critical only)");
    const axeSource = readFileSync(require.resolve("axe-core"), "utf8");
    const actx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    for (const path of PAGES) {
      const page = await actx.newPage();
      await page.goto(base + path, { waitUntil: "networkidle" });
      await page.evaluate(axeSource);
      const result = await page.evaluate(async () => {
        const r = await (window as unknown as { axe: { run: () => Promise<{ violations: Array<{ id: string; impact: string | null; nodes: unknown[] }> }> } }).axe.run();
        return r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}(${v.impact}, ${v.nodes.length})`);
      });
      check(`${path} has no serious or critical accessibility violations`, result.length === 0, result.join(", "));
      await page.close();
    }
    await actx.close();

    // ---------------------------------------------------------------- the visitor's journey
    console.log("\nQuick Scan");
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page: Page = await ctx.newPage();
    await page.goto(base + "/", { waitUntil: "networkidle" });
// textContent, not innerText: the display type is set in capitals, and innerText follows the styling.
    check("the headline is on the page as real text", ((await page.locator("h1").textContent()) ?? "").includes("Is your website working as hard as you are?"));
    
    check("the call to action reads Analyze My Website", (await page.getByRole("button", { name: "Analyze My Website" }).count()) >= 1);

    await page.locator('input[name="url"]').first().fill("http://10.0.0.1/");
    await page.getByRole("button", { name: "Analyze My Website" }).first().click();
    await page.locator(".gi-scan__error").first().waitFor({ timeout: 15_000 });
    check("an IP address is refused in plain words, on the same page", /not an IP/i.test(await page.locator(".gi-scan__error").first().innerText()) && new URL(page.url()).pathname === "/");

    await page.locator('input[name="url"]').first().fill("this-business-does-not-exist-kija-e2e.com");
    await Promise.all([page.waitForURL(/\/scan\//, { timeout: 30_000 }), page.getByRole("button", { name: "Analyze My Website" }).first().click()]);
    check("a valid address moves to a private result page", /\/scan\/[A-Za-z0-9_-]{30,}$/.test(page.url()));
    await page.getByRole("heading", { name: /We could not finish this one/ }).waitFor({ timeout: 90_000 });
    const body = await page.locator("main").innerText();
    check("a site that cannot be read is reported honestly, in plain language", /could not|cannot|not find/i.test(body) && !/ENOTFOUND|getaddrinfo|ECONN/i.test(body));
    check("the failure invents no score and no report", !/\b\d{1,3}\s*\/\s*100\b/.test(body));
    await ctx.close();

    // ---------------------------------------------------------------- the embed in a page that is not on the list
    console.log("\nEmbedding");
    hostServer = http.createServer((_req, res) => {
      res.setHeader("content-type", "text/html");
      res.end(`<!doctype html><title>host</title><h1>Host page</h1><iframe id="f" src="${base}/embed" style="width:600px;height:200px"></iframe>`);
    });
    await new Promise<void>((r) => hostServer!.listen(0, "127.0.0.1", r));
    const hostPort = (hostServer.address() as net.AddressInfo).port;
    const ectx = await browser.newContext();
    const epage = await ectx.newPage();
    const refusals: string[] = [];
    epage.on("console", (m) => {
      if (/frame-ancestors|Refused to frame|violates the following Content Security Policy/i.test(m.text())) refusals.push(m.text());
    });
    await epage.goto(`http://127.0.0.1:${hostPort}/`, { waitUntil: "load" });
    await epage.waitForTimeout(1500);
    const rendered = (await Promise.all(epage.frames().filter((f) => f.url().includes("/embed")).map((f) => f.locator("form").count()))).some((n) => n > 0);
    check("a page that is not on the list cannot frame the embed", !rendered && refusals.length > 0, refusals[0]?.slice(0, 120) ?? "no refusal logged");
    await ectx.close();

    if (studioChecked) await studioChecks({ browser, base, check, axeSource, shots });
  } finally {
    await browser?.close().catch(() => undefined);
    hostServer?.close();
    if (server?.pid) {
      // Signalling only the npx wrapper leaves the Next server running, holding the database and the port. Stop the group.
      const pid = server.pid;
      const alive = () => {
        try {
          process.kill(-pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        // already gone
      }
      for (let waited = 0; alive() && waited < 8000; waited += 100) await new Promise((r) => setTimeout(r, 100));
      if (alive()) process.kill(-pid, "SIGKILL");
    }
    await new Promise((r) => setTimeout(r, 500));
    // The server has let go of the database. Every action the run took must still verify in the audit log.
    if (server && !failures.some((f) => /^Preparing/.test(f))) {
      const audit = verifyAudit(ROOT, dataDir);
      check("the audit log's hash chain is intact after everything the run did", audit.ok, audit.text);
    }
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(scratch, { recursive: true, force: true });
    if (failures.length) console.log("\nServer log (tail):\n" + serverLog.join("").split("\n").slice(-15).join("\n"));
  }

  console.log(`\n${passed} passed, ${failures.length} failed${studioSkipped ? " (studio checks skipped: see above)" : ""}`);
  if (failures.length) {
    console.log("Failures:\n- " + failures.join("\n- "));
    process.exit(1);
  }
  // Nothing is left to wait for; do not let an open handle keep the process (and a CI job) hanging.
  process.exit(0);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
