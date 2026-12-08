import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { auditJobs, jobSteps, settings, usageLogs } from "@/engine/db/schema";
import { eng } from "@/engine/db/util";
import { cancelJob, claimStep, enqueueJob, failExhaustedLeases, finishStep, jobProgress } from "@/engine/jobs/queue";
import { runOneStep } from "@/engine/jobs/worker";
import { CLOSED_BUDGET, createBudgetGate, decideSpend } from "@/engine/jobs/budget";
import { memoryDb, planOf, seedOrg, step } from "./fixtures/db";

let db: Db;
let close: () => Promise<void>;
let org: { organizationId: string; websiteId: string };
const T0 = new Date("2026-12-07T12:00:00Z");
const at = (secs: number) => new Date(T0.getTime() + secs * 1000);

beforeAll(async () => {
  ({ db, close } = await memoryDb());
});
afterAll(async () => close());
// claimStep is global across organizations by design, so every test starts from an empty queue.
beforeEach(async () => {
  await eng(db).execute(sql`DELETE FROM gi_audit_jobs`);
});

async function newJob(steps = [step("a")], over: Partial<Parameters<typeof enqueueJob>[1]> = {}) {
  org = await seedOrg(db);
  const r = await enqueueJob(db, { ...org, level: "quick", origin: "studio", requestedBy: "t", plan: planOf(...steps), ...over }, T0);
  return { ...org, ...r };
}
const jobRow = async (id: string) => (await eng(db).select().from(auditJobs).where(eq(auditJobs.id, id)))[0];
const stepRow = async (jobId: string, key: string) => (await eng(db).select().from(jobSteps).where(eq(jobSteps.jobId, jobId))).find((s) => s.key === key)!;

describe("enqueue", () => {
  it("is idempotent per organization key", async () => {
    const first = await newJob([step("a")], { idempotencyKey: "k1" });
    const again = await enqueueJob(db, { organizationId: first.organizationId, websiteId: first.websiteId, level: "quick", origin: "api", requestedBy: "t", plan: planOf(step("a")), idempotencyKey: "k1" });
    expect(again).toEqual({ jobId: first.jobId, deduped: true });
  });
  it("rejects duplicate step keys and unknown dependencies", async () => {
    const o = await seedOrg(db);
    const base = { ...o, level: "quick" as const, origin: "api" as const, requestedBy: "t" };
    await expect(enqueueJob(db, { ...base, plan: planOf(step("a"), step("a")) })).rejects.toThrow(/duplicate/);
    await expect(enqueueJob(db, { ...base, plan: planOf(step("a", { dependsOn: ["ghost"] })) })).rejects.toThrow(/unknown step/);
  });
});

