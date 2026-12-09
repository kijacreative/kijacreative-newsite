import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { canonicalJson, sha256 } from "../core/ids";
import { auditLog } from "./schema";
import { eng } from "./util";

/**
 * Hash-chained audit log. Each row stores sha256(prevHash + canonical payload),
 * so editing or deleting a past row breaks verification from that point on.
 * Appends are serialised per organization with an advisory lock.
 */

const GENESIS = "0".repeat(64);
const SECRETISH = /pass(word)?|secret|token|authorization|api[_-]?key|cookie|credential|bearer/i;

/** Drops secret-looking keys so a careless caller can never write a credential into the log. */
export function redactAuditData(data: Record<string, unknown>): Record<string, unknown> {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, SECRETISH.test(k) ? "[redacted]" : walk(x)]));
    }
    return v;
  };
  return walk(data) as Record<string, unknown>;
}

type Entry = { organizationId: string; actor: string; action: string; targetType?: string | null; targetId?: string | null; data?: Record<string, unknown> };

const payloadOf = (e: Required<Omit<Entry, "data">> & { data: Record<string, unknown>; at: string }) =>
  canonicalJson({ organizationId: e.organizationId, at: e.at, actor: e.actor, action: e.action, targetType: e.targetType, targetId: e.targetId, data: e.data });

export async function appendAudit(db: Db, entry: Entry, now: Date = new Date()): Promise<{ seq: number; hash: string }> {
  const data = redactAuditData(entry.data ?? {});
  return eng(db).transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"gi_audit:" + entry.organizationId}))`);
    const [last] = await tx.select({ hash: auditLog.hash }).from(auditLog).where(eq(auditLog.organizationId, entry.organizationId)).orderBy(desc(auditLog.seq)).limit(1);
    const prevHash = last?.hash ?? GENESIS;
    const body = { organizationId: entry.organizationId, at: now.toISOString(), actor: entry.actor, action: entry.action, targetType: entry.targetType ?? null, targetId: entry.targetId ?? null, data };
    const hash = sha256(prevHash + payloadOf(body));
    const [row] = await tx
      .insert(auditLog)
      .values({ organizationId: entry.organizationId, at: now, actor: entry.actor, action: entry.action, targetType: body.targetType, targetId: body.targetId, data, prevHash, hash })
      .returning({ seq: auditLog.seq });
    return { seq: row.seq, hash };
  });
}

/** Takes the same lock and reads the same row an append does, and writes nothing. For a path that must cost about what an append costs. */
export async function touchAuditChain(db: Db, organizationId: string): Promise<void> {
  await eng(db).transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"gi_audit:" + organizationId}))`);
    await tx.select({ hash: auditLog.hash }).from(auditLog).where(eq(auditLog.organizationId, organizationId)).orderBy(desc(auditLog.seq)).limit(1);
  });
}

export async function verifyAuditChain(db: Db, organizationId: string): Promise<{ ok: boolean; checked: number; brokenAtSeq?: number }> {
  const rows = await db.select().from(auditLog).where(eq(auditLog.organizationId, organizationId)).orderBy(asc(auditLog.seq));
  let prev = GENESIS;
  for (const r of rows) {
    const expected = sha256(
      prev +
        payloadOf({ organizationId: r.organizationId, at: r.at.toISOString(), actor: r.actor, action: r.action, targetType: r.targetType, targetId: r.targetId, data: r.data }),
    );
    if (r.prevHash !== prev || r.hash !== expected) return { ok: false, checked: rows.length, brokenAtSeq: r.seq };
    prev = r.hash;
  }
  return { ok: true, checked: rows.length };
}

export async function recentAudit(db: Db, organizationId: string, limit = 100) {
  return db.select().from(auditLog).where(and(eq(auditLog.organizationId, organizationId))).orderBy(desc(auditLog.seq)).limit(limit);
}
