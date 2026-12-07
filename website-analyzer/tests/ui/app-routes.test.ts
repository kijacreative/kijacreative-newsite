import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { visitorHash } from "@/app/(kija)/_server/runtime";

const read = (p: string) => readFileSync(p, "utf8");

describe("what search engines may index", () => {
  const rules = robots().rules;
  const rule = Array.isArray(rules) ? rules[0]! : rules;
  const disallow = ([] as string[]).concat(rule.disallow ?? []);

  it("keeps every private surface out: scan results, shared reports, the embed, the studio and the API", () => {
    for (const p of ["/scan/", "/r/", "/c/", "/embed", "/studio", "/api/"]) expect(disallow, p).toContain(p);
  });

  it("lists only the public pages in the sitemap, never a result or a report", () => {
    const urls = sitemap().map((e) => new URL(e.url).pathname);
    expect(urls.sort()).toEqual(["/", "/bot", "/methodology", "/privacy"]);
    for (const u of urls) expect(u).not.toMatch(/^\/(scan|r|c|studio|api|embed)/);
  });
});

describe("private result pages", () => {
  const files = { scan: "src/app/(kija)/scan/[token]/page.tsx", shared: "src/app/(kija)/r/[token]/page.tsx" };

  it.each(Object.entries(files))("%s page is dynamic, uncached and marked noindex", (_name, file) => {
    const src = read(file);
    expect(src).toMatch(/export const dynamic = "force-dynamic"/);
    expect(src).toMatch(/robots: \{ index: false, follow: false, nocache: true \}/);
    expect(src).toMatch(/await connection\(\)/);
  });

  it("the shared report page resolves its link exactly once per visit (no generateMetadata that would count a second view)", () => {
    const src = read(files.shared);
    expect(src).not.toMatch(/generateMetadata/);
    expect(src.match(/resolveShare\(/g)).toHaveLength(1);
  });

  it("every refusal on the shared report page is the same 404, with no reason passed to the visitor", () => {
    const src = read(files.shared);
    expect(src).toMatch(/if \(!result\.ok\) notFound\(\)/);
    expect(src).not.toMatch(/result\.reason/);
  });
});

describe("visitorHash", () => {
  const h = (ip: string | null) => visitorHash(new Headers(ip ? { "x-forwarded-for": ip } : {}));

  it("is stable for one address and different for another", () => {
    expect(h("203.0.113.7")).toBe(h("203.0.113.7"));
    expect(h("203.0.113.7")).not.toBe(h("203.0.113.8"));
  });

  it("uses the first address in a forwarded chain, which is the visitor's", () => {
    expect(h("203.0.113.7, 10.0.0.1, 10.0.0.2")).toBe(h("203.0.113.7"));
  });

  it("is a one-way hash: the address cannot be read from it", () => {
    const out = h("203.0.113.7");
    expect(out).toMatch(/^[0-9a-f]{64}$/);
    expect(out).not.toContain("203");
  });

  it("still returns a hash when no address is known", () => {
    expect(h(null)).toMatch(/^[0-9a-f]{64}$/);
  });
});
