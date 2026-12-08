import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { eng } from "@/engine/db/util";
import { auditJobs, auditLog, prospects, settings, usageLogs } from "@/engine/db/schema";
import { verifyAuditChain } from "@/engine/db/audit-log";
import { newId } from "@/engine/core/ids";
import { CLOSED_BUDGET, decideSpend, loadBudgetSettings } from "@/engine/jobs/budget";
import { applyPatch, KILL_SWITCHES, MAX_DAILY_USD, paidServicesOpen, saveBudgetSettings, saveKillSwitchChanges, SettingsError, settingsView } from "@/engine/jobs/budget-admin";
import { approveReport, createShare, publishReport, revokeShare, saveReport } from "@/engine/reports/store";
import type { ReportDocument } from "@/engine/reports/types";
import { listReports, recentAudit, studioOverview } from "@/engine/studio/queries";
import { memoryDb, seedOrg } from "./fixtures/db";
import { cand, fakeWeb, run, shop } from "./fixtures/fake-web";

const T0 = new Date("2026-12-08T12:00:00Z");
const DAY = 86_400_000;

let db: Db;
let close: () => Promise<void>;
let doc: ReportDocument;

beforeAll(async () => {
  ({ db, close } = await memoryDb());
  const web = fakeWeb({ "subject.test": shop({ brand: "Subject Shop" }), "peer-one.test": shop({ brand: "Peer One", withAbout: true }) });
  doc = (await run(web, [cand("peer-one.test", "Peer One")])).result.report;
});
afterAll(async () => close());

