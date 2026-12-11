import { NextResponse, type NextRequest } from "next/server";
import { STUDIO_LOGIN_PATH, STUDIO_SESSION_COOKIE } from "@/engine/auth/constants";
import { embedFrameAncestors } from "@/lib/embed-origins";

/**
 * Route gate (Next 16 "proxy", formerly middleware). Two classes of route:
 *
 *  1. PUBLIC  the Kija Signal Test product: landing, scans, shared
 *             reports, methodology, embed, bot info, public API, health.
 *  2. STUDIO  the private Kija dashboard. Optimistic gate only: a missing
 *             cookie redirects to the studio login. The cookie is verified
 *             against the database inside every page, route handler and
 *             server action (requireStaff), because a proxy matcher can be
 *             bypassed by Server Function POSTs.
 *
 * Anything else is not a route of this app and falls through to Next's 404.
 */
const PUBLIC_EXACT = new Set(["/", "/methodology", "/bot", "/privacy", "/embed.js", "/robots.txt", "/sitemap.xml"]);
const PUBLIC_PREFIXES = ["/scan", "/r", "/c", "/embed", "/api/v1/public", "/api/health", "/_next"];
const STUDIO_PREFIXES = ["/studio", "/api/v1/studio"];

const startsWithPath = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(prefix + "/");

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // The one page that may be framed, and only by the origins in EMBED_ALLOWED_ORIGINS. Decided here, per request,
  // because next.config headers() is fixed at build time. Next.config sends `frame-ancestors 'none'` as the
  // fail-closed default; this replaces it.
  if (pathname === "/embed") {
    const res = NextResponse.next();
    res.headers.set("Content-Security-Policy", embedFrameAncestors(process.env.EMBED_ALLOWED_ORIGINS));
    return res;
  }

  if (PUBLIC_EXACT.has(pathname) || PUBLIC_PREFIXES.some((p) => startsWithPath(pathname, p))) {
    return NextResponse.next();
  }

  if (STUDIO_PREFIXES.some((p) => startsWithPath(pathname, p))) {
    if (pathname === STUDIO_LOGIN_PATH) return NextResponse.next();
    if (request.cookies.get(STUDIO_SESSION_COOKIE)?.value) return NextResponse.next();
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    const url = new URL(STUDIO_LOGIN_PATH, request.url);
    url.searchParams.set("next", pathname + request.nextUrl.search);
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  // Everything except Next internals and static files.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
