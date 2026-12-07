import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { after } from "next/server";
import { getEngineDb } from "@/engine/db/runtime";
import { createProviders } from "@/engine/providers/registry";
import { createScanWorker, drainQueue } from "@/engine/scan/runner";

/**
 * Server-side helpers shared by the scan form, the scan API and the scan pages.
 * Nothing in here is exported to a client component.
 */

// Without a configured salt a random one is used for this process, so a raw address is still never
// stored and never recoverable. Set IP_HASH_SALT to keep a visitor's limits across restarts.
const processSalt = randomBytes(16).toString("hex");

/** A salted hash of the visitor's address. The address itself is never stored or logged. */
export function visitorHash(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || headers.get("x-real-ip")?.trim() || "unknown";
  return createHash("sha256").update(`${process.env.IP_HASH_SALT || processSalt}:${ip}`).digest("hex");
}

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
    } catch (err) {
      console.error("[scan] background run failed:", err instanceof Error ? err.message : "unknown error");
    }
  });
}

export const NO_STORE = { "Cache-Control": "no-store" } as const;
