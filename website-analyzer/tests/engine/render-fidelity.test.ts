import { describe, expect, it } from "vitest";
import { assessRenderFidelity, fidelityNote, requestsFromLighthouse, type ObservedRequest } from "@/engine/providers/render-fidelity";

const req = (resourceType: string, failed = false, url = "https://site.test/a", errorText?: string): ObservedRequest => ({ url, resourceType, failed, ...(errorText ? { errorText } : {}) });

describe("assessRenderFidelity", () => {
  it("accepts a page where everything loaded", () => {
    const f = assessRenderFidelity([req("document"), req("stylesheet"), req("script"), req("image")]);
    expect(f.ok).toBe(true);
    expect(f.failedCount).toBe(0);
    expect(fidelityNote(f)).toBeNull();
  });

  it("rejects a page whose stylesheet could not be loaded, naming the host", () => {
    const f = assessRenderFidelity([req("document"), req("stylesheet", true, "https://assets.cdn.test/app.css", "net::ERR_TUNNEL_CONNECTION_FAILED"), req("script")]);
    expect(f.ok).toBe(false);
    expect(f.reason).toMatch(/stylesheet/);
    expect(f.reason).toMatch(/assets\.cdn\.test/);
    expect(f.reason).toMatch(/discarded/);
  });

  it("rejects a page whose own document failed", () => {
    expect(assessRenderFidelity([req("document", true)]).ok).toBe(false);
  });

  it("rejects when too many scripts failed, but tolerates one failed third-party script", () => {
    const many = [req("document"), req("stylesheet"), req("script", true, "https://a.test/1.js"), req("script", true, "https://b.test/2.js"), req("script")];
    expect(assessRenderFidelity(many).ok).toBe(false);
    const one = [req("document"), req("stylesheet"), req("script", true, "https://tracker.test/t.js"), req("script"), req("script"), req("script")];
    const f = assessRenderFidelity(one);
    expect(f.ok).toBe(true);
    expect(fidelityNote(f)).toMatch(/1 of 6 requests could not be loaded/);
  });

  it("does not count two failed scripts out of many as a broken render", () => {
    const scripts = Array.from({ length: 10 }, (_, i) => req("script", i < 2, `https://s${i}.test/x.js`));
    expect(assessRenderFidelity([req("document"), req("stylesheet"), ...scripts]).ok).toBe(true);
  });

  it("ignores failures that are the page's own doing", () => {
    const f = assessRenderFidelity([req("document"), req("stylesheet", true, "https://x.test/a.css", "net::ERR_ABORTED"), req("script", true, "https://x.test/b.js", "net::ERR_BLOCKED_BY_CSP")]);
    expect(f.ok).toBe(true);
    expect(f.failedCount).toBe(0);
  });

  it("an image failing does not invalidate the render", () => {
    expect(assessRenderFidelity([req("document"), req("stylesheet"), req("image", true)]).ok).toBe(true);
  });

  it("limits the host list in the message", () => {
    const hosts = ["a", "b", "c", "d", "e", "f"].map((h) => `https://${h}.test/x.css`);
    const f = assessRenderFidelity(hosts.map((u) => req("stylesheet", true, u)));
    expect(f.ok).toBe(false);
    expect(f.reason).toMatch(/and others/);
  });
});

describe("requestsFromLighthouse", () => {
  it("reads failed requests (statusCode -1) and normalises resource types", () => {
    const lhr = { audits: { "network-requests": { details: { items: [{ url: "https://s.test/a.css", resourceType: "Stylesheet", statusCode: -1 }, { url: "https://s.test/", resourceType: "Document", statusCode: 200, experimentalFromMainFrame: true }, { url: 7 }] } } } };
    const r = requestsFromLighthouse(lhr);
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ resourceType: "stylesheet", failed: true });
    expect(r[1]).toMatchObject({ resourceType: "document", failed: false });
    expect(assessRenderFidelity(r).ok).toBe(false);
  });

  it("does not let a failed iframe document void the audit", () => {
    const lhr = { audits: { "network-requests": { details: { items: [{ url: "https://s.test/", resourceType: "Document", statusCode: 200, experimentalFromMainFrame: true }, { url: "https://ads.test/frame", resourceType: "Document", statusCode: -1, experimentalFromMainFrame: false }, { url: "https://s.test/a.css", resourceType: "Stylesheet", statusCode: 200 }] } } } };
    const f = assessRenderFidelity(requestsFromLighthouse(lhr));
    expect(f.ok).toBe(true);
    expect(f.failedByType.subframe).toBe(1);
  });

  it("does not let a blocked tracker iframe void the audit: real Lighthouse leaves the main-frame flag off such a request", () => {
    // The shape observed from Lighthouse 13.7.0 against a local page with two unreachable iframes: the main
    // document and its own files carry experimentalFromMainFrame: true, the failed iframe documents carry no flag.
    const lhr = {
      audits: {
        "network-requests": {
          details: {
            items: [
              { url: "http://site.test/", resourceType: "Document", statusCode: 200, experimentalFromMainFrame: true },
              { url: "http://site.test/a.css", resourceType: "Stylesheet", statusCode: 200, experimentalFromMainFrame: true },
              { url: "http://site.test/a.js", resourceType: "Script", statusCode: 200, experimentalFromMainFrame: true },
              { url: "https://analytics.tiktok.com/i18n/pixel/static/main.js", resourceType: "Document", statusCode: -1 },
              { url: "https://connect.facebook.net/tr", resourceType: "Document", statusCode: -1 },
            ],
          },
        },
      },
    };
    const f = assessRenderFidelity(requestsFromLighthouse(lhr));
    expect(f.ok).toBe(true);
    expect(f.failedByType.subframe).toBe(2);
    expect(f.failedByType.document).toBeUndefined();
    expect(fidelityNote(f)).toMatch(/2 of 5 requests could not be loaded/);
  });

  it("still discards a result whose stylesheet failed, however many iframes also failed", () => {
    const lhr = { audits: { "network-requests": { details: { items: [{ url: "http://site.test/", resourceType: "Document", statusCode: 200, experimentalFromMainFrame: true }, { url: "http://site.test/a.css", resourceType: "Stylesheet", statusCode: -1, experimentalFromMainFrame: true }, { url: "https://t.test/f", resourceType: "Document", statusCode: -1 }] } } } };
    expect(assessRenderFidelity(requestsFromLighthouse(lhr)).ok).toBe(false);
  });

  it("returns nothing for a malformed result instead of throwing", () => {
    expect(requestsFromLighthouse(null)).toEqual([]);
    expect(requestsFromLighthouse({})).toEqual([]);
    expect(requestsFromLighthouse({ audits: { "network-requests": { details: {} } } })).toEqual([]);
  });
});
