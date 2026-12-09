/**
 * Browser checks for the private studio. Called from run.ts with the running server's address.
 *
 * The database is prepared before the server starts, through the same command-line tool a person would use
 * (scripts/studio.ts): four staff accounts of different roles and a saved pilot report as a draft.
 * Then a real Chromium signs in as each of them. Nothing here spends money, sends anything or reads another site.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";

type Check = (name: string, ok: boolean, detail?: string) => void;

export const PERSONAS = {
  owner: { email: "owner@e2e.kija.test", name: "Olive Owner", role: "owner", password: "correct horse battery staple", ip: "198.51.100.10" },
  sales: { email: "sam@e2e.kija.test", name: "Sam Sales", role: "sales", password: "purple mountain river lantern", ip: "198.51.100.11" },
  viewer: { email: "vic@e2e.kija.test", name: "Vic Viewer", role: "viewer", password: "quiet harbour morning window", ip: "198.51.100.12" },
  lock: { email: "lou@e2e.kija.test", name: "Lou Locked", role: "viewer", password: "silver garden thunder pencil", ip: "198.51.100.13" },
} as const;
type Persona = keyof typeof PERSONAS;

/**
 * The inputs the studio checks need: a saved measurement snapshot (pilot.analyses.json or a .gz of it, made by
 * scripts/run-pilot.ts) and the candidate list that run used. Both are kept privately, not in this public repository:
 * point KIJA_PILOT_SNAPSHOT and KIJA_PILOT_CANDIDATES at copies to run the studio checks. Without them run.ts skips the
 * checks and says so.
 */
const envPath = (root: string, name: string): string => {
  const p = process.env[name] ?? "";
  return p === "" || isAbsolute(p) ? p : join(root, p);
};
export const pilotSnapshotPath = (root: string): string => envPath(root, "KIJA_PILOT_SNAPSHOT");
export const pilotCandidatesPath = (root: string): string => envPath(root, "KIJA_PILOT_CANDIDATES");
/**
 * "ready" when both inputs are set and exist, "absent" when neither is set (the checks are skipped). A half-set or
 * mistyped configuration throws, so a typo cannot quietly skip the studio checks. Relative values resolve against
 * the website-analyzer directory.
 */
export function pilotInputs(root: string): "ready" | "absent" {
  const inputs = [["KIJA_PILOT_SNAPSHOT", pilotSnapshotPath(root)], ["KIJA_PILOT_CANDIDATES", pilotCandidatesPath(root)]] as const;
  const unset = inputs.filter(([, p]) => p === "").map(([name]) => name);
  if (unset.length === inputs.length) return "absent";
  if (unset.length) throw new Error(`${unset.join(" and ")} must be set too: the studio checks need both KIJA_PILOT_SNAPSHOT and KIJA_PILOT_CANDIDATES`);
  for (const [name, p] of inputs) if (!existsSync(p)) throw new Error(`${name} is set but there is no file at ${p} (relative paths resolve against ${root})`);
  return "ready";
}