describe("claiming", () => {
  it("honours dependencies: a dependent step is not claimable until its dependency is satisfied", async () => {
    const j = await newJob([step("crawl"), step("score", { dependsOn: ["crawl"] })]);
    const first = await claimStep(db, { owner: "w1", leaseMs: 60_000, now: at(1) });
    expect(first?.key).toBe("crawl");
    expect(await claimStep(db, { owner: "w2", leaseMs: 60_000, now: at(2) })).toBeNull();
    await finishStep(db, first!, { status: "succeeded" }, at(3));
    const second = await claimStep(db, { owner: "w2", leaseMs: 60_000, now: at(4) });
    expect(second?.key).toBe("score");
    await finishStep(db, second!, { status: "succeeded" }, at(5));
    expect((await jobRow(j.jobId)).status).toBe("succeeded");
  });

  it("never hands the same step to two workers", async () => {
    await newJob([step("only")]);
    const [a, b] = await Promise.all([claimStep(db, { owner: "w1", leaseMs: 60_000, now: at(1) }), claimStep(db, { owner: "w2", leaseMs: 60_000, now: at(1) })]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });

  it("hands out each of many steps exactly once under a burst of claims", async () => {
    await newJob(Array.from({ length: 6 }, (_, i) => step(`s${i}`)));
    const claims = await Promise.all(Array.from({ length: 10 }, (_, i) => claimStep(db, { owner: `w${i}`, leaseMs: 60_000, now: at(1) })));
    const got = claims.filter((c): c is NonNullable<typeof c> => c !== null);
    expect(got).toHaveLength(6);
    expect(new Set(got.map((c) => c.id)).size).toBe(6);
    // NOTE: PGlite serialises statements on one connection, so this proves the lease and status logic.
    // True row-lock contention (FOR UPDATE SKIP LOCKED) can only be exercised against a real Postgres.
  });

  it("reclaims a step whose lease expired while attempts remain", async () => {
    await newJob([step("x", { maxAttempts: 2 })]);
    const first = await claimStep(db, { owner: "dead", leaseMs: 1000, now: at(1) });
    expect(first?.attempt).toBe(1);
    expect(await claimStep(db, { owner: "w2", leaseMs: 1000, now: at(1.5) })).toBeNull(); // lease still valid
    const again = await claimStep(db, { owner: "w2", leaseMs: 1000, now: at(10) });
    expect(again?.id).toBe(first?.id);
    expect(again?.attempt).toBe(2);
  });

  it("fails a step whose lease expired on its last attempt, so the job can settle", async () => {
    const j = await newJob([step("x", { maxAttempts: 1 })]);
    await claimStep(db, { owner: "dead", leaseMs: 1000, now: at(1) });
    expect(await claimStep(db, { owner: "w2", leaseMs: 1000, now: at(10) })).toBeNull();
    expect(await failExhaustedLeases(db, at(10))).toBe(1);
    expect((await stepRow(j.jobId, "x")).status).toBe("failed");
    expect((await jobRow(j.jobId)).status).toBe("failed");
  });

  it("limits concurrent running jobs per organization", async () => {
    const o = await seedOrg(db);
    await eng(db).insert(settings).values({ organizationId: o.organizationId, maxConcurrentJobs: 1 });
    const mk = (k: string) => enqueueJob(db, { ...o, level: "quick", origin: "batch", requestedBy: "t", plan: planOf(step(k)) }, T0);
    const j1 = await mk("one");
    const j2 = await mk("two");
    const s1 = await claimStep(db, { owner: "w", leaseMs: 60_000, now: at(1) });
    expect(s1?.jobId).toBe(j1.jobId);
    // job one is running and its only step is leased, so job two must wait
    expect(await claimStep(db, { owner: "w", leaseMs: 60_000, now: at(2) })).toBeNull();
    await finishStep(db, s1!, { status: "succeeded" }, at(3));
    expect((await claimStep(db, { owner: "w", leaseMs: 60_000, now: at(4) }))?.jobId).toBe(j2.jobId);
  });
});

describe("outcomes and job status", () => {
  it("unavailable counts as satisfied, and the job ends partial", async () => {
    const j = await newJob([step("psi"), step("score", { dependsOn: ["psi"] })]);
    const a = (await claimStep(db, { owner: "w", leaseMs: 60_000, now: at(1) }))!;
    await finishStep(db, a, { status: "unavailable", message: "PageSpeed quota exhausted" }, at(2));
    const b = (await claimStep(db, { owner: "w", leaseMs: 60_000, now: at(3) }))!;
    expect(b.key).toBe("score");
    await finishStep(db, b, { status: "succeeded" }, at(4));
    expect((await jobRow(j.jobId)).status).toBe("partial");
    expect((await stepRow(j.jobId, "psi")).message).toBe("PageSpeed quota exhausted");
  });

  it("a permanently failed step skips its dependents with a reason", async () => {
    const j = await newJob([step("crawl", { maxAttempts: 1 }), step("score", { dependsOn: ["crawl"] })]);
    const a = (await claimStep(db, { owner: "w", leaseMs: 60_000, now: at(1) }))!;
    await finishStep(db, a, { status: "failed", retryable: false, message: "Site refused the connection" }, at(2));
    const s = await stepRow(j.jobId, "score");
    expect(s.status).toBe("skipped");
    expect(s.message).toMatch(/did not complete/);
    const job = await jobRow(j.jobId);
    expect(job.status).toBe("failed");
    expect(job.error).toBe("Site refused the connection");
  });

  it("retries a retryable failure with exponential backoff and then succeeds", async () => {
    const j = await newJob([step("flaky", { maxAttempts: 3 })]);
    const a = (await claimStep(db, { owner: "w", leaseMs: 60_000, now: at(1) }))!;
    await finishStep(db, a, { status: "failed", retryable: true, message: "502" }, at(2));
    expect((await stepRow(j.jobId, "flaky")).status).toBe("pending");
    expect(await claimStep(db, { owner: "w", leaseMs: 60_000, now: at(10) })).toBeNull(); // backoff 30 s not elapsed
    const b = (await claimStep(db, { owner: "w", leaseMs: 60_000, now: at(40) }))!;
    expect(b.attempt).toBe(2);
    await finishStep(db, b, { status: "succeeded" }, at(41));
    expect((await jobRow(j.jobId)).status).toBe("succeeded");
  });
});

describe("progress is derived from real steps", () => {
  it("weights completed steps and never moves without a step finishing", async () => {
    const j = await newJob([step("a", { weight: 1 }), step("b", { weight: 3 })]);
    expect((await jobProgress(db, j.jobId))!.fraction).toBe(0);
    const a = (await claimStep(db, { owner: "w", leaseMs: 60_000, now: at(1) }))!;
    expect((await jobProgress(db, j.jobId))!.fraction).toBe(0); // leased but not finished
    expect((await jobProgress(db, j.jobId))!.current).toBe(a.label);
    await finishStep(db, a, { status: "succeeded" }, at(2));
    const p = (await jobProgress(db, j.jobId))!;
    expect(p.fraction).toBeCloseTo(0.25, 5);
    const b = (await claimStep(db, { owner: "w", leaseMs: 60_000, now: at(3) }))!;
    await finishStep(db, b, { status: "succeeded" }, at(4));
    expect((await jobProgress(db, j.jobId))!.fraction).toBe(1);
  });

  it("cancelling stops pending steps", async () => {
    const j = await newJob([step("a"), step("b", { dependsOn: ["a"] })]);
    await cancelJob(db, j.jobId, at(1));
    expect((await jobRow(j.jobId)).status).toBe("cancelled");
    expect(await claimStep(db, { owner: "w", leaseMs: 60_000, now: at(2) })).toBeNull();
    expect((await jobProgress(db, j.jobId))!.fraction).toBe(1);
  });
});

describe("worker", () => {
  const ctx = () => ({ signal: new AbortController().signal, now: () => T0.toISOString(), budget: createBudgetGate(db, { organizationId: org.organizationId, jobId: null, level: "quick" }) });

  it("dispatches by key prefix and records the outcome", async () => {
    const j = await newJob([step("crawl:subject")]);
    let seen = "";
    const r = await runOneStep({ db, owner: "w", now: () => at(1), handlers: { crawl: async (rt) => ((seen = rt.siteKey), { status: "succeeded" }) }, providerContext: ctx });
    expect(r).toMatchObject({ ran: true, stepKey: "crawl:subject" });
    expect(seen).toBe("subject");
    expect((await jobRow(j.jobId)).status).toBe("succeeded");
  });

  it("a throwing handler fails the step with the real reason instead of inventing data", async () => {
    const j = await newJob([step("boom:subject", { maxAttempts: 1 })]);
    const r = await runOneStep({ db, owner: "w", now: () => at(1), handlers: { boom: async () => { throw new Error("kaput"); } }, providerContext: ctx });
    expect(r.outcome).toMatchObject({ status: "failed" });
    expect((await stepRow(j.jobId, "boom:subject")).message).toMatch(/kaput/);
  });

  it("a missing handler is a permanent failure", async () => {
    const j = await newJob([step("nohandler:x", { maxAttempts: 3 })]);
    await runOneStep({ db, owner: "w", now: () => at(1), handlers: {}, providerContext: ctx });
    expect((await stepRow(j.jobId, "nohandler:x")).status).toBe("failed");
  });

  it("an idle queue does nothing", async () => {
    const r = await runOneStep({ db, owner: "w", now: () => at(1000), handlers: {}, providerContext: ctx });
    expect(r.ran).toBe(false);
  });
});

describe("budget policy: closed by default", () => {
  const open = { dailyUsdCap: 10, perScanUsdCap: { quick: 1, competitive: 3, growth: 8 }, killSwitches: {} };
  const none = { spentTodayUsd: 0, spentJobUsd: 0, reservedUsd: 0 };

  it("refuses every paid call until an administrator sets caps", () => {
    const d = decideSpend(CLOSED_BUDGET, none, { capability: "serp", estimatedUsd: 0.01 }, "quick");
    expect(d).toMatchObject({ ok: false, reason: "disabled" });
  });
  it("lets free calls through when nothing is switched off", () => {
    expect(decideSpend(CLOSED_BUDGET, none, { capability: "lighthouse", estimatedUsd: 0 }, "quick")).toEqual({ ok: true });
  });
  it("enforces the per-scan and daily caps including reservations in flight", () => {
    expect(decideSpend(open, { ...none, spentJobUsd: 0.95 }, { capability: "serp", estimatedUsd: 0.1 }, "quick")).toMatchObject({ reason: "scan_cap" });
    expect(decideSpend(open, { ...none, spentTodayUsd: 9.95 }, { capability: "serp", estimatedUsd: 0.1 }, "growth")).toMatchObject({ reason: "daily_cap" });
    expect(decideSpend(open, { ...none, reservedUsd: 0.95 }, { capability: "serp", estimatedUsd: 0.1 }, "quick")).toMatchObject({ reason: "scan_cap" });
    expect(decideSpend(open, none, { capability: "serp", estimatedUsd: 0.1 }, "quick")).toEqual({ ok: true });
  });
  it("kill switches stop paid calls, and a capability switch stops even free calls", () => {
    expect(decideSpend({ ...open, killSwitches: { global_paid: true } }, none, { capability: "serp", estimatedUsd: 0.1 }, "quick")).toMatchObject({ reason: "kill_switch" });
    expect(decideSpend({ ...open, killSwitches: { global_paid: true } }, none, { capability: "lighthouse", estimatedUsd: 0 }, "quick")).toEqual({ ok: true });
    expect(decideSpend({ ...open, killSwitches: { lighthouse: true } }, none, { capability: "lighthouse", estimatedUsd: 0 }, "quick")).toMatchObject({ reason: "kill_switch" });
  });
  it("the Everything switch refuses every paid call, even with budgets open, while free measurements still run", () => {
    const stopped = { ...open, killSwitches: { all: true } };
    for (const capability of ["serp", "keywords", "backlinks", "ai_visibility", "llm", "places", "discovery", "psi", "other"] as const) {
      expect(decideSpend(stopped, none, { capability, estimatedUsd: 0.1 }, "growth")).toMatchObject({ ok: false, reason: "kill_switch" });
    }
    expect(decideSpend(stopped, none, { capability: "lighthouse", estimatedUsd: 0 }, "quick")).toEqual({ ok: true });
  });
});

describe("budget gate against the ledger", () => {
  it("records usage, accumulates job spend, and logs blocked attempts", async () => {
    const j = await newJob([step("a")]);
    await eng(db).insert(settings).values({ organizationId: j.organizationId, dailyUsdCap: 1, perScanUsdCap: { quick: 0.5, competitive: 1, growth: 1 } });
    const gate = createBudgetGate(db, { organizationId: j.organizationId, jobId: j.jobId, level: "quick", now: () => T0 });

    const r1 = await gate.reserve({ provider: "dataforseo", operation: "serp", capability: "serp", estimatedUsd: 0.3 });
    expect(r1.ok).toBe(true);
    // a second reservation while the first is in flight would exceed the 0.5 scan cap
    const r2 = await gate.reserve({ provider: "dataforseo", operation: "serp", capability: "serp", estimatedUsd: 0.3 });
    expect(r2).toMatchObject({ ok: false, reason: "scan_cap" });
    if (r1.ok) r1.release();
    await gate.record({ provider: "dataforseo", operation: "serp", costUsd: 0.3, estimated: true, outcome: "ok" });
    expect((await jobRow(j.jobId)).spentUsd).toBeCloseTo(0.3, 5);

    const r3 = await gate.reserve({ provider: "dataforseo", operation: "serp", capability: "serp", estimatedUsd: 0.3 });
    expect(r3).toMatchObject({ ok: false, reason: "scan_cap" }); // 0.3 spent + 0.3 > 0.5
    const logs = await eng(db).select().from(usageLogs).where(eq(usageLogs.jobId, j.jobId));
    expect(logs.filter((l) => l.outcome === "blocked_by_budget")).toHaveLength(2);
    expect(logs.filter((l) => l.outcome === "ok")).toHaveLength(1);
  });

  it("an organization with no settings row is closed", async () => {
    const j = await newJob([step("a")]);
    const gate = createBudgetGate(db, { organizationId: j.organizationId, jobId: j.jobId, level: "quick" });
    expect(await gate.reserve({ provider: "x", operation: "y", capability: "other", estimatedUsd: 0.01 })).toMatchObject({ ok: false, reason: "disabled" });
  });
});
