import { NextResponse } from "next/server";

/** Unauthenticated liveness check for Vercel. Reveals nothing. */
export function GET() {
  return NextResponse.json({ ok: true });
}