/** Creates the accounts and stores the saved report. Run once, before the server opens the database. */
export function seedStudio(root: string, dataDir: string, reportJsonPath: string): void {
  const env = { ...process.env, PGLITE_DATA_DIR: dataDir, DATABASE_URL: "" };
  const studio = (args: string[], input?: string) => {
    const r = spawnSync("npm", ["run", "-s", "studio", "--", ...args], { cwd: root, env, input, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`studio ${args[0]} failed: ${(r.stderr || r.stdout).slice(0, 600)}`);
    return r.stdout;
  };
  for (const p of Object.values(PERSONAS)) studio(["create-staff", "--email", p.email, "--name", p.name, "--role", p.role, "--password-stdin"], p.password);
  const rebuilt = spawnSync("npx", ["tsx", "scripts/rebuild-pilot.ts", pilotSnapshotPath(root), "--candidates", pilotCandidatesPath(root), "--out", reportJsonPath], { cwd: root, encoding: "utf8" });
  if (rebuilt.status !== 0) throw new Error(`rebuild-pilot failed: ${rebuilt.stderr.slice(0, 600)}`);
  // The studio keeps the internal sales brief, so it imports the full document, not the copy made for the client.
  const out = studio(["import-report", reportJsonPath.replace(/\.json$/, ".internal.json")]);
  if (!/Stored as a draft/.test(out)) throw new Error(`import-report said: ${out}`);
}

/** After the server has stopped: the audit log's hash chain must still verify. */
export function verifyAudit(root: string, dataDir: string): { ok: boolean; text: string } {
  const r = spawnSync("npm", ["run", "-s", "studio", "--", "verify-audit"], { cwd: root, env: { ...process.env, PGLITE_DATA_DIR: dataDir, DATABASE_URL: "" }, encoding: "utf8" });
  return { ok: r.status === 0 && /intact/.test(r.stdout), text: (r.stdout + r.stderr).trim() };
}

export async function studioChecks(args: { browser: Browser; base: string; check: Check; axeSource: string; shots?: string }): Promise<void> {
  const { browser, base, check, axeSource, shots } = args;
  const shot = async (page: Page, name: string) => {
    if (!shots) return;
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
  };
  const newContext = (persona: Persona, width = 1280): Promise<BrowserContext> =>
    // A distinct forwarded address per person, so one person's sign-in attempts never count against another's.
    browser.newContext({ viewport: { width, height: 800 }, extraHTTPHeaders: { "x-forwarded-for": PERSONAS[persona].ip } });

  async function signIn(page: Page, persona: Persona, opts: { next?: string; password?: string } = {}) {
    const p = PERSONAS[persona];
    await page.goto(`${base}/studio/login${opts.next ? `?next=${encodeURIComponent(opts.next)}` : ""}`, { waitUntil: "networkidle" });
    await page.getByLabel("Email").fill(p.email);
    await page.getByLabel("Password").fill(opts.password ?? p.password);
    await Promise.all([page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/studio/login")), page.getByRole("button", { name: "Sign in" }).click()]);
  }
  const signedIn = async (page: Page) => {
    await page.waitForURL((u) => !u.pathname.startsWith("/studio/login"), { timeout: 20_000 });
    return true;
  };
  const axe = async (page: Page) => {
    await page.evaluate(axeSource);
    return page.evaluate(async () => {
      const r = await (window as unknown as { axe: { run: () => Promise<{ violations: Array<{ id: string; impact: string | null; nodes: unknown[] }> }> } }).axe.run();
      return r.violations.filter((v) => v.impact === "serious" || v.impact === "critical").map((v) => `${v.id}(${v.impact}, ${v.nodes.length})`);
    });
  };
  const noSideScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  /** Names what pokes out past the right edge, so a failure says where to look. */
  const poking = (page: Page) =>
    page.evaluate(() => {
      const w = document.documentElement.clientWidth;
      return [...document.querySelectorAll("body *")]
        .filter((e) => e.getBoundingClientRect().right > w + 0.5)
        .slice(0, 6)
        .map((e) => `${e.tagName.toLowerCase()}.${String(e.getAttribute("class") ?? "").split(" ")[0]} right=${Math.round(e.getBoundingClientRect().right)} "${(e.textContent ?? "").trim().slice(0, 30)}"`)
        .join(" | ");
    });

  // ------------------------------------------------------------------ the door
  console.log("\nStudio: the door");
  const head = async (path: string, init: RequestInit = {}) => fetch(base + path, { redirect: "manual", ...init });
  const unauth = await head("/studio");
  check("/studio without a session goes to the sign-in page", [302, 307, 308].includes(unauth.status) && /\/studio\/login/.test(unauth.headers.get("location") ?? ""), `${unauth.status} ${unauth.headers.get("location")}`);
  const unauthExport = await head("/studio/leads/export");
  check("the lead export without a session is not served", unauthExport.status !== 200 && !/text\/csv/.test(unauthExport.headers.get("content-type") ?? ""), String(unauthExport.status));
  const loginHeaders = (await head("/studio/login")).headers;
  check("the sign-in page refuses framing, indexing and caching", loginHeaders.get("x-frame-options") === "DENY" && /noindex/.test(loginHeaders.get("x-robots-tag") ?? "") && /no-store/.test(loginHeaders.get("cache-control") ?? ""));

  const forged = await newContext("viewer");
  await forged.addCookies([{ name: "kija_gi_session", value: "A".repeat(43), url: base + "/studio" }]);
  const fp = await forged.newPage();
  await fp.goto(base + "/studio", { waitUntil: "networkidle" });
  check("a forged session cookie is turned back at the page, not just at the proxy", new URL(fp.url()).pathname === "/studio/login", fp.url());
  await forged.close();

  // sign-in page itself, both widths
  for (const [label, width] of [["desktop", 1280], ["phone", 390]] as const) {
    const ctx = await newContext("viewer", width);
    const page = await ctx.newPage();
    await page.goto(base + "/studio/login", { waitUntil: "networkidle" });
    check(`the sign-in page has one heading and does not scroll sideways (${label})`, (await page.locator("h1").count()) === 1 && (await noSideScroll(page)) <= 0);
    check(`the sign-in page has no serious accessibility violation (${label})`, (await axe(page)).length === 0, (await axe(page)).join(", "));
    if (width === 1280) await shot(page, "login");
    await ctx.close();
  }

  // ------------------------------------------------------------------ wrong passwords
  console.log("\nStudio: signing in");
  {
    const ctx = await newContext("viewer");
    const page = await ctx.newPage();
    await signIn(page, "viewer", { password: "definitely not my password" });
    const wrong = (await page.locator("form [role=alert]").innerText()).trim();
    await page.getByLabel("Email").fill("nobody@e2e.kija.test");
    await page.getByLabel("Password").fill("definitely not my password");
    await Promise.all([page.waitForResponse((r) => r.request().method() === "POST"), page.getByRole("button", { name: "Sign in" }).click()]);
    const unknown = (await page.locator("form [role=alert]").innerText()).trim();
    check("a wrong password and an unknown email get the same plain answer", wrong === unknown && /do not match/.test(wrong), `${wrong} / ${unknown}`);
    check("after a refused sign-in the email is still in the box and the password is cleared", (await page.getByLabel("Email").inputValue()) === "nobody@e2e.kija.test" && (await page.getByLabel("Password").inputValue()) === "");
    check("a refused sign-in stays on the sign-in page and sets no cookie", new URL(page.url()).pathname === "/studio/login" && !(await ctx.cookies()).some((c) => c.name === "kija_gi_session"));
    await ctx.close();
  }
  {
    // 8 wrong guesses at one account, then even the right password is refused for a while.
    const ctx = await newContext("lock");
    const page = await ctx.newPage();
    for (let i = 0; i < 8; i++) await signIn(page, "lock", { password: `wrong guess number ${i}` });
    await signIn(page, "lock");
    const text = (await page.locator("form [role=alert]").innerText()).trim();
    check("after repeated wrong guesses the account is locked for a while, even for the right password", /Too many sign-in attempts/.test(text) && new URL(page.url()).pathname === "/studio/login", text);
    await ctx.close();
  }
  {
    const ctx = await newContext("viewer");
    const page = await ctx.newPage();
    await signIn(page, "viewer", { next: "https://evil.test/steal" });
    await signedIn(page);
    check("a sign-in link cannot send a person to another site", new URL(page.url()).origin === base && new URL(page.url()).pathname === "/studio", page.url());
    const cookie = (await ctx.cookies()).find((c) => c.name === "kija_gi_session");
    check("the session cookie is HttpOnly, SameSite=Lax and limited to the studio", Boolean(cookie?.httpOnly) && cookie?.sameSite === "Lax" && cookie?.path === "/studio", JSON.stringify(cookie));
    await ctx.close();
  }

  // ------------------------------------------------------------------ a viewer can read and nothing else
  console.log("\nStudio: a viewer");
  {
    const ctx = await newContext("viewer");
    const page = await ctx.newPage();
    await signIn(page, "viewer");
    await signedIn(page);
    check("a viewer has no Usage and limits link", (await page.getByRole("link", { name: "Usage and limits" }).count()) === 0);
    check("a viewer's overview does not show spend or the daily budget", !/spent today|\$\d/i.test(await page.locator("main").innerText()));
    await page.goto(base + "/studio/usage", { waitUntil: "networkidle" });
    check("a viewer who types the usage address is told it is not for their role", (await page.getByRole("heading", { name: /Not available to your role/ }).count()) === 1);
    await page.goto(base + "/studio/reports", { waitUntil: "networkidle" });
    const link = page.locator("table a").first();
    check("the imported pilot report is listed", (await link.count()) === 1);
    await link.click();
    await page.waitForURL(/\/studio\/reports\/rpt_/);
    check("a viewer sees no Approve button and is told why", (await page.getByRole("button", { name: /Approve this report/ }).count()) === 0 && /can read this report but not approve/.test(await page.locator("main").innerText()));
    check("a viewer does not see the internal sales brief", (await page.getByRole("heading", { name: "Internal brief" }).count()) === 0);
    check("a viewer cannot create a link", (await page.getByRole("button", { name: "Create a link" }).count()) === 0);
    const exp = await ctx.request.get(base + "/studio/leads/export");
    check("a viewer cannot export leads", exp.status() === 403, String(exp.status()));
    await ctx.close();
  }

  // ------------------------------------------------------------------ sales: the brief and the leads
  console.log("\nStudio: sales");
  {
    const ctx = await newContext("sales");
    const page = await ctx.newPage();
    page.on("dialog", (d) => void d.accept());
    await signIn(page, "sales");
    await signedIn(page);
    await page.goto(base + "/studio/reports", { waitUntil: "networkidle" });
    await page.locator("table a").first().click();
    await page.waitForURL(/\/studio\/reports\/rpt_/);
    check("sales sees the internal brief, marked as for Kija only", (await page.getByRole("heading", { name: "Internal brief" }).count()) === 1 && /never appears in the client/.test(await page.locator("main").innerText()));
    check("sales cannot approve a report", (await page.getByRole("button", { name: /Approve this report/ }).count()) === 0);

    await page.goto(base + "/studio/leads", { waitUntil: "networkidle" });
    await page.getByText("Import leads", { exact: true }).click();
    await page.getByLabel(/Website addresses, one per line/).check();
    await page.getByLabel("Or paste the list").fill("https://e2e-boots-one.com\nhttps://e2e-boots-two.com\nnot a website at all");
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await page.getByText(/Imported 2 new/).waitFor({ timeout: 20_000 });
    const result = await page.locator(".st-form__result").first().innerText();
    check("an import reports what it created and rejected, and says nobody was contacted", /Imported 2 new/.test(result) && /rejected 1/.test(result) && /No one has been contacted/.test(result), result.slice(0, 200));

    await page.goto(base + "/studio/leads?q=e2e-boots", { waitUntil: "networkidle" });
    check("the imported leads are listed and searchable", (await page.locator("table tbody tr").count()) === 2);
    await page.getByRole("link", { name: /e2e-boots-one/i }).first().click();
    await page.waitForURL(/\/studio\/leads\/prs_/);
    await page.getByRole("button", { name: "Approve", exact: true }).click();
    await page.getByText(/Nothing has been sent to the business/).waitFor({ timeout: 15_000 });
    check("approving a lead records a decision and says nothing was sent", true);
    check("the approval appears in the lead's history with the person's name", /Sam Sales/.test(await page.locator("main").innerText()));
    await shot(page, "lead-detail");
    await page.getByRole("button", { name: "Suppress this business" }).click();
    await page.getByText(/Suppressed\. This business will not be exported/).waitFor({ timeout: 15_000 });
    check("suppressing a lead suppresses its whole website", true);

    await page.goto(base + "/studio/leads", { waitUntil: "networkidle" });
    await page.getByText("Import leads", { exact: true }).click();
    await page.getByLabel(/Website addresses, one per line/).check();
    await page.getByLabel("Or paste the list").fill("https://e2e-boots-one.com");
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await page.getByText(/Imported 0 new/).waitFor({ timeout: 20_000 });
    await page.goto(base + "/studio/leads?q=e2e-boots", { waitUntil: "networkidle" });
    check("a suppressed website does not come back through a re-import", (await page.locator("table tbody tr").count()) === 1);
    const exp = await ctx.request.get(base + "/studio/leads/export?q=e2e-boots");
    const csv = await exp.text();
    check("sales can export leads as CSV, without the suppressed one", exp.status() === 200 && /text\/csv/.test(exp.headers()["content-type"] ?? "") && csv.startsWith("lead_key,name,website") && csv.includes("e2e-boots-two") && !csv.includes("e2e-boots-one"), csv.slice(0, 200));
    await page.goto(base + "/studio/usage", { waitUntil: "networkidle" });
    check("sales is told the usage screen needs a higher role", (await page.getByRole("heading", { name: /Not available to your role/ }).count()) === 1);
    await ctx.close();
  }

  // ------------------------------------------------------------------ the owner: approve, publish, share, revoke
  console.log("\nStudio: the owner");
  const owner = await newContext("owner");
  const op = await owner.newPage();
  op.on("dialog", (d) => void d.accept());
  await signIn(op, "owner");
  await signedIn(op);
  const sessionCookie = (await owner.cookies()).find((c) => c.name === "kija_gi_session");

  await op.goto(base + "/studio", { waitUntil: "networkidle" });
  const overview = await op.locator("main").innerText();
  check("the overview shows one report waiting and that contact is never automatic", /1\s*report waiting/.test(overview) && /never automatic/i.test(overview), overview.slice(0, 160));
  await shot(op, "overview");

  await op.goto(base + "/studio/reports", { waitUntil: "networkidle" });
  await shot(op, "reports");
  await op.locator("table a").first().click();
  await op.waitForURL(/\/studio\/reports\/rpt_/);
  const reportUrl = op.url();
  check("a draft report cannot be shared yet", /must be approved before a link/.test(await op.locator("main").innerText()) && (await op.getByRole("button", { name: "Create a link" }).count()) === 0);
  await shot(op, "report-detail");

  await op.goto(reportUrl + "/preview", { waitUntil: "networkidle" });
  check("the staff preview shows the report without the internal brief", (await op.locator("h1").count()) >= 1 && !/Talking points|Discovery questions/.test(await op.locator("body").innerText()));
  await shot(op, "report-preview");
  await op.goto(reportUrl, { waitUntil: "networkidle" });

  await op.getByRole("button", { name: /Approve this report/ }).click();
  await op.getByText(/Approved\. A link can now be created/).waitFor({ timeout: 20_000 });
  check("approving says nothing was sent", true);
  await op.getByRole("button", { name: "Publish", exact: true }).click();
  await op.getByText(/Published\. It is still private/).waitFor({ timeout: 20_000 });
  check("publishing keeps the report private", true);

  await op.getByLabel("Expires after (days)").fill("3");
  await op.getByLabel(/View limit/).fill("5");
  await op.getByRole("button", { name: "Create a link" }).click();
  const linkBox = op.getByLabel("Report link");
  await linkBox.waitFor({ timeout: 20_000 });
  const link = await linkBox.inputValue();
  const token = link.match(/\/r\/([A-Za-z0-9_-]{16,})$/)?.[1] ?? "";
  check("a link is created and shown once", token.length >= 16, link);

  const guest = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const gp = await guest.newPage();
  const open = await gp.goto(`${base}/r/${token}`, { waitUntil: "networkidle" });
  check("a visitor with the link can read the report, with no account", open?.status() === 200 && (await gp.locator("h1").count()) >= 1);
  check("the visitor sees nothing internal", !/Talking points|Discovery questions|Internal brief/.test(await gp.locator("body").innerText()));

  await op.reload({ waitUntil: "networkidle" });
  check("the link cannot be shown again after a reload", !(await op.content()).includes(token));
  check("the links table shows it live with its view count and limit", /live/i.test(await op.locator("table").last().innerText()) && /of 5/.test(await op.locator("table").last().innerText()));
  await op.getByRole("button", { name: "Revoke", exact: true }).click();
  await op.getByText(/Revoked\. That link no longer opens/).waitFor({ timeout: 20_000 });
  const after = await gp.goto(`${base}/r/${token}`, { waitUntil: "networkidle" });
  check("a revoked link stops working at once", after?.status() === 404, String(after?.status()));
  await guest.close();
  const unknownReport = await op.goto(base + "/studio/reports/rpt_does_not_exist", { waitUntil: "networkidle" });
  check("an unknown report id is a plain not-found", unknownReport?.status() === 404, String(unknownReport?.status()));

  // budgets and switches
  await op.goto(base + "/studio/usage", { waitUntil: "networkidle" });
  check("paid services start closed", /Paid services are closed/.test(await op.locator("main").innerText()));
  await shot(op, "usage");
  await op.getByLabel("Daily total (USD)").fill("5");
  await op.getByLabel("Per Growth Intelligence Report").fill("9");
  await op.getByRole("button", { name: "Save budgets" }).click();
  await op.getByText(/cannot be more than the daily/).waitFor({ timeout: 15_000 });
  check("a per-analysis budget above the daily total is refused in words", true);
  check("a refused form keeps what was typed instead of clearing it", (await op.getByLabel("Daily total (USD)").inputValue()) === "5" && (await op.getByLabel("Per Growth Intelligence Report").inputValue()) === "9");
  await op.getByLabel("Per Growth Intelligence Report").fill("2");
  await op.getByRole("button", { name: "Save budgets" }).click();
  await op.getByText(/Paid services can now run, within these caps/).waitFor({ timeout: 15_000 });
  await op.reload({ waitUntil: "networkidle" });
  check("saved budgets are remembered", (await op.getByLabel("Daily total (USD)").inputValue()) === "5.00" && /open within these caps/i.test(await op.locator("main").innerText()));

  await op.getByRole("checkbox", { name: /^Public scans/ }).check();
  await op.getByRole("button", { name: "Save switches" }).click();
  await op.getByText(/1 switch is on/).waitFor({ timeout: 15_000 });
  const visitor = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const vp = await visitor.newPage();
  await vp.goto(base + "/", { waitUntil: "networkidle" });
  await vp.locator('input[name="url"]').first().fill("some-business.com");
  await vp.getByRole("button", { name: "Analyze My Website" }).first().click();
  await vp.locator(".gi-scan__error").first().waitFor({ timeout: 15_000 });
  check("switching public scans off stops the free scan at once", /paused/i.test(await vp.locator(".gi-scan__error").first().innerText()));
  await visitor.close();
  await op.getByRole("checkbox", { name: /^Public scans/ }).uncheck();
  await op.getByRole("button", { name: "Save switches" }).click();
  await op.getByText(/Every switch is off/).waitFor({ timeout: 15_000 });
  check("switches can be turned back off", true);

  // A form drawn before another administrator acted must not undo what they did.
  const stale = await owner.newPage();
  await stale.goto(base + "/studio/usage", { waitUntil: "networkidle" });
  await op.goto(base + "/studio/usage", { waitUntil: "networkidle" });
  await op.getByRole("checkbox", { name: /^Everything/ }).check();
  await op.getByRole("button", { name: "Save switches" }).click();
  await op.getByText(/1 switch is on/).waitFor({ timeout: 15_000 });
  await stale.getByRole("checkbox", { name: /^Public scans/ }).check();
  await stale.getByRole("button", { name: "Save switches" }).click();
  await stale.getByText(/2 switches are on/).waitFor({ timeout: 15_000 });
  await op.reload({ waitUntil: "networkidle" });
  check(
    "a stale switches form turns on what its person chose and does not turn off a switch someone else set",
    (await op.getByRole("checkbox", { name: /^Everything/ }).isChecked()) && (await op.getByRole("checkbox", { name: /^Public scans/ }).isChecked()),
  );
  for (const name of [/^Everything/, /^Public scans/]) await op.getByRole("checkbox", { name }).uncheck();
  await op.getByRole("button", { name: "Save switches" }).click();
  await op.getByText(/Every switch is off/).waitFor({ timeout: 15_000 });
  await stale.close();

  // accessibility and width on every studio screen
  console.log("\nStudio: accessibility and phone width");
  const screens: Array<[string, string]> = [["overview", "/studio"], ["reports", "/studio/reports"], ["report", reportUrl.replace(base, "")], ["leads", "/studio/leads?q=e2e-boots"], ["usage", "/studio/usage"]];
  for (const [name, path] of screens) {
    await op.goto(base + path, { waitUntil: "networkidle" });
    check(`the ${name} screen has no serious accessibility violation`, (await axe(op)).length === 0, (await axe(op)).join(", "));
  }
  await op.goto(base + "/studio/leads?q=e2e-boots", { waitUntil: "networkidle" });
  await op.locator("table a").first().click();
  await op.waitForURL(/\/studio\/leads\/prs_/);
  check("a lead screen has no serious accessibility violation", (await axe(op)).length === 0, (await axe(op)).join(", "));
  const leadPath = new URL(op.url()).pathname;
  const phone = await newContext("owner", 390);
  if (sessionCookie) await phone.addCookies([{ name: sessionCookie.name, value: sessionCookie.value, url: base + "/studio" }]);
  const pp = await phone.newPage();
  for (const [name, path] of [...screens, ["lead", leadPath]] as Array<[string, string]>) {
    await pp.goto(base + path, { waitUntil: "networkidle" });
    const over = await noSideScroll(pp);
    check(`the ${name} screen does not scroll sideways on a phone`, over <= 0, over > 0 ? `${over}px: ${await poking(pp)}` : "");
    if (name === "reports" || name === "overview") await shot(pp, `${name}-phone`);
  }
  await phone.close();

  // ------------------------------------------------------------------ signing out ends the session for real
  console.log("\nStudio: signing out");
  await op.goto(base + "/studio", { waitUntil: "networkidle" });
  await op.getByRole("button", { name: "Sign out" }).click();
  await op.waitForURL(/\/studio\/login/);
  check("signing out returns to the sign-in page", true);
  const thief = await newContext("viewer");
  if (sessionCookie) await thief.addCookies([{ name: sessionCookie.name, value: sessionCookie.value, url: base + "/studio" }]);
  const tp = await thief.newPage();
  await tp.goto(base + "/studio", { waitUntil: "networkidle" });
  check("a copy of the cookie taken before sign-out no longer works", new URL(tp.url()).pathname === "/studio/login", tp.url());
  await thief.close();
  await owner.close();
}
