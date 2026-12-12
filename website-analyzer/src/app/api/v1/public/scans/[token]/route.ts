import { getScanStatus } from "@/engine/scan/service";
import { engineDbOrNull, kickWorker, NO_STORE, unavailableResponse } from "@/app/(kija)/_server/runtime";

export const maxDuration = 120;

/** A queued scan nobody has started after this long is nudged, so a missed background run heals itself. */
const STALE_QUEUE_MS = 20_000;

/** Progress and state for one scan, from stored job steps only. Unknown, wrong and expired tokens look the same. */
export async function GET(_request: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const now = new Date();
  const db = await engineDbOrNull();
  if (!db) return unavailableResponse();
  const status = await getScanStatus(db, token, now);
  if (!status || status.state === "expired") return Response.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  if ((status.state === "queued" || status.state === "running") && now.getTime() - new Date(status.createdAt).getTime() > STALE_QUEUE_MS) kickWorker();
  return Response.json(status, { headers: NO_STORE });
}
