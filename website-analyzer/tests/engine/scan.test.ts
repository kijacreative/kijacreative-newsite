import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { eng } from "@/engine/db/util";
import { auditJobs, auditSnapshots, jobSteps, rateLimits, settings, websites } from "@/engine/db/schema";
import { enqueueJob } from "@/engine/jobs/queue";
import { crawlFailureText } from "@/engine/scan/handlers";
import { createScanWorker, drainQueue } from "@/engine/scan/runner";
import { ensurePublicOrg } from "@/engine/scan/org";
import { getScanStatus, LIMITS, loadScanReport, PUBLIC_SCAN_SWITCH, quickScanPlan, SCAN_TTL_DAYS, startQuickScan } from "@/engine/scan/service";
import { normaliseScanUrl } from "@/engine/scan/url";
import { takeSlot } from "@/engine/scan/rate-limit";
import { fakeWeb, shop } from "./fixtures/fake-web";
import { memoryDb } from "./fixtures/db";

const T0 = new Date("2026-12-07T12:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);
const HOUR = 3_600_000;

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await memoryDb());
});
afterAll(async () => close());

// Public-looking names, served by the in-memory web. Nothing here reaches the network.
const web = () => fakeWeb({ "shop-one.com": shop({ brand: "Shop One", withAbout: true, withTrust: true }), "shop-two.com": shop({ brand: "Shop Two" }) });
const worker = (w = web(), now = () => T0) => createScanWorker(db, { owner: "test", fetcher: w.fetcher, now });
let visitor = 0;
const v = () => `visitor-${++visitor}`;

