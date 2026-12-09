import { describe, expect, it } from "vitest";
import { makePage } from "./fixtures/evidence";
import { compareRender, contentOnlyAfterJs } from "@/engine/browser/render-parity";
import type { JsonLdItem } from "@/engine/core/evidence-kinds";

const product: JsonLdItem = { type: ["Product"], props: ["name", "offers"] };

describe("contentOnlyAfterJs", () => {
  it("is the share of rendered words missing from the initial HTML", () => {
    expect(contentOnlyAfterJs(100, 200)).toBe(0.5);
    expect(contentOnlyAfterJs(0, 400)).toBe(1);
    expect(contentOnlyAfterJs(300, 400)).toBeCloseTo(0.25, 10);
  });

  it("is 0 when nothing is rendered, and never negative or above 1", () => {
    expect(contentOnlyAfterJs(500, 0)).toBe(0);
    expect(contentOnlyAfterJs(0, 0)).toBe(0);
    expect(contentOnlyAfterJs(500, 200)).toBe(0); // JS removed content: nothing is "only after JS"
    expect(contentOnlyAfterJs(-5, 100)).toBe(1); // a nonsense negative count is read as 0
    expect(contentOnlyAfterJs(Number.NaN, 100)).toBe(0); // unusable input gives 0, never NaN
    expect(contentOnlyAfterJs(100, Number.NaN)).toBe(0);
  });
});

describe("compareRender", () => {
  it("reports a client-rendered page: almost nothing in the initial HTML", () => {
    const initial = makePage({ url: "https://shop.test/", wordCount: 40, h1s: [], title: "Shop" });
    const rendered = makePage({ url: "https://shop.test/", wordCount: 800, h1s: ["Summer collection"], title: "Shop" });
    const parity = compareRender(initial, rendered, "mobile");
    expect(parity).toMatchObject({
      url: "https://shop.test/",
      device: "mobile",
      initialWordCount: 40,
      renderedWordCount: 800,
      initialH1: 0,
      renderedH1: 1,
    });
    expect(parity.contentOnlyAfterJs).toBeCloseTo(0.95, 10);
  });

  it("reports a server-rendered page as identical", () => {
    const page = makePage({ wordCount: 500, h1s: ["Hello"], title: "Hello", metaDescription: "A page", canonical: "https://example.test/", structuredData: { blocks: 1, parseErrors: 0, items: [product], microdata: false, rdfa: false } });
    const parity = compareRender(page, structuredClone(page), "desktop");
    expect(parity).toMatchObject({ device: "desktop", contentOnlyAfterJs: 0, titleChangedByJs: false, metaChangedByJs: false, canonicalChangedByJs: false, structuredDataAddedByJs: false });
    expect(parity.initialWordCount).toBe(parity.renderedWordCount);
  });

  it("counts internal links and product grid items on both sides", () => {
    const links = (n: number) => ({ ...makePage().links, internalCount: n });
    const initial = makePage({ links: links(3), commerce: { ...makePage().commerce, productGridItems: 0 } });
    const rendered = makePage({ links: links(48), commerce: { ...makePage().commerce, productGridItems: 24 } });
    const parity = compareRender(initial, rendered, "mobile");
    expect(parity).toMatchObject({ initialInternalLinks: 3, renderedInternalLinks: 48, initialProductGrid: 0, renderedProductGrid: 24 });
  });

  it("detects a title, meta description or canonical rewritten by JavaScript", () => {
    const initial = makePage({ title: "Loading...", metaDescription: "", canonical: "https://example.test/a" });
    const rendered = makePage({ title: "Real title", metaDescription: "Real description", canonical: "https://example.test/b" });
    const parity = compareRender(initial, rendered, "desktop");
    expect(parity.titleChangedByJs).toBe(true);
    expect(parity.metaChangedByJs).toBe(true);
    expect(parity.canonicalChangedByJs).toBe(true);
  });

  it("treats a head tag that only appears after JS as changed, and ignores whitespace-only differences", () => {
    const initial = makePage({ title: undefined, metaDescription: "Same   text", canonical: undefined });
    const rendered = makePage({ title: "Added by JS", metaDescription: "Same text", canonical: "https://example.test/" });
    const parity = compareRender(initial, rendered, "mobile");
    expect(parity.titleChangedByJs).toBe(true);
    expect(parity.metaChangedByJs).toBe(false);
    expect(parity.canonicalChangedByJs).toBe(true);
    expect(compareRender(makePage({ title: undefined }), makePage({ title: "" }), "mobile").titleChangedByJs).toBe(false);
  });

  it("detects structured data injected by JavaScript", () => {
    const none = makePage();
    const injected = makePage({ structuredData: { blocks: 1, parseErrors: 0, items: [product], microdata: false, rdfa: false } });
    expect(compareRender(none, injected, "mobile").structuredDataAddedByJs).toBe(true);
    expect(compareRender(injected, none, "mobile").structuredDataAddedByJs).toBe(false); // removed is not added
    const micro = makePage({ structuredData: { blocks: 0, parseErrors: 0, items: [], microdata: true, rdfa: false } });
    expect(compareRender(none, micro, "mobile").structuredDataAddedByJs).toBe(true);
    const more = makePage({ structuredData: { blocks: 2, parseErrors: 0, items: [product, product], microdata: false, rdfa: false } });
    expect(compareRender(injected, more, "mobile").structuredDataAddedByJs).toBe(true);
  });

  it("is pure: it does not change its inputs", () => {
    const initial = makePage({ wordCount: 10 });
    const rendered = makePage({ wordCount: 100 });
    const before = JSON.stringify([initial, rendered]);
    compareRender(initial, rendered, "mobile");
    expect(JSON.stringify([initial, rendered])).toBe(before);
  });

  it("takes the url from the initial page and handles an empty rendered page", () => {
    const parity = compareRender(makePage({ url: "https://a.test/x", wordCount: 120 }), makePage({ url: "https://a.test/x", wordCount: 0 }), "desktop");
    expect(parity.url).toBe("https://a.test/x");
    expect(parity.contentOnlyAfterJs).toBe(0);
  });
});
