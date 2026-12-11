/**
 * Which sites may put the analyzer in a frame.
 *
 * EMBED_ALLOWED_ORIGINS is a space or comma separated list of https origins, for example
 * "https://kijacreative.com https://www.kijacreative.com". Anything that is not a plain https
 * origin (no path, no wildcard, no other scheme) is dropped, so a typo narrows access and never widens it.
 * An empty list means nobody may frame the embed.
 *
 * This is read on every request, not at build time: Next freezes `headers()` from next.config.ts into
 * the build, which would make a change to the list wait for a rebuild.
 */
export function parseEmbedOrigins(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(/[\s,]+/)
    .filter((o) => /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(o))
    .map((o) => o.toLowerCase());
}

/** The `Content-Security-Policy` value that lets exactly the listed origins frame the page. */
export function embedFrameAncestors(raw: string | undefined): string {
  const origins = parseEmbedOrigins(raw);
  return `frame-ancestors ${origins.length ? [...new Set(origins)].join(" ") : "'none'"}`;
}
