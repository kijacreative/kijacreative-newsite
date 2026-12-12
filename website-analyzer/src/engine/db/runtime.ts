import { getDb, type Db } from "@/lib/db";
import { DatabaseUnavailableError, safeDbErrorCode } from "@/lib/db/errors";
import { applyEngineMigrations } from "./migrate";

/**
 * The database for the Signal Test product, with its tables in place.
 *
 * The first call applies any pending engine migrations (each once, in a transaction), and the
 * result is shared by every later call in the process. If two server instances start together
 * and one loses the race, its attempt fails, nothing is half applied, and the next call retries.
 *
 * Any failure to connect, or to apply the migrations, is thrown as a DatabaseUnavailableError that carries only a
 * short error code. The driver's own message is written to the server log and goes no further.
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
      const code = safeDbErrorCode(err);
      console.error(`[db] cannot use the database (${code}):`, err instanceof Error ? err.message : "unknown error");
      throw new DatabaseUnavailableError(code, { cause: err });
    });
  }
  return g.__kgiEngineDb;
}
