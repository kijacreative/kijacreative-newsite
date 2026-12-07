import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { pathToRegexp } from "next/dist/compiled/path-to-regexp";
import { proxy } from "@/proxy";
import { embedFrameAncestors, parseEmbedOrigins } from "@/lib/embed-origins";

/**
 * The response headers each path really receives, worked out the way Next does it:
 * every rule whose `source` matches applies, and a later rule replaces an earlier one
 * that sets the same header.
 */
async function effectiveHeaders() {
  const config = (await import("../../next.config")).default;
  const rules = await config.headers!();
  const matchers = rules.map((r) => ({ re: pathToRegexp(r.source), headers: r.headers }));
  return (path: string) => {
    const out = new Map<string, string>();
    for (const m of matchers) {
      if (!m.re.test(path)) continue;
      for (const h of m.headers) out.set(h.key.toLowerCase(), h.value);
    }
    return out;
  };
}

afterEach(() => vi.unstubAllEnvs());

const EVERYTHING_ELSE = [
  "/",
  "/methodology",
  "/bot",
  "/privacy",
  "/scan/abc123",
  "/r/abc123",
  "/c/abc123",
  "/studio",
  "/studio/login",
  "/api/v1/public/scans",
  "/api/health",
  "/analyze",
  "/report/123",
  "/admin",
  "/login",
  // A route nobody has written yet is protected too.
  "/a-page-added-next-year",
  // Only the exact /embed path is exempt, not whatever sits below it.
  "/embed/anything",
];

describe("framing", () => {
  it.each(EVERYTHING_ELSE)("%s refuses to be framed", async (path) => {
    const h = (await effectiveHeaders())(path);
    expect(h.get("x-frame-options")).toBe("DENY");
    expect(h.get("content-security-policy")).toBe("frame-ancestors 'none'");
  });

  it("starts /embed closed in the build, so a missing proxy means nobody can frame it", async () => {
    const h = (await effectiveHeaders())("/embed");
    expect(h.get("content-security-policy")).toBe("frame-ancestors 'none'");
    // X-Frame-Options has no allow-list form, so it must not be sent on this one path.
    expect(h.has("x-frame-options")).toBe(false);
  });
});

describe("who may frame /embed (decided per request, not at build time)", () => {
  const embedPolicy = async (list: string | undefined) => {
    if (list === undefined) vi.unstubAllEnvs();
    else vi.stubEnv("EMBED_ALLOWED_ORIGINS", list);
    const res = await proxy(new NextRequest("https://analyze.example/embed"));
    return res.headers.get("content-security-policy");
  };

  it("lets the listed https origins frame it", async () => {
    expect(await embedPolicy("https://kijacreative.com https://www.kijacreative.com")).toBe(
      "frame-ancestors https://kijacreative.com https://www.kijacreative.com",
    );
  });

  it("follows a change to the list on the very next request, with no rebuild", async () => {
    expect(await embedPolicy("https://a.example")).toBe("frame-ancestors https://a.example");
    expect(await embedPolicy("https://b.example")).toBe("frame-ancestors https://b.example");
    expect(await embedPolicy("")).toBe("frame-ancestors 'none'");
  });

  it("allows nobody when the list is empty or unset", async () => {
    expect(await embedPolicy("")).toBe("frame-ancestors 'none'");
    expect(await embedPolicy(undefined)).toBe("frame-ancestors 'none'");
  });

  it("does not touch any other path", async () => {
    vi.stubEnv("EMBED_ALLOWED_ORIGINS", "https://kijacreative.com");
    const res = await proxy(new NextRequest("https://analyze.example/methodology"));
    expect(res.headers.get("content-security-policy")).toBeNull();
  });
});

describe("the allow-list parser", () => {
  it("accepts spaces, commas, a port and mixed case", () => {
    expect(parseEmbedOrigins("https://kijacreative.com,https://Staging.kijacreative.com:8443")).toEqual([
      "https://kijacreative.com",
      "https://staging.kijacreative.com:8443",
    ]);
  });

  it("drops anything that is not a plain https origin, so a typo can only narrow access", () => {
    for (const bad of ["http://insecure.example", "*.example", "https://*.example", "https://ok.example/path", "https://ok.example?x=1", "javascript:alert(1)", "https://", "ok.example", "https://user@ok.example", "'self'", "*"]) {
      expect(parseEmbedOrigins(bad), bad).toEqual([]);
    }
    expect(embedFrameAncestors("http://insecure.example https://ok.example *.example")).toBe("frame-ancestors https://ok.example");
  });

  it("cannot be used to add another directive", () => {
    // Each token is judged on its own, so a valid origin that follows a bad token is kept as an origin.
    // What can never happen is a second directive or a keyword in the output.
    for (const hostile of [
      "https://ok.example;script-src https://evil.example",
      "https://ok.example; default-src *",
      "https://ok.example\r\nSet-Cookie: a=b",
      "https://ok.example'; frame-ancestors *",
      "'self' data: blob: *",
    ]) {
      const value = embedFrameAncestors(hostile);
      expect(value, hostile).toMatch(/^frame-ancestors ('none'|https:\/\/[a-z0-9.:\-]+( https:\/\/[a-z0-9.:\-]+)*)$/);
      expect(value, hostile).not.toMatch(/[;*\r\n]|script-src|default-src|self|data:|blob:/);
    }
    expect(embedFrameAncestors("https://ok.example;script-src")).toBe("frame-ancestors 'none'");
    expect(embedFrameAncestors("'self' data: blob: *")).toBe("frame-ancestors 'none'");
  });

  it("lists each origin once", () => {
    expect(embedFrameAncestors("https://a.example https://A.example https://a.example")).toBe("frame-ancestors https://a.example");
  });
});

describe("caching and indexing of private pages", () => {
  it.each(["/scan/abc123", "/r/abc123"])("%s is never cached and never leaks its address as a referrer", async (path) => {
    const h = (await effectiveHeaders())(path);
    expect(h.get("cache-control")).toBe("private, no-store");
    expect(h.get("referrer-policy")).toBe("no-referrer");
    expect(h.get("x-robots-tag")).toMatch(/noindex/);
  });

  it.each(["/studio", "/studio/leads", "/embed", "/api/v1/public/scans", "/login", "/admin"])("%s is marked noindex", async (path) => {
    const h = (await effectiveHeaders())(path);
    expect(h.get("x-robots-tag")).toMatch(/noindex/);
  });

  it("keeps the public pages indexable", async () => {
    const h = await effectiveHeaders();
    for (const p of ["/", "/methodology", "/bot", "/privacy"]) expect(h(p).has("x-robots-tag"), p).toBe(false);
  });

  it("sends nosniff everywhere", async () => {
    const h = await effectiveHeaders();
    for (const p of ["/", "/scan/x", "/embed", "/api/health"]) expect(h(p).get("x-content-type-options"), p).toBe("nosniff");
  });
});
