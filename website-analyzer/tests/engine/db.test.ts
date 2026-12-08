import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { applyEngineMigrations } from "@/engine/db/migrate";
import { ALL_TABLES, auditJobs, auditSnapshots, evidenceRecords, jobSteps, organizations, reports, reportShares, scoringResults, websites } from "@/engine/db/schema";
import { newId, hashToken, newToken } from "@/engine/core/ids";

let client: PGlite;
let db: Db;
const NOW = new Date("2026-12-07T12:00:00Z");

async function seed() {
  const orgId = newId("organization");
  await db.insert(organizations).values({ id: orgId, name: "Test", slug: `t-${orgId}` });
  const webId = newId("website");
  await db.insert(websites).values({ id: webId, organizationId: orgId, url: "https://example.test", host: "example.test", domain: "example.test" });
  const jobId = newId("job");
  await db.insert(auditJobs).values({ id: jobId, organizationId: orgId, websiteId: webId, level: "quick", origin: "studio", requestedBy: "test" });
  const snapId = newId("snapshot");
  await db.insert(auditSnapshots).values({ id: snapId, organizationId: orgId, jobId, websiteId: webId, siteKey: "subject", kind: "subject", level: "quick", methodologyVersion: "kgs-1.0.0" });
  return { orgId, webId, jobId, snapId };
}

beforeAll(async () => {
  client = new PGlite();
  db = drizzle(client) as unknown as Db;
});
afterAll(async () => client.close());

describe("engine migrations", () => {
  it("apply once and are idempotent on re-run", async () => {
    const first = await applyEngineMigrations(db);
    expect(first.applied.length).toBeGreaterThan(0);
    const second = await applyEngineMigrations(db);
    expect(second.applied).toEqual([]);
  });

  it("create every table declared in the schema", async () => {
    const res = await client.query<{ table_name: string }>("select table_name from information_schema.tables where table_schema = 'public'");
    const present = new Set(res.rows.map((r) => r.table_name));
    expect(Object.keys(ALL_TABLES).length).toBeGreaterThanOrEqual(38);
    for (const t of Object.values(ALL_TABLES)) {
      const name = (t as unknown as Record<symbol, string>)[Object.getOwnPropertySymbols(t).find((s) => s.description === "drizzle:Name")!];
      expect(present.has(name), `missing table ${name}`).toBe(true);
    }
  });

  it("every table name carries the gi_ prefix so they cannot collide with another app's tables in a shared database", async () => {
    const res = await client.query<{ table_name: string }>("select table_name from information_schema.tables where table_schema = 'public'");
    for (const r of res.rows) expect(r.table_name.startsWith("gi_"), r.table_name).toBe(true);
  });
});

describe("relational behaviour the engine depends on", () => {
  it("deleting a job cascades through steps, snapshots, evidence and results (one-statement retention)", async () => {
    const { orgId, jobId, snapId } = await seed();
    await db.insert(jobSteps).values({ id: newId("step"), jobId, organizationId: orgId, key: "crawl:subject", label: "Crawl" });
    await db.insert(evidenceRecords).values({
      id: newId("evidence"), organizationId: orgId, snapshotId: snapId, siteKey: "subject", kind: "page.signals",
      payload: { ok: true }, provenance: { mode: "live", provider: "crawler", collectedAt: NOW.toISOString() }, mode: "live", provider: "crawler", collectedAt: NOW,
    });
    await db.insert(scoringResults).values({
      id: newId("result"), organizationId: orgId, snapshotId: snapId, ruleId: "seo.title.length", ruleVersion: 1, category: "seo", group: "readiness",
      status: "scored", score: 1, weight: 1, severity: "info", result: {} as never, scoredAt: NOW,
    });
    await db.delete(auditJobs).where(eq(auditJobs.id, jobId));
    for (const t of ["gi_job_steps", "gi_audit_snapshots", "gi_evidence_records", "gi_scoring_results"]) {
      const r = await db.execute(sql.raw(`select count(*)::int as n from ${t} where ${t === "gi_job_steps" ? `job_id = '${jobId}'` : t === "gi_audit_snapshots" ? `job_id = '${jobId}'` : `snapshot_id = '${snapId}'`}`));
      const rows = (r as unknown as { rows: Array<{ n: number }> }).rows;
      expect(rows[0].n, t).toBe(0);
    }
  });

  it("enforces one result per rule per snapshot and one step per key per job", async () => {
    const { orgId, jobId, snapId } = await seed();
    await db.insert(jobSteps).values({ id: newId("step"), jobId, organizationId: orgId, key: "k", label: "k" });
    await expect(db.insert(jobSteps).values({ id: newId("step"), jobId, organizationId: orgId, key: "k", label: "k" })).rejects.toThrow();
    const row = { organizationId: orgId, snapshotId: snapId, ruleId: "r", ruleVersion: 1, category: "seo" as const, group: "readiness" as const, status: "scored" as const, score: 1, weight: 1, severity: "info" as const, result: {} as never, scoredAt: NOW };
    await db.insert(scoringResults).values({ id: newId("result"), ...row });
    await expect(db.insert(scoringResults).values({ id: newId("result"), ...row })).rejects.toThrow();
  });

  it("job idempotency keys are unique per organization", async () => {
    const { orgId, webId } = await seed();
    const base = { organizationId: orgId, websiteId: webId, level: "quick" as const, origin: "api" as const, requestedBy: "t", idempotencyKey: "same-key" };
    await db.insert(auditJobs).values({ id: newId("job"), ...base });
    await expect(db.insert(auditJobs).values({ id: newId("job"), ...base })).rejects.toThrow();
  });

  it("share tokens are stored only as unique hashes", async () => {
    const { orgId, jobId, snapId } = await seed();
    const reportId = newId("report");
    await db.insert(reports).values({ id: reportId, organizationId: orgId, jobId, snapshotId: snapId, type: "public", title: "t", methodologyVersion: "kgs-1.0.0", document: {}, createdBy: "t" });
    const token = newToken();
    const tokenHash = hashToken(token);
    expect(tokenHash).not.toContain(token);
    await db.insert(reportShares).values({ id: newId("share"), organizationId: orgId, reportId, tokenHash, kind: "report_link", expiresAt: new Date(NOW.getTime() + 86_400_000), createdBy: "t" });
    await expect(db.insert(reportShares).values({ id: newId("share"), organizationId: orgId, reportId, tokenHash, kind: "report_link", expiresAt: NOW, createdBy: "t" })).rejects.toThrow();
  });

  it("a website host is unique per organization", async () => {
    const { orgId } = await seed();
    await expect(db.insert(websites).values({ id: newId("website"), organizationId: orgId, url: "https://example.test", host: "example.test", domain: "example.test" })).rejects.toThrow();
  });
});
