import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { appendAudit, redactAuditData, verifyAuditChain } from "@/engine/db/audit-log";
import { eng } from "@/engine/db/util";
import { memoryDb, seedOrg } from "./fixtures/db";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await memoryDb()));
afterAll(async () => close());

describe("hash-chained audit log", () => {
  it("verifies an untouched chain", async () => {
    const { organizationId } = await seedOrg(db);
    for (let i = 0; i < 5; i++) await appendAudit(db, { organizationId, actor: "u1", action: "report.approve", targetType: "report", targetId: `r${i}`, data: { i } }, new Date(Date.UTC(2026, 11, 7, 12, 0, i)));
    expect(await verifyAuditChain(db, organizationId)).toEqual({ ok: true, checked: 5 });
  });

  it("detects an edited row at the exact position", async () => {
    const { organizationId } = await seedOrg(db);
    const seqs: number[] = [];
    for (let i = 0; i < 4; i++) seqs.push((await appendAudit(db, { organizationId, actor: "u", action: "a", data: { i } })).seq);
    await eng(db).execute(sql`UPDATE gi_audit_log SET actor = 'attacker' WHERE seq = ${seqs[2]}`);
    expect(await verifyAuditChain(db, organizationId)).toMatchObject({ ok: false, brokenAtSeq: seqs[2] });
  });

  it("detects a deleted row", async () => {
    const { organizationId } = await seedOrg(db);
    const seqs: number[] = [];
    for (let i = 0; i < 4; i++) seqs.push((await appendAudit(db, { organizationId, actor: "u", action: "a", data: { i } })).seq);
    await eng(db).execute(sql`DELETE FROM gi_audit_log WHERE seq = ${seqs[1]}`);
    expect((await verifyAuditChain(db, organizationId)).ok).toBe(false);
  });

  it("keeps the chain valid under concurrent appends", async () => {
    const { organizationId } = await seedOrg(db);
    await Promise.all(Array.from({ length: 12 }, (_, i) => appendAudit(db, { organizationId, actor: "u", action: "concurrent", data: { i } })));
    expect(await verifyAuditChain(db, organizationId)).toEqual({ ok: true, checked: 12 });
  });

  it("chains are independent per organization", async () => {
    const a = await seedOrg(db);
    const b = await seedOrg(db);
    await appendAudit(db, { organizationId: a.organizationId, actor: "u", action: "x" });
    await appendAudit(db, { organizationId: b.organizationId, actor: "u", action: "x" });
    expect((await verifyAuditChain(db, a.organizationId)).ok).toBe(true);
    expect((await verifyAuditChain(db, b.organizationId)).ok).toBe(true);
  });

  it("never stores credentials, however deeply they are nested", () => {
    const out = redactAuditData({ ok: 1, password: "p", nested: { apiKey: "k", list: [{ Authorization: "Bearer x", fine: 2 }] }, GHL_PIT_TOKEN: "t" });
    expect(JSON.stringify(out)).not.toMatch(/"p"|"k"|Bearer x|"t"/);
    expect(out).toMatchObject({ ok: 1, nested: { list: [{ fine: 2 }] } });
  });
});
