import "server-only";
import { after } from "next/server";
import { getEngineDb } from "@/engine/db/runtime";
import { DatabaseUnavailableError } from "@/lib/db/errors";
import { createProviders } from "@/engine/providers/registry";
import { purgeExpiredScans } from "@/engine/scan/retention";
import { createScanWorker, drainQueue } from "@/engine/scan/runner";

/**
 * Server-side helpers shared by the scan form, the scan API and the scan pages.
 * Nothing in here is exported to a client component.
 */

export { visitorHash } from "@/lib/visitor";

/**
 * Lets the queue run for a while after the response is sent, so the product works without a separate
 * worker process. The work is stored in the database either way: if the host stops this early, the
 * step's lease expires and the next call (or the worker process) picks it up.
 */
export function kickWorker(budgetMs = 100_000): void {
  after(async () => {
    try {
      const db = await getEngineDb();
      const providers = createProviders();
      await drainQueue(createScanWorker(db, { owner: `web-${process.pid}`, providers: { psi: providers.psi, crux: providers.crux } }), { budgetMs });
      await purgeOccasionally(db);
    } catch (err) {
      console.error("[scan] background run failed:", err instanceof Error ? err.message : "unknown error");
    }
  });
}

// Old scans are deleted from here, at most every six hours per server process, because no scheduler exists yet.
// Deleting is idempotent, so several instances doing it is harmless.
const PURGE_EVERY_MS = 6 * 3_600_000;
const purgeState = globalThis as unknown as { __kgiLastPurge?: number };
async function purgeOccasionally(db: Awaited<ReturnType<typeof getEngineDb>>): Promise<void> {
  const now = Date.now();
  if (purgeState.__kgiLastPurge && now - purgeState.__kgiLastPurge < PURGE_EVERY_MS) return;
  purgeState.__kgiLastPurge = now;
  try {
    await purgeExpiredScans(db, new Date(now));
  } catch (err) {
    purgeState.__kgiLastPurge = undefined; // try again on the next visit
    console.error("[scan] purge failed:", err instanceof Error ? err.message : "unknown error");
  }
}

export const NO_STORE = { "Cache-Control": "no-store" } as const;

/** What a visitor gets when the database cannot be used: plain words and a retry hint, never the cause. */
export function unavailableResponse(): Response {
  return Response.json(
    { error: "unavailable", message: "The analyzer is temporarily unavailable. Please try again in a few minutes." },
    { status: 503, headers: { ...NO_STORE, "Retry-After": "60" } },
  );
}

/** The database, or null when it cannot be used (already logged by getEngineDb). Any other failure still throws. */
export async function engineDbOrNull() {
  try {
    return await getEngineDb();
  } catch (err) {
    if (err instanceof DatabaseUnavailableError) return null;
    throw err;
  }
}
