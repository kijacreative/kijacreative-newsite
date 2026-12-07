/** drizzle's execute() returns {rows} on node-postgres and PGlite, an array on some drivers. Normalise. */
export function rowsOf<T = Record<string, unknown>>(res: unknown): T[] {
  const r = res as { rows?: T[] } | T[];
  return Array.isArray(r) ? r : (r.rows ?? []);
}
export const iso = (d: Date) => d.toISOString();

import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Db } from "@/lib/db";

/**
 * The legacy Db type is a union of node-postgres and PGlite drizzle instances. Their query
 * builders are identical at runtime but their overloads collide in the type system
 * (for example on .returning()). The engine uses this one cast so call sites stay clean.
 */
export type EngineDb = NodePgDatabase<Record<string, never>>;
export const eng = (db: Db): EngineDb => db as unknown as EngineDb;