describe("budget changes", () => {
  it("starts closed, and a view of an organization with no row says so", async () => {
    const { organizationId } = await seedOrg(db);
    const view = await settingsView(db, organizationId);
    expect(view.configured).toBe(false);
    expect(view.budget).toEqual(CLOSED_BUDGET);
    expect(paidServicesOpen(view.budget)).toBe(false);
  });

  it("rejects values that are negative, not numbers, absurd, or not a known switch", () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, MAX_DAILY_USD + 1, "5" as unknown as number]) {
      expect(() => applyPatch(CLOSED_BUDGET, { dailyUsdCap: bad })).toThrow(SettingsError);
    }
    expect(() => applyPatch(CLOSED_BUDGET, { perScanUsdCap: { quick: -2 } })).toThrow(/between/);
    expect(() => applyPatch(CLOSED_BUDGET, { perScanUsdCap: { huge: 1 } as never })).toThrow(/Unknown analysis level/);
    expect(() => applyPatch(CLOSED_BUDGET, { killSwitches: { serps: true } })).toThrow(/Unknown switch/);
    expect(() => applyPatch(CLOSED_BUDGET, { killSwitches: { serp: "yes" as unknown as boolean } })).toThrow(/on or off/);
  });

  it("will not accept a per-analysis budget above the daily budget", () => {
    expect(() => applyPatch(CLOSED_BUDGET, { dailyUsdCap: 5, perScanUsdCap: { growth: 6 } })).toThrow(/cannot be more than the daily/);
    expect(applyPatch(CLOSED_BUDGET, { dailyUsdCap: 5, perScanUsdCap: { growth: 5 } }).perScanUsdCap.growth).toBe(5);
  });

  it("keeps what it is not asked to change, and tidies a switch that is turned back on", () => {
    const a = applyPatch(CLOSED_BUDGET, { dailyUsdCap: 10, perScanUsdCap: { quick: 1, growth: 4 }, killSwitches: { serp: true, llm: true } });
    const b = applyPatch(a, { perScanUsdCap: { quick: 2 }, killSwitches: { serp: false } });
    expect(b).toEqual({ dailyUsdCap: 10, perScanUsdCap: { quick: 2, competitive: 0, growth: 4 }, killSwitches: { llm: true } });
    expect(a.killSwitches).toEqual({ serp: true, llm: true });
  });

  it("rounds money to whole cents", () => {
    expect(applyPatch(CLOSED_BUDGET, { dailyUsdCap: 1.23456 }).dailyUsdCap).toBe(1.23);
  });

  it("saves, is read back by the spend gate, and records before and after in an intact audit chain", async () => {
    const { organizationId } = await seedOrg(db);
    expect(decideSpend(await loadBudgetSettings(db, organizationId), { spentTodayUsd: 0, spentJobUsd: 0, reservedUsd: 0 }, { capability: "serp", estimatedUsd: 0.5 }, "growth")).toMatchObject({ ok: false, reason: "disabled" });

    await saveBudgetSettings(db, { organizationId, actor: "usr_admin", patch: { dailyUsdCap: 20, perScanUsdCap: { growth: 5 } }, now: T0 });
    const stored = await loadBudgetSettings(db, organizationId);
    expect(stored).toMatchObject({ dailyUsdCap: 20, perScanUsdCap: { quick: 0, competitive: 0, growth: 5 } });
    expect(paidServicesOpen(stored)).toBe(true);
    expect(decideSpend(stored, { spentTodayUsd: 0, spentJobUsd: 0, reservedUsd: 0 }, { capability: "serp", estimatedUsd: 0.5 }, "growth")).toEqual({ ok: true });

    await saveBudgetSettings(db, { organizationId, actor: "usr_admin", patch: { killSwitches: { global_paid: true } }, now: T0 });
    const stopped = await loadBudgetSettings(db, organizationId);
    expect(paidServicesOpen(stopped)).toBe(false);
    expect(decideSpend(stopped, { spentTodayUsd: 0, spentJobUsd: 0, reservedUsd: 0 }, { capability: "serp", estimatedUsd: 0.5 }, "growth")).toMatchObject({ ok: false, reason: "kill_switch" });

    const log = (await eng(db).select().from(auditLog).where(eq(auditLog.organizationId, organizationId))).filter((r) => r.action === "settings.budget");
    expect(log).toHaveLength(2);
    expect(log[0].actor).toBe("usr_admin");
    expect(log[0].data).toMatchObject({ before: { dailyUsdCap: 0 }, after: { dailyUsdCap: 20 } });
    expect(await verifyAuditChain(db, organizationId)).toMatchObject({ ok: true });
    const [row] = await eng(db).select().from(settings).where(eq(settings.organizationId, organizationId));
    expect(row.updatedBy).toBe("usr_admin");
  });

  it("writes nothing when the change is invalid", async () => {
    const { organizationId } = await seedOrg(db);
    await expect(saveBudgetSettings(db, { organizationId, actor: "usr_admin", patch: { dailyUsdCap: -5 }, now: T0 })).rejects.toBeInstanceOf(SettingsError);
    expect((await settingsView(db, organizationId)).configured).toBe(false);
    expect(await eng(db).select().from(auditLog).where(eq(auditLog.organizationId, organizationId))).toHaveLength(0);
  });

  it("applies a switch change to every organization it names, and leaves the other switches as they were", async () => {
    const a = (await seedOrg(db)).organizationId;
    const b = (await seedOrg(db)).organizationId;
    await saveBudgetSettings(db, { organizationId: a, actor: "usr_admin", patch: { killSwitches: { serp: true } }, now: T0 });
    await saveBudgetSettings(db, { organizationId: b, actor: "usr_admin", patch: { killSwitches: { llm: true } }, now: T0 });
    const after = await saveKillSwitchChanges(db, { organizationIds: [a, b], actor: "usr_admin", changes: { all: true }, now: T0 });
    expect(after.killSwitches).toEqual({ serp: true, all: true });
    expect((await loadBudgetSettings(db, b)).killSwitches).toEqual({ llm: true, all: true });
    // Turning one off leaves a switch somebody else turned on alone.
    await saveKillSwitchChanges(db, { organizationIds: [a, b], actor: "usr_admin", changes: { all: false }, now: T0 });
    expect((await loadBudgetSettings(db, a)).killSwitches).toEqual({ serp: true });
    expect((await loadBudgetSettings(db, b)).killSwitches).toEqual({ llm: true });
  });

  it("changes every organization or none: a failure on the second leaves the first untouched", async () => {
    const a = (await seedOrg(db)).organizationId;
    await expect(saveKillSwitchChanges(db, { organizationIds: [a, "org_that_does_not_exist"], actor: "usr_admin", changes: { all: true }, now: T0 })).rejects.toBeDefined();
    expect((await loadBudgetSettings(db, a)).killSwitches).toEqual({});
    expect(await eng(db).select().from(auditLog).where(eq(auditLog.organizationId, a))).toHaveLength(0);
  });

  it("offers every capability the budget gate can refuse, so none can be forgotten", () => {
    const offered = new Set<string>(KILL_SWITCHES.map((s) => s.key));
    for (const key of ["serp", "keywords", "backlinks", "ai_visibility", "llm", "lighthouse", "places", "discovery", "crm_push", "psi", "global_paid", "public_scans", "all"]) {
      expect(offered.has(key), key).toBe(true);
    }
  });
});

