import type { NextConfig } from "next";

/**
 * Framing policy. Every route refuses to be framed except exactly /embed. Which sites may frame /embed is
 * decided per request in src/proxy.ts from EMBED_ALLOWED_ORIGINS, because headers() below is fixed at build time.
 * The rule for /embed here is only the fail-closed default (nobody) that the proxy then replaces.
 */
const NOINDEX = { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" };
const NOSNIFF = { key: "X-Content-Type-Options", value: "nosniff" };
const DENY_FRAMES = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
];

/** Matches every path except exactly /embed (path-to-regexp, as Next reads `source`). */
const FRAME_DENIED_SOURCE = "/:path((?!embed$).*)";

// Prefixes that must never be indexed: prospect-specific reports, scans, the private studio, the embed and the API.
const PRIVATE_PREFIXES = ["studio", "r", "scan", "c", "embed", "api"];

/** The hosted Chromium's own files, relative to the project root (see outputFileTracingIncludes below). */
const CHROMIUM_BIN = "./node_modules/@sparticuz/chromium/bin/**/*";

const nextConfig: NextConfig = {
  // Classic dynamic-rendering model: every page here reads the database or a
  // session at request time, so Cache Components would add friction only.
  cacheComponents: false,
  partialPrefetching: false,
  poweredByHeader: false,

  // Node-only or native packages that must not be bundled into server code.
  // The browser worker (Playwright, Lighthouse, axe) is never imported by a route. @sparticuz/chromium ships a compressed
  // Chromium build; it is loaded by name, only from the public scan's after() work, when GI_PUBLIC_BROWSER=1.
  serverExternalPackages: ["@electric-sql/pglite", "pg", "playwright-core", "lighthouse", "chrome-launcher", "axe-core", "undici", "@sparticuz/chromium"],

  // @sparticuz/chromium reads its brotli files (chromium.br, fonts.tar.br, swiftshader.tar.br) from its own bin folder at run
  // time, through import.meta.url. File tracing does not follow that read, so each route that can start a public scan
  // includes the folder: the home page (its scan form's server action) and the two scan API routes. Keys are route paths;
  // brackets in a dynamic segment are escaped. Values are resolved from the project root.
  outputFileTracingIncludes: {
    "/": [CHROMIUM_BIN],
    "/api/v1/public/scans": [CHROMIUM_BIN],
    "/api/v1/public/scans/\\[token\\]": [CHROMIUM_BIN],
  },

  async headers() {
    return [
      { source: "/:path*", headers: [NOSNIFF, { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" }] },
      ...PRIVATE_PREFIXES.map((p) => ({ source: `/${p}/:path*`, headers: [NOINDEX] })),
      // Reports link out to other businesses: never leak the report URL as a referrer.
      { source: "/r/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }, { key: "Cache-Control", value: "private, no-store" }] },
      // A scan result is one visitor's private page: never cached by a proxy or the browser's back/forward store.
      { source: "/scan/:path*", headers: [{ key: "Cache-Control", value: "private, no-store" }, { key: "Referrer-Policy", value: "no-referrer" }] },
      { source: "/studio/:path*", headers: [{ key: "Cache-Control", value: "private, no-store" }] },
      // Default deny: every route refuses to be framed, so a page added later is protected without anyone remembering to list it.
      // The single exception is /embed, which only the listed origins may frame.
      { source: FRAME_DENIED_SOURCE, headers: DENY_FRAMES },
      { source: "/embed", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }] },
      // Server-sent events must not be buffered by a reverse proxy.
      { source: "/api/v1/public/scans/:id/events", headers: [{ key: "X-Accel-Buffering", value: "no" }, { key: "Cache-Control", value: "no-cache, no-transform" }] },
    ];
  },
};

export default nextConfig;
