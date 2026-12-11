import "server-only";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { env } from "@/lib/env";

export type Db = NodePgDatabase | PgliteDatabase;

/**
 * Database access for the Signal Test product.
 *
 * - DATABASE_URL set   → Postgres over node-postgres (Supabase / Neon / Vercel Postgres).
 * - DATABASE_URL empty → embedded PGlite in .data/pglite so the app runs locally with zero setup.
 *
 * This module only connects. The tables are created by the engine migrations (src/engine/db/runtime.ts applies
 * them on first use), so a fresh database works without a separate step.
 *
 * This connection code is shared in origin with an unrelated restaurant tool; that tool's tables and schema are
 * not part of this app.
 */
const globalForDb = globalThis as unknown as { __kijaDb?: Promise<Db> };

export function getDb(): Promise<Db> {
  if (!globalForDb.__kijaDb) globalForDb.__kijaDb = connect();
  return globalForDb.__kijaDb;
}

async function connect(): Promise<Db> {
  if (env.DATABASE_URL) {
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { Pool } = await import("pg");
    const pool = new Pool({
      connectionString: env.DATABASE_URL,
      max: 5,
      // Supabase's pooler and Vercel Postgres both need SSL off-platform.
      // Certificate verification is off here: see docs/security-model.md and fix it before storing anything sensitive.
      ssl: env.DATABASE_URL.includes("localhost") ? undefined : { rejectUnauthorized: false },
    });
    return drizzle(pool);
  }
  if (env.NODE_ENV === "production" && !process.env.PGLITE_DATA_DIR) {
    // The embedded database lives on local disk; serverless filesystems are read-only and ephemeral.
    throw new Error("DATABASE_URL is required in production. Add a Postgres connection string (Neon, Supabase or Vercel Postgres) to the environment.");
  }
  const { drizzle } = await import("drizzle-orm/pglite");
  const { PGlite } = await import("@electric-sql/pglite");
  const { mkdirSync } = await import("node:fs");
  const dataDir = process.env.PGLITE_DATA_DIR ?? ".data/pglite";
  mkdirSync(dataDir, { recursive: true });
  return drizzle(new PGlite(dataDir));
}
