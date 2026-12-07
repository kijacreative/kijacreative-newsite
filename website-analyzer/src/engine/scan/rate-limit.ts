import { sql } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { rateLimits } from "../db/schema";
import { eng } from "../db/util";

/**
 * Fixed-window counter in the database, so the limit holds across servers and restarts.
 * The window start is part of the key, so an old window never needs clearing to stay correct.
 */
export async function takeSlot(db: Db, args: { key: string; limit: number; windowMs: number; now: Date }): Promise<{ allowed: boolean; count: number; retryAfterSec: number }> {
  const start = new Date(Math.floor(args.now.getTime() / args.windowMs) * args.windowMs);
  const [row] = await eng(db)
    .insert(rateLimits)
    .values({ key: args.key, windowStart: start, count: 1 })
    .onConflictDoUpdate({ target: [rateLimits.key, rateLimits.windowStart], set: { count: sql`${rateLimits.count} + 1` } })
    .returning({ count: rateLimits.count });
  const count = row?.count ?? 1;
  const retryAfterSec = Math.max(1, Math.ceil((start.getTime() + args.windowMs - args.now.getTime()) / 1000));
  return { allowed: count <= args.limit, count, retryAfterSec };
}
