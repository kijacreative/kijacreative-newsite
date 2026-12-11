import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { ENGINE_MIGRATIONS } from "./migrations.generated";

/**
 * Applies embedded engine migrations in order, once each, inside a transaction.
 * Works on node-postgres and PGlite. Safe to call on every start.
 */
export async function applyEngineMigrations(db: Db): Promise<{ applied: string[] }> {
  await db.execute(sql`CREATE TABLE IF NOT EXISTS gi_migrations (tag text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const done = await db.execute(sql`SELECT tag FROM gi_migrations`);
  const rows = ((done as unknown as { rows?: Array<{ tag: string }> }).rows ?? (done as unknown as Array<{ tag: string }>)) as Array<{ tag: string }>;
  const seen = new Set(rows.map((r) => r.tag));
  const applied: string[] = [];
  for (const m of ENGINE_MIGRATIONS) {
    if (seen.has(m.tag)) continue;
    const statements = m.sql
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);
    await db.transaction(async (tx) => {
      for (const s of statements) await tx.execute(sql.raw(s));
      await tx.execute(sql`INSERT INTO gi_migrations (tag) VALUES (${m.tag})`);
    });
    applied.push(m.tag);
  }
  return { applied };
}
