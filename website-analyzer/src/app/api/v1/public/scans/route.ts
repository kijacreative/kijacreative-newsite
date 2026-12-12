import { z } from "zod";
import { startQuickScan } from "@/engine/scan/service";
import { engineDbOrNull, kickWorker, NO_STORE, unavailableResponse, visitorHash } from "@/app/(kija)/_server/runtime";

/** The background run may take a while on a large site. Hosts that honour this give it room. */
export const maxDuration = 120;

const Body = z.object({ url: z.string().max(2048) });
const STATUS = { invalid_url: 400, rate_limited: 429, paused: 503 } as const;

/** Starts a Quick Scan. Returns a token that is the caller's only key to the result. */
export async function POST(request: Request) {
  const text = await request.text();
  if (text.length > 4096) return Response.json({ error: "too_large" }, { status: 413, headers: NO_STORE });
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return Response.json({ error: "invalid_json", message: "Send a JSON body with a url." }, { status: 400, headers: NO_STORE });
  }
  const body = Body.safeParse(json);
  if (!body.success) return Response.json({ error: "invalid_url", message: "Enter your website address." }, { status: 400, headers: NO_STORE });

  const db = await engineDbOrNull();
  if (!db) return unavailableResponse();
  const result = await startQuickScan(db, { url: body.data.url, visitorHash: visitorHash(request.headers), now: new Date() });
  if (!result.ok) {
    const headers: Record<string, string> = { ...NO_STORE };
    if (result.retryAfterSec) headers["Retry-After"] = String(result.retryAfterSec);
    return Response.json({ error: result.code, message: result.message }, { status: STATUS[result.code], headers });
  }
  if (!result.cached) kickWorker();
  return Response.json(
    { token: result.token, cached: result.cached, statusUrl: `/api/v1/public/scans/${result.token}`, resultUrl: `/scan/${result.token}` },
    { status: 202, headers: NO_STORE },
  );
}
