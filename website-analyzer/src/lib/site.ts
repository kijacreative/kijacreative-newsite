/**
 * The public origin of the Growth Intelligence app, without a trailing slash.
 *
 * This is read when the app is BUILT, not when it starts: the sitemap, the robots file and every page's
 * canonical link are generated at build time. Set PUBLIC_BASE_URL in the build environment, not only in the
 * runtime one, or those files will name localhost.
 */
export const BASE_URL = (process.env.PUBLIC_BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");

if (!process.env.PUBLIC_BASE_URL && process.env.NEXT_PHASE === "phase-production-build") {
  console.warn("[site] PUBLIC_BASE_URL is not set. The sitemap, robots.txt and canonical links of this build will name http://localhost:3000. Set it in the build environment.");
}
