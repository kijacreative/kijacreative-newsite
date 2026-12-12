import { sql } from "drizzle-orm";
import { getEngineDb } from "@/engine/db/runtime";
import { DatabaseUnavailableError, safeDbErrorCode } from "@/lib/db/errors";

export const maxDuration = 30;

/**
 * Whether the database can be used right now: connects, applies any pending migrations, and runs one query.
 * Reports "ok", or "unavailable" with a short error code (see src/lib/db/errors.ts). Never a host, a name or a
 * message. /api/health stays free of the database so a database outage does not mark the whole site as down.
 */
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  try {
    const db = await getEngineDb();
    await db.execute(sql`select 1`);
    return Response.json({ ok: true, db: "ok" }, { headers });
  } catch (err) {
    const code = err instanceof DatabaseUnavailableError ? err.code : safeDbErrorCode(err);
    return Response.json({ ok: false, db: "unavailable", code }, { status: 503, headers });
  }
}
