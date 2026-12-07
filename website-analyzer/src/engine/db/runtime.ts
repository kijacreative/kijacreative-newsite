import { getDb, type Db } from "@/lib/db";
import { applyEngineMigrations } from "./migrate";

/**
 * The database for the Growth Intelligence product, with its tables in place.
 *
 * The first call applies any pending engine migrations (each once, in a transaction), and the
 * result is shared by every later call in the process. If two server instances start together
 * and one loses the race, its attempt fails, nothing is half applied, and the next call retries.
 */
const g = globalThis as unknown as { __kgiEngineDb?: Promise<Db> };

export function getEngineDb(): Promise<Db> {
  if (!g.__kgiEngineDb) {
    g.__kgiEngineDb = (async () => {
      const db = await getDb();
      await applyEngineMigrations(db);
      return db;
    })().catch((err) => {
      g.__kgiEngineDb = undefined;
      throw err;
    });
  }
  return g.__kgiEngineDb;
}