describe("normaliseScanUrl", () => {
  it("accepts a bare name or a full address and reduces both to the site's front door", () => {
    expect(normaliseScanUrl("Shop-One.com")).toEqual({ ok: true, url: "https://shop-one.com/", host: "shop-one.com", domain: "shop-one.com" });
    expect(normaliseScanUrl("  http://WWW.Shop-One.com/collections/all?x=1#top ")).toMatchObject({ ok: true, url: "http://www.shop-one.com/", host: "www.shop-one.com", domain: "shop-one.com" });
  });

  it.each([
    ["", /Enter your website/],
    ["   ", /Enter your website/],
    ["ftp://shop-one.com", /http and https/],
    ["javascript:alert(1)", /http and https|does not look/],
    ["https://user:pw@shop-one.com", /username or password/],
    ["https://shop-one.com:8080", /custom port/],
    ["http://127.0.0.1", /not an IP/],
    ["http://2130706433", /not an IP/],
    ["http://0x7f.1", /not an IP/],
    ["http://[::1]/", /not an IP/],
    ["http://169.254.169.254/latest/meta-data", /not an IP/],
    ["localhost", /full website name/],
    ["http://intranet.local", /not a public website/],
    ["http://printer.internal", /not a public website/],
    ["not a url", /spaces/],
    ["a".repeat(2100), /too long/],
  ])("refuses %j", (input, message) => {
    const r = normaliseScanUrl(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(message);
  });

  it("refuses non-strings", () => {
    for (const x of [null, undefined, 5, {}, ["a.com"]]) expect(normaliseScanUrl(x).ok).toBe(false);
  });
});

describe("takeSlot", () => {
  it("allows up to the limit in a window, then refuses, then allows again in the next window", async () => {
    const key = `t:${v()}`;
    const r = [];
    for (let i = 0; i < 4; i++) r.push(await takeSlot(db, { key, limit: 3, windowMs: HOUR, now: T0 }));
    expect(r.map((x) => x.allowed)).toEqual([true, true, true, false]);
    expect(r[3]!.retryAfterSec).toBeGreaterThan(0);
    expect((await takeSlot(db, { key, limit: 3, windowMs: HOUR, now: at(HOUR) })).allowed).toBe(true);
  });
});

describe("a Quick Scan from address to report", () => {
  it("runs a durable job, shows real progress, and ends with the visitor's own report", async () => {
    const started = await startQuickScan(db, { url: "shop-one.com", visitorHash: v(), now: T0 });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.cached).toBe(false);
    expect(started.token.length).toBeGreaterThanOrEqual(30);

    const before = await getScanStatus(db, started.token, T0);
    expect(before?.state).toBe("queued");
    expect(await loadScanReport(db, started.token, T0)).toBeNull();

    expect(await drainQueue(worker(), { budgetMs: 30_000 })).toBe(1);

    const after = await getScanStatus(db, started.token, T0);
    expect(after?.state).toBe("done");
    expect(after?.steps.map((s) => s.status)).toEqual(["succeeded"]);
    const result = await loadScanReport(db, started.token, T0);
    expect(result).not.toBeNull();
    const r = result!.report;
    expect(r.audience).toBe("public");
    expect(r.internal).toBeUndefined();
    expect(r.subject.name).toMatch(/Shop One/i);
    expect(r.scope.pagesAnalysed).toBeGreaterThan(3);
    // A Quick Scan compares with nobody and never invents a peer.
    expect(r.competitors).toEqual([]);
    expect(r.comparison).toBeUndefined();
    expect(r.isLive).toBe(true);
    // No provider keys in the test, so speed and field data are gaps, not numbers.
    expect(r.performance?.field).toBe("unavailable");
  });

  it("stores a snapshot with the score, coverage and methodology version", async () => {
    const started = await startQuickScan(db, { url: "shop-two.com", visitorHash: v(), now: T0 });
    if (!started.ok) throw new Error("scan did not start");
    await drainQueue(worker(), { budgetMs: 30_000 });
    const [job] = await eng(db).select().from(auditJobs).where(eq(auditJobs.resultReportId, (await loadScanReport(db, started.token, T0))!.report.id));
    const [snap] = await eng(db).select().from(auditSnapshots).where(eq(auditSnapshots.jobId, job!.id));
    expect(snap?.methodologyVersion).toMatch(/^kgs-/);
    expect(snap?.coverage).toBeGreaterThan(0);
    expect(snap?.isLive).toBe(true);
  });

  it("reuses a recent result for the same site, labels its age, and does not crawl again", async () => {
    const w = web();
    const a = await startQuickScan(db, { url: "https://www.shop-one.com/anything", visitorHash: v(), now: T0 });
    // Same host spelled with www is a different host row; use the exact host used earlier.
    expect(a.ok).toBe(true);
    const first = await startQuickScan(db, { url: "shop-one.com", visitorHash: v(), now: at(2 * HOUR) });
    if (!first.ok) throw new Error("did not start");
    expect(first.cached).toBe(true);
    expect(await drainQueue(worker(w, () => at(2 * HOUR)), { budgetMs: 10_000 })).toBeLessThanOrEqual(1);
    const status = await getScanStatus(db, first.token, at(2 * HOUR));
    expect(status?.state).toBe("done");
    expect(status?.cachedFrom).toBe(T0.toISOString());
    expect((await loadScanReport(db, first.token, at(2 * HOUR)))?.cachedFrom).toBe(T0.toISOString());
  });

  it("counts a day from the original crawl, so handing out a reused result never keeps it alive", async () => {
    const w = fakeWeb({ "shop-one.com": shop({ brand: "Shop One", withAbout: true, withTrust: true }), "shop-two.com": shop({ brand: "Shop Two" }), "shop-three.com": shop({ brand: "Shop Three" }) });
    const start = at(200 * HOUR);
    const first = await startQuickScan(db, { url: "shop-three.com", visitorHash: v(), now: start });
    if (!first.ok) throw new Error("did not start");
    expect(first.cached).toBe(false);
    await drainQueue(createScanWorker(db, { owner: "test", fetcher: w.fetcher, now: () => start }), { budgetMs: 30_000 });
    expect((await getScanStatus(db, first.token, start))?.state).toBe("done");
    // Reused 20 hours later: the reused row is stamped with that time.
    const reused = await startQuickScan(db, { url: "shop-three.com", visitorHash: v(), now: at(220 * HOUR) });
    expect(reused.ok && reused.cached).toBe(true);
    // 25 hours after the crawl the result is too old, even though it was handed out 5 hours ago.
    const late = await startQuickScan(db, { url: "shop-three.com", visitorHash: v(), now: at(225 * HOUR) });
    expect(late.ok && late.cached).toBe(false);
  });

  it("does not reuse a result older than a day", async () => {
    const later = at(26 * HOUR);
    const r = await startQuickScan(db, { url: "shop-one.com", visitorHash: v(), now: later });
    expect(r.ok && r.cached).toBe(false);
  });

  it("fails honestly, with the real reason, when a site cannot be read, and never makes up a report", async () => {
    const started = await startQuickScan(db, { url: "no-such-shop.com", visitorHash: v(), now: T0 });
    if (!started.ok) throw new Error("did not start");
    // A failed step is retried once, then the job fails.
    await drainQueue(worker(), { budgetMs: 30_000 });
    for (let i = 0; i < 3; i++) await drainQueue(worker(web(), () => at((i + 1) * 10 * 60_000)), { budgetMs: 10_000 });
    const status = await getScanStatus(db, started.token, at(HOUR));
    expect(status?.state).toBe("failed");
    expect(status?.failure).toMatch(/could not find a website at that address/i);
    // Technical resolver text stays out of what a visitor reads.
    expect(status?.failure).not.toMatch(/ENOTFOUND|getaddrinfo/);
    expect(await loadScanReport(db, started.token, at(HOUR))).toBeNull();
  });

  it("expires the visitor's link after seven days", async () => {
    const started = await startQuickScan(db, { url: "shop-two.com", visitorHash: v(), now: at(40 * HOUR) });
    if (!started.ok) throw new Error("did not start");
    await drainQueue(worker(web(), () => at(40 * HOUR)), { budgetMs: 30_000 });
    expect((await getScanStatus(db, started.token, at(40 * HOUR + (SCAN_TTL_DAYS * 24 - 1) * HOUR)))?.state).toBe("done");
    const gone = await getScanStatus(db, started.token, at(40 * HOUR + SCAN_TTL_DAYS * 24 * HOUR));
    expect(gone?.state).toBe("expired");
    expect(await loadScanReport(db, started.token, at(40 * HOUR + SCAN_TTL_DAYS * 24 * HOUR))).toBeNull();
  });

  it("treats a wrong or malformed token as unknown, with no hint that anything exists", async () => {
    for (const t of ["", "nope", "x".repeat(300), "A".repeat(32), "../etc/passwd", 7, null]) {
      expect(await getScanStatus(db, t, T0)).toBeNull();
      expect(await loadScanReport(db, t, T0)).toBeNull();
    }
  });

  it("never stores the visitor's token or the raw address, only hashes", async () => {
    const hash = "salted-hash-value";
    const started = await startQuickScan(db, { url: "shop-two.com", visitorHash: hash, now: at(60 * HOUR) });
    if (!started.ok) throw new Error("did not start");
    const rows = await eng(db).select().from(auditJobs);
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(started.token);
    expect(rows.find((r) => r.requesterIpHash === hash)?.publicTokenHash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("limits and switches", () => {
  it("refuses an invalid address before touching anything else", async () => {
    const r = await startQuickScan(db, { url: "http://169.254.169.254/", visitorHash: v(), now: T0 });
    expect(r).toMatchObject({ ok: false, code: "invalid_url" });
  });

  it("limits one visitor per hour and says when to come back", async () => {
    const who = v();
    const out = [];
    for (let i = 0; i < LIMITS.perVisitorPerHour + 1; i++) out.push(await startQuickScan(db, { url: "shop-two.com", visitorHash: who, now: at(100 * HOUR) }));
    expect(out.slice(0, LIMITS.perVisitorPerHour).every((r) => r.ok)).toBe(true);
    const last = out[LIMITS.perVisitorPerHour]!;
    expect(last).toMatchObject({ ok: false, code: "rate_limited" });
    if (!last.ok) expect(last.retryAfterSec).toBeGreaterThan(0);
  });

  it("stops everyone for the day at the global cap", async () => {
    const day = at(300 * HOUR);
    const key = "scan:all-day";
    const windowMs = 86_400_000;
    const start = new Date(Math.floor(day.getTime() / windowMs) * windowMs);
    await eng(db).insert(rateLimits).values({ key, windowStart: start, count: LIMITS.globalPerDay });
    const r = await startQuickScan(db, { url: "shop-two.com", visitorHash: v(), now: day });
    expect(r).toMatchObject({ ok: false, code: "rate_limited" });
    if (!r.ok) expect(r.message).toMatch(/today/);
  });

  it("pauses when an administrator flips the kill switch, and resumes when they flip it back", async () => {
    const organizationId = await ensurePublicOrg(db);
    const set = (killSwitches: Record<string, boolean>) => eng(db).insert(settings).values({ organizationId, killSwitches }).onConflictDoUpdate({ target: settings.organizationId, set: { killSwitches } });
    await set({ [PUBLIC_SCAN_SWITCH]: true });
    const paused = await startQuickScan(db, { url: "shop-two.com", visitorHash: v(), now: at(400 * HOUR) });
    expect(paused).toMatchObject({ ok: false, code: "paused" });
    await set({});
    expect((await startQuickScan(db, { url: "shop-two.com", visitorHash: v(), now: at(400 * HOUR) })).ok).toBe(true);
  });
});

describe("the plan", () => {
  it("costs nothing and spends no budget", () => {
    const p = quickScanPlan();
    expect(p.estimatedUsd).toBe(0);
    expect(p.steps.every((s) => (s.estimatedUsd ?? 0) === 0)).toBe(true);
  });

  it("a step with no handler fails with a clear message instead of hanging", async () => {
    const organizationId = await ensurePublicOrg(db);
    const [site] = await eng(db).select().from(websites).limit(1);
    const { jobId } = await enqueueJob(
      db,
      { organizationId, websiteId: site!.id, level: "quick", origin: "studio", requestedBy: "t", plan: { level: "quick", estimatedUsd: 0, steps: [{ key: "mystery:subject", label: "Mystery", siteKey: "subject", weight: 1, dependsOn: [], maxAttempts: 1 }] } },
      at(500 * HOUR),
    );
    // Drain everything that is ready, including steps other tests left queued.
    await drainQueue(createScanWorker(db, { owner: "t", fetcher: web().fetcher, now: () => at(500 * HOUR) }), { budgetMs: 20_000 });
    const [step] = await eng(db).select().from(jobSteps).where(eq(jobSteps.jobId, jobId));
    expect(step?.status).toBe("failed");
    expect(step?.message).toMatch(/No handler is registered for "mystery"/);
  });
});

describe("what a visitor is told when a site cannot be read", () => {
  it.each([
    ["dns_error", /could not find a website/],
    ["blocked_by_robots", /robots\.txt.*respect/],
    ["blocked_by_site", /do not try to get around/],
    ["blocked_by_policy", /not able to visit/],
    ["timeout", /too long/],
    ["too_many_redirects", /loop/],
    ["network_error", /could not connect/],
  ])("%s", (reason, expected) => {
    const text = crawlFailureText({ reason, message: "ENOTFOUND getaddrinfo 10.0.0.1 internal detail" });
    expect(text).toMatch(expected);
    expect(text).not.toMatch(/ENOTFOUND|getaddrinfo|10\.0\.0\.1|internal detail/);
  });

  it("falls back to a general sentence for an unknown reason or none", () => {
    expect(crawlFailureText({ reason: "something_new", message: "x" })).toMatch(/could not read any pages/);
    expect(crawlFailureText(undefined)).toMatch(/could not read any pages/);
  });
});
