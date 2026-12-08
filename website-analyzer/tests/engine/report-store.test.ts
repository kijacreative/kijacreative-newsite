import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { eng } from "@/engine/db/util";
import { reportShares } from "@/engine/db/schema";
import { approveReport, createShare, listShares, loadReport, MAX_LINK_DAYS, publishReport, ReportStateError, resolveShare, retireReport, revokeShare, saveReport } from "@/engine/reports/store";
import type { ReportDocument } from "@/engine/reports/types";
import { memoryDb, seedOrg } from "./fixtures/db";
import { cand, fakeWeb, run, shop } from "./fixtures/fake-web";

const T0 = new Date("2026-12-07T12:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);
const DAY = 86_400_000;

let db: Db;
let close: () => Promise<void>;
let organizationId: string;
let doc: ReportDocument;

beforeAll(async () => {
  ({ db, close } = await memoryDb());
  ({ organizationId } = await seedOrg(db));
  const web = fakeWeb({ "subject.test": shop({ brand: "Subject Shop" }), "peer-one.test": shop({ brand: "Peer One", withAbout: true }) });
  doc = (await run(web, [cand("peer-one.test", "Peer One")])).result.report;
});
afterAll(async () => close());

const approved = async () => {
  const { id } = await saveReport(db, { organizationId, doc, createdBy: "usr_a" });
  await approveReport(db, id, organizationId, "usr_b", T0);
  return id;
};

describe("stored reports", () => {
  it("keeps the internal sales brief out of the stored document and returns it only to staff", async () => {
    expect(doc.internal).toBeDefined();
    const { id } = await saveReport(db, { organizationId, doc, createdBy: "usr_a" });
    const plain = await loadReport(db, id);
    expect(plain?.document.internal).toBeUndefined();
    expect(JSON.stringify(plain?.document)).not.toMatch(/talkingPoints|discoveryQuestions/);
    const staff = await loadReport(db, id, { includeInternal: true });
    expect(staff?.document.internal?.talkingPoints.length).toBeGreaterThan(0);
  });

  it("gives the stored document its own id and starts as a draft", async () => {
    const { id } = await saveReport(db, { organizationId, doc, createdBy: "usr_a" });
    const r = await loadReport(db, id);
    expect(r?.status).toBe("draft");
    expect(r?.document.id).toBe(id);
    expect(r?.methodologyVersion).toBe(doc.methodology.version);
  });

  it("moves draft to approved to published, and refuses to skip a step", async () => {
    const { id } = await saveReport(db, { organizationId, doc, createdBy: "usr_a" });
    await expect(publishReport(db, id, organizationId, T0)).rejects.toBeInstanceOf(ReportStateError);
    await approveReport(db, id, organizationId, "usr_b", T0);
    await expect(approveReport(db, id, organizationId, "usr_b", T0)).rejects.toBeInstanceOf(ReportStateError);
    await publishReport(db, id, organizationId, T0);
    expect((await loadReport(db, id))?.status).toBe("published");
  });
});

describe("share links", () => {
  it("refuses to make a link for a report no person has approved", async () => {
    const { id } = await saveReport(db, { organizationId, doc, createdBy: "usr_a" });
    await expect(createShare(db, { organizationId, reportId: id, createdBy: "usr_a", now: T0 })).rejects.toThrow(/approved by a person/);
  });

  it("refuses to link a report in another organization", async () => {
    const id = await approved();
    await expect(createShare(db, { organizationId: "org_someone_else", reportId: id, createdBy: "x", now: T0 })).rejects.toBeInstanceOf(ReportStateError);
  });

  it("stores only the hash of the token, never the token", async () => {
    const reportId = await approved();
    const s = await createShare(db, { organizationId, reportId, createdBy: "usr_a", now: T0 });
    const rows = await eng(db).select().from(reportShares).where(eq(reportShares.id, s.id));
    expect(rows[0]?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows[0])).not.toContain(s.token);
    expect(s.token.length).toBeGreaterThanOrEqual(30);
  });

  it("opens an approved report through its link as a public render with nothing internal, and counts the view", async () => {
    const reportId = await approved();
    const s = await createShare(db, { organizationId, reportId, createdBy: "usr_a", now: T0 });
    const r = await resolveShare(db, s.token, later(1000));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.report.audience).toBe("public");
    expect(r.report.internal).toBeUndefined();
    expect(JSON.stringify(r.report)).not.toMatch(/talkingPoints|discoveryQuestions/);
    const [row] = await listShares(db, reportId);
    expect(row?.viewCount).toBe(1);
    expect(row?.lastViewedAt?.getTime()).toBe(later(1000).getTime());
  });

  it("expires: default 14 days, never longer than 90, never shorter than a day", async () => {
    const reportId = await approved();
    const dflt = await createShare(db, { organizationId, reportId, createdBy: "u", now: T0 });
    expect(dflt.expiresAt.getTime() - T0.getTime()).toBe(14 * DAY);
    const huge = await createShare(db, { organizationId, reportId, createdBy: "u", now: T0, days: 4000 });
    expect(huge.expiresAt.getTime() - T0.getTime()).toBe(MAX_LINK_DAYS * DAY);
    const tiny = await createShare(db, { organizationId, reportId, createdBy: "u", now: T0, days: 0 });
    expect(tiny.expiresAt.getTime() - T0.getTime()).toBe(DAY);
    expect((await resolveShare(db, dflt.token, later(13 * DAY))).ok).toBe(true);
    const gone = await resolveShare(db, dflt.token, later(14 * DAY));
    expect(gone).toEqual({ ok: false, reason: "expired" });
  });

  it("stops working the moment it is revoked, and revoking twice is harmless", async () => {
    const reportId = await approved();
    const s = await createShare(db, { organizationId, reportId, createdBy: "u", now: T0 });
    expect((await resolveShare(db, s.token, later(10))).ok).toBe(true);
    expect(await revokeShare(db, s.id, organizationId, later(20))).toEqual({ reportId });
    expect(await revokeShare(db, s.id, organizationId, later(30))).toBeNull();
    expect(await resolveShare(db, s.token, later(40))).toEqual({ ok: false, reason: "revoked" });
  });

  it("cannot be revoked from another organization", async () => {
    const reportId = await approved();
    const s = await createShare(db, { organizationId, reportId, createdBy: "u", now: T0 });
    expect(await revokeShare(db, s.id, "org_other", later(10))).toBeNull();
    expect((await resolveShare(db, s.token, later(20))).ok).toBe(true);
  });

  it("honours a view limit and never counts past it, even for simultaneous visits", async () => {
    const reportId = await approved();
    const s = await createShare(db, { organizationId, reportId, createdBy: "u", now: T0, maxViews: 2 });
    const results = await Promise.all([1, 2, 3, 4, 5].map((i) => resolveShare(db, s.token, later(i))));
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(results.filter((r) => !r.ok && r.reason === "exhausted")).toHaveLength(3);
    const [row] = await listShares(db, reportId);
    expect(row?.viewCount).toBe(2);
  });

  it("rejects a bad view limit", async () => {
    const reportId = await approved();
    for (const maxViews of [0, -1, 1.5]) {
      await expect(createShare(db, { organizationId, reportId, createdBy: "u", now: T0, maxViews })).rejects.toBeInstanceOf(ReportStateError);
    }
  });

  it("refuses to approve, publish or retire a report through another organization's id", async () => {
    const { id } = await saveReport(db, { organizationId, doc, createdBy: "usr_a" });
    const other = (await seedOrg(db)).organizationId;
    await expect(approveReport(db, id, other, "usr_x", T0)).rejects.toBeInstanceOf(ReportStateError);
    await approveReport(db, id, organizationId, "usr_b", T0);
    await expect(publishReport(db, id, other, T0)).rejects.toBeInstanceOf(ReportStateError);
    await expect(retireReport(db, id, other)).rejects.toBeInstanceOf(ReportStateError);
    expect((await loadReport(db, id))?.status).toBe("approved");
    await expect(retireReport(db, "rpt_missing", organizationId)).rejects.toBeInstanceOf(ReportStateError);
  });

  it("stops every link when the report is retired", async () => {
    const reportId = await approved();
    const a = await createShare(db, { organizationId, reportId, createdBy: "u", now: T0 });
    const b = await createShare(db, { organizationId, reportId, createdBy: "u", now: T0 });
    await retireReport(db, reportId, organizationId);
    expect(await resolveShare(db, a.token, later(5))).toEqual({ ok: false, reason: "unavailable" });
    expect(await resolveShare(db, b.token, later(5))).toEqual({ ok: false, reason: "unavailable" });
  });

  it("treats guesses and malformed tokens as not found without touching the database", async () => {
    for (const t of ["", "short", "x".repeat(200), "has spaces and ../ slashes", "'; drop table gi_reports; --"]) {
      expect(await resolveShare(db, t, T0)).toEqual({ ok: false, reason: "not_found" });
    }
    expect(await resolveShare(db, "A".repeat(32), T0)).toEqual({ ok: false, reason: "not_found" });
  });

  it("gives each link its own token, so revoking one leaves the others open", async () => {
    const reportId = await approved();
    const a = await createShare(db, { organizationId, reportId, createdBy: "u", now: T0 });
    const b = await createShare(db, { organizationId, reportId, createdBy: "u", now: T0 });
    expect(a.token).not.toBe(b.token);
    await revokeShare(db, a.id, organizationId, later(1));
    expect((await resolveShare(db, b.token, later(2))).ok).toBe(true);
  });
});

describe("report file check", () => {
  it("accepts a real report and rejects files that are not one, with a sentence that says why", async () => {
    const { reportProblem } = await import("@/engine/reports/validate");
    expect(reportProblem(JSON.parse(JSON.stringify(doc)))).toBeNull();
    expect(reportProblem(null)).toMatch(/not a report/);
    expect(reportProblem([])).toMatch(/not a report/);
    expect(reportProblem({})).toMatch(/no type/);
    expect(reportProblem({ ...doc, headline: {} })).toMatch(/no title/);
    expect(reportProblem({ ...doc, methodology: {} })).toMatch(/method version/);
    expect(reportProblem({ ...doc, isLive: undefined })).toMatch(/live or demonstration/);
    expect(reportProblem({ ...doc, findings: "x" })).toMatch(/findings/);
    expect(reportProblem({ ...doc, isLive: true, dataModes: ["live", "demo"] })).toMatch(/demonstration data/);
  });
});
