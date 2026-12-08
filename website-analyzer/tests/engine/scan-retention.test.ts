import { afterEach, describe, expect, it } from "vitest";
import { count, eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { eng } from "@/engine/db/util";
import { auditJobs, auditSnapshots, evidenceRecords, organizations, rateLimits, reports, reportShares, websites } from "@/engine/db/schema";
import { newId } from "@/engine/core/ids";
import { createScanWorker, drainQueue } from "@/engine/scan/runner";
import { ensurePublicOrg } from "@/engine/scan/org";
import { PUBLIC_RETENTION_DAYS, purgeExpiredScans } from "@/engine/scan/retention";
import { getScanStatus, loadScanReport, SCAN_TTL_DAYS, startQuickScan } from "@/engine/scan/service";
import { fakeWeb, shop } from "./fixtures/fake-web";
import { memoryDb } from "./fixtures/db";

const T0 = new Date("2026-12-07T12:00:00Z");
const DAY = 86_400_000;
const after = (days: number) => new Date(T0.getTime() + days * DAY);

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

async function fresh(): Promise<Db> {
  const { db, close } = await memoryDb();
  closers.push(close);
  return db;
}

const web = () => fakeWeb({ "shop-one.com": shop({ brand: "Shop One", withAbout: true, withTrust: true }), "shop-two.com": shop({ brand: "Shop Two" }) });

/** A finished scan plus a second visit that reuses its result, so the cached-job path is covered. */
async function twoVisits(db: Db) {
  const w = web();
  const a = await startQuickScan(db, { url: "shop-one.com", visitorHash: "visitor-a", now: T0 });
  if (!a.ok) throw new Error("scan refused");
  await drainQueue(createScanWorker(db, { owner: "t", fetcher: w.fetcher, now: () => T0 }), { budgetMs: 30_000 });
  const b = await startQuickScan(db, { url: "shop-one.com", visitorHash: "visitor-b", now: new Date(T0.getTime() + 60_000) });
  if (!b.ok || !b.cached) throw new Error("expected a reused result");
  return { first: a.token, second: b.token };
}

const rows = async (db: Db, table: typeof auditJobs | typeof reports | typeof websites | typeof auditSnapshots | typeof evidenceRecords | typeof reportShares) => (await eng(db).select({ n: count() }).from(table))[0]!.n;

describe("purging public scans", () => {
  it("keeps everything while it is younger than the retention period, even after the visitor's link has expired", async () => {
    const db = await fresh();
    const { first } = await twoVisits(db);
    const day10 = after(10);
    expect(await getScanStatus(db, first, day10)).toMatchObject({ state: "expired" });

    // Spent one-day counters are cleared at once; the scan itself is kept.
    const result = await purgeExpiredScans(db, day10);
    expect(result).toMatchObject({ jobs: 0, reports: 0, websites: 0, businesses: 0 });
    expect(result.rateLimitWindows).toBeGreaterThan(0);
    expect(await rows(db, auditJobs)).toBe(2);
    expect(await rows(db, reports)).toBe(1);
    expect(await rows(db, websites)).toBe(1);
  });

  it("deletes the jobs, the report, the address and every measurement once the period has passed", async () => {
    const db = await fresh();
    const { first, second } = await twoVisits(db);
    expect(await loadScanReport(db, first, T0)).not.toBeNull();
    expect(await rows(db, auditSnapshots)).toBeGreaterThan(0);

    const result = await purgeExpiredScans(db, after(PUBLIC_RETENTION_DAYS + 1));
    expect(result).toMatchObject({ jobs: 2, reports: 1, websites: 1 });

    for (const t of [auditJobs, reports, reportShares, websites, auditSnapshots, evidenceRecords]) expect(await rows(db, t)).toBe(0);
    expect(await loadScanReport(db, first, T0)).toBeNull();
    expect(await loadScanReport(db, second, T0)).toBeNull();
    // The organization itself stays so the next scan can be recorded.
    expect(await ensurePublicOrg(db)).toBeTruthy();
  });

  it("is safe to run twice", async () => {
    const db = await fresh();
    await twoVisits(db);
    await purgeExpiredScans(db, after(40));
    expect(await purgeExpiredScans(db, after(40))).toEqual({ jobs: 0, reports: 0, websites: 0, businesses: 0, rateLimitWindows: 0 });
  });

  it("never touches a job that is still queued or running, however old", async () => {
    const db = await fresh();
    const queued = await startQuickScan(db, { url: "shop-two.com", visitorHash: "visitor-q", now: T0 });
    expect(queued.ok).toBe(true);
    const result = await purgeExpiredScans(db, after(400));
    expect(result.jobs).toBe(0);
    expect(await rows(db, auditJobs)).toBe(1);
    expect(await rows(db, websites)).toBe(1);
  });

  it("never reaches below the day a visitor's own link expires, whatever period is asked for", async () => {
    const db = await fresh();
    await twoVisits(db);
    // A one-day period is raised to the link lifetime.
    expect((await purgeExpiredScans(db, after(SCAN_TTL_DAYS - 1), 1)).jobs).toBe(0);
    expect((await purgeExpiredScans(db, after(SCAN_TTL_DAYS + 1), 1)).jobs).toBe(2);
    expect((await purgeExpiredScans(db, after(100), Number.NaN)).jobs).toBe(0);
  });

  it("leaves other organizations alone", async () => {
    const db = await fresh();
    await twoVisits(db);
    const e = eng(db);
    const other = newId("organization");
    await e.insert(organizations).values({ id: other, name: "Someone else", slug: "someone-else" });
    await e.insert(websites).values({ id: newId("website"), organizationId: other, url: "https://client.example/", host: "client.example", domain: "client.example", role: "subject" });

    await purgeExpiredScans(db, after(60));
    expect((await e.select({ n: count() }).from(websites).where(eq(websites.organizationId, other)))[0]!.n).toBe(1);
  });

  it("clears spent scan and sign-in counters but not counters it does not own", async () => {
    const db = await fresh();
    await ensurePublicOrg(db);
    const e = eng(db);
    await e.insert(rateLimits).values([
      { key: "scan:visitor-day:abc", windowStart: after(0), count: 3 },
      { key: "scan:visitor-day:def", windowStart: after(59), count: 1 },
      { key: "login:ip:old", windowStart: after(0), count: 4 },
      { key: "login:acct:old", windowStart: after(0), count: 8 },
      { key: "login:ip:recent", windowStart: after(59), count: 1 },
      { key: "studio:login:abc", windowStart: after(0), count: 3 },
    ]);
    const result = await purgeExpiredScans(db, after(60));
    expect(result.rateLimitWindows).toBe(3);
    const left = (await e.select({ key: rateLimits.key }).from(rateLimits)).map((r) => r.key).sort();
    expect(left).toEqual(["login:ip:recent", "scan:visitor-day:def", "studio:login:abc"]);
  });

  it("does nothing when no public scan has ever been made", async () => {
    const db = await fresh();
    expect(await purgeExpiredScans(db, after(400))).toEqual({ jobs: 0, reports: 0, websites: 0, businesses: 0, rateLimitWindows: 0 });
  });
});