describe("report list and overview", () => {
  it("lists only this organization's reports, newest first, filtered by status, with live link counts", async () => {
    const { organizationId } = await seedOrg(db);
    const other = (await seedOrg(db)).organizationId;
    const a = await saveReport(db, { organizationId, doc, createdBy: "usr_a" });
    const b = await saveReport(db, { organizationId, doc, createdBy: "usr_a" });
    await saveReport(db, { organizationId: other, doc, createdBy: "usr_z" });
    await approveReport(db, b.id, organizationId, "usr_b", T0);
    await publishReport(db, b.id, organizationId, T0);

    const live = await createShare(db, { organizationId, reportId: b.id, createdBy: "u", now: new Date() });
    const revoked = await createShare(db, { organizationId, reportId: b.id, createdBy: "u", now: new Date() });
    await revokeShare(db, revoked.id, organizationId, new Date());
    const expired = await createShare(db, { organizationId, reportId: b.id, createdBy: "u", now: new Date(Date.now() - 5 * DAY), days: 1 });
    expect([live.id, expired.id].length).toBe(2);

    const all = await listReports(db, organizationId);
    expect(all.total).toBe(2);
    expect(all.rows.map((r) => r.id).sort()).toEqual([a.id, b.id].sort());
    expect(all.rows.find((r) => r.id === b.id)?.activeShares).toBe(1);
    expect(all.rows.find((r) => r.id === a.id)?.activeShares).toBe(0);
    expect((await listReports(db, organizationId, { status: "published" })).rows.map((r) => r.id)).toEqual([b.id]);
    expect((await listReports(db, organizationId, { status: "retired" })).total).toBe(0);
    expect((await listReports(db, organizationId, { limit: 1 })).rows).toHaveLength(1);
  });

  it("summarises reports, leads, public scans, today's spend and live links without mixing organizations", async () => {
    const { organizationId } = await seedOrg(db);
    const publicOrg = (await seedOrg(db)).organizationId;
    const { websiteId } = await seedOrg(db);
    const r = await saveReport(db, { organizationId, doc, createdBy: "usr_a" });
    await approveReport(db, r.id, organizationId, "usr_b", T0);
    await createShare(db, { organizationId, reportId: r.id, createdBy: "u", now: new Date() });

    const e = eng(db);
    const lead = (status: "new" | "reviewing", suppressed = false) => ({ id: newId("prospect"), organizationId, leadKey: newId("prospect"), name: "L", source: "csv" as const, status, suppressed });
    await e.insert(prospects).values([lead("new"), lead("new"), lead("reviewing"), lead("new", true)]);
    await e.insert(usageLogs).values([
      { id: newId("usage"), organizationId, provider: "x", operation: "y", units: 1, costUsd: 0.25, estimated: false, outcome: "ok", at: T0 },
      { id: newId("usage"), organizationId, provider: "x", operation: "y", units: 1, costUsd: 9, estimated: false, outcome: "ok", at: new Date(T0.getTime() - 2 * DAY) },
    ]);
    const job = (status: "succeeded" | "failed" | "queued", at: Date) => ({ id: newId("job"), organizationId: publicOrg, websiteId, level: "quick" as const, status, origin: "public" as const, requestedBy: "visitor", createdAt: at });
    await e.insert(auditJobs).values([job("succeeded", T0), job("failed", T0), job("queued", T0), job("succeeded", new Date(T0.getTime() - 3 * DAY))]);

    const o = await studioOverview(db, { organizationId, publicOrganizationId: publicOrg, now: new Date(T0.getTime() + 60_000) });
    expect(o.reports).toMatchObject({ draft: 0, approved: 1 });
    expect(o.leads).toEqual({ new: 2, reviewing: 1 });
    expect(o.publicScans24h).toEqual({ total: 3, succeeded: 1, failed: 1 });
    expect(o.spentTodayUsd).toBeCloseTo(0.25);
    expect(o.activeLinks).toBe(1);
    expect((await studioOverview(db, { organizationId, publicOrganizationId: null, now: T0 })).publicScans24h.total).toBe(0);
  });

  it("returns recent audit entries newest first with the actor's name when it is a person", async () => {
    const { organizationId } = await seedOrg(db);
    await saveBudgetSettings(db, { organizationId, actor: "usr_nobody", patch: { dailyUsdCap: 1 }, now: T0 });
    await saveBudgetSettings(db, { organizationId, actor: "usr_nobody", patch: { dailyUsdCap: 2 }, now: T0 });
    const rows = await recentAudit(db, organizationId, 10);
    expect(rows).toHaveLength(2);
    expect(rows[0].seq).toBeGreaterThan(rows[1].seq);
    expect(rows[0].action).toBe("settings.budget");
    expect(rows[0].actorName).toBeNull();
    expect((await recentAudit(db, organizationId, 1))).toHaveLength(1);
  });
});
