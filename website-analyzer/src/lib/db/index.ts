import "server-only";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { env } from "@/lib/env";
import { resolvePgConnection } from "./connection";
import { safeDbErrorCode } from "./errors";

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
  if (!globalForDb.__kijaDb) {
    // A failed setup is not kept: the next call tries again. (A pool that is merely unreachable is kept and reconnects.)
    globalForDb.__kijaDb = connect().catch((err) => {
      globalForDb.__kijaDb = undefined;
      throw err;
    });
  }
  return globalForDb.__kijaDb;
}

async function connect(): Promise<Db> {
  if (env.DATABASE_URL) {
    const { drizzle } = await import("drizzle-orm/node-postgres");
    const { Pool } = await import("pg");
    // The SSL decision is made in resolvePgConnection, not left to the URL: node-postgres lets `?sslmode=require` in the
    // URL override the `ssl` option, which made every hosted provider's own URL fail certificate checks.
    // Certificate verification is off unless the URL asks for verify-full: see docs/security-model.md.
    const { connectionString, ssl } = resolvePgConnection(env.DATABASE_URL);
    const pool = new Pool({
      connectionString,
      ssl,
      max: 5,
      // A database that cannot be reached must fail within seconds, not hold a visitor until the function times out.
      connectionTimeoutMillis: 10_000,
      // Serverless instances freeze between requests and hosted databases close idle connections on their side.
      idleTimeoutMillis: 10_000,
    });
    // Without a listener, one connection the database closed while it sat idle is an uncaught error that ends the process.
    pool.on("error", (err) => console.error("[db] an idle connection failed:", safeDbErrorCode(err)));
    return drizzle(pool);
  }
  if (env.NODE_ENV === "production" && !process.env.PGLITE_DATA_DIR) {
    // The embedded database lives on local disk; serverless filesystems are read-only and ephemeral.
    throw Object.assign(new Error("DATABASE_URL is required in production. Add a Postgres connection string (Neon, Supabase or Vercel Postgres) to the environment."), {
      code: "DATABASE_URL_MISSING",
    });
  }
  const { drizzle } = await import("drizzle-orm/pglite");
  const { PGlite } = await import("@electric-sql/pglite");
  const { mkdirSync } = await import("node:fs");
  const dataDir = process.env.PGLITE_DATA_DIR ?? ".data/pglite";
  mkdirSync(dataDir, { recursive: true });
  return drizzle(new PGlite(dataDir));
}
