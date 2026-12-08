import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { ReportView } from "@/components/report/ReportView";
import type { ReportDocument } from "@/engine/reports/types";
import { toClient, toPublic } from "@/engine/reports/types";
import { cand, fakeWeb, run, shop } from "../engine/fixtures/fake-web";

let doc: ReportDocument;

beforeAll(async () => {
  const web = fakeWeb({
    "subject.test": shop({ brand: "Subject Shop", noindexProducts: true }),
    "peer-one.test": shop({ brand: "Peer One", withAbout: true, withTrust: true }),
    "peer-two.test": shop({ brand: "Peer Two", withAbout: true }),
  });
  const { result } = await run(web, [cand("peer-one.test", "Peer One"), cand("peer-two.test", "Peer Two")]);
  doc = result.report;
});

const render = (d: ReportDocument, props: { expandAll?: boolean } = {}) => renderToStaticMarkup(createElement(ReportView, { doc: d, ...props }));
const clone = (d: ReportDocument): ReportDocument => JSON.parse(JSON.stringify(d)) as ReportDocument;

describe("ReportView", () => {
  it("renders the subject, the comparison and the roadmap from a real pipeline result", () => {
    expect(doc.comparison).toBeDefined();
    const html = render(doc);
    expect(html).toContain("Subject Shop");
    expect(html).toContain('id="position"');
    expect(html).toContain('id="peers"');
    expect(html).toContain('id="method"');
    expect(html).toContain("Peer One");
  });

  it("ships no script, so the report reads the same without JavaScript", () => {
    const html = render(doc);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\son[a-z]+=/i);
  });

  it("never renders the internal sales section, with or without toPublic", () => {
    expect(doc.internal?.talkingPoints.length).toBeGreaterThan(0);
    const html = render(doc);
    for (const text of [...(doc.internal?.talkingPoints ?? []), ...(doc.internal?.discoveryQuestions ?? [])]) expect(html).not.toContain(text.replace(/&/g, "&amp;").replace(/'/g, "&#x27;"));
    expect(html).not.toMatch(/discovery question|talking point/i);
    expect(render(toPublic(doc))).toBe(html);
  });

  it("strips the internal sales brief from anything made for a client, and keeps the client audience", () => {
    const sent = toClient(doc);
    expect(sent.internal).toBeUndefined();
    expect(JSON.stringify(sent)).not.toContain(doc.internal!.talkingPoints[0]!);
    expect(sent.audience).toBe(doc.audience === "internal" ? "client" : doc.audience);
    expect(toClient(toPublic(doc)).audience).toBe("public");
  });

  it("says plainly that scores describe readiness and promise no ranking, citation, traffic or sale", () => {
    const html = render(doc);
    expect(html).toMatch(/describe how ready the website is/);
    expect(html).toMatch(/predicts or guarantees search rankings, mentions in AI answers, traffic or sales/);
    expect(html).not.toMatch(/Measurement confidence/);
    expect(html).toMatch(/Reading reliability/);
  });

  it("accounts for every check in the method and shows how much of each category was measured", () => {
    const html = render(doc);
    expect(html).toMatch(/Of the \d+ checks in the method, \d+ were measured and \d+ could not be measured/);
    expect(html).toMatch(/\d+ of \d+ checks measured/);
  });

  it("tells a category the comparison could not use apart from one that was not measured", () => {
    const d = clone(doc);
    const cmp = d.comparison!;
    const technical = cmp.categoryComparison.find((c) => c.id === "technical")!;
    technical.compared = false;
    technical.subjectScored = true;
    technical.sharedChecks = 8;
    technical.applicableChecks = 28;
    technical.limitedBy = "Peer One could not be measured on 19 of the 28 checks";
    for (const s of cmp.radar) s.values.technical = null;
    const html = render(d, { expandAll: true });
    expect(html).toMatch(/Not compared, because too few checks could be measured on every site: [^<]*8 of 28 checks shared; Peer One could not be measured on 19 of the 28 checks/);
    expect(html).toMatch(/<th scope="row">Technical health<\/th><td>Not compared<\/td>/);
  });

  it("keeps \"Not measured\" for a category the analysed site has no score for, even when the comparison is thin there", () => {
    const d = clone(doc);
    const geo = d.comparison!.categoryComparison.find((c) => c.id === "geo");
    if (geo) Object.assign(geo, { compared: false, subjectScored: false, sharedChecks: 2, applicableChecks: 9, limitedBy: null });
    for (const s of d.comparison!.radar) s.values.geo = null;
    const html = render(d, { expandAll: true });
    expect(html).not.toMatch(/Not compared, because too few checks[^<]*AI discovery/);
    expect(html).toMatch(/<th scope="row">AI discovery<\/th><td>Not measured<\/td>/);
  });

  it("says when two checks are judged under two categories, and how many checks that makes", () => {
    const d = clone(doc);
    d.comparison!.sharedRules = d.comparison!.sharedChecks + 1;
    d.comparison!.twinChecks = [{ title: "Customer reviews", category: "conversion", sameAs: "Reviews are shown", sameAsCategory: "authority" }];
    const html = render(d);
    expect(html).toMatch(new RegExp(`That is ${d.comparison!.sharedRules} checks scored, covering ${d.comparison!.sharedChecks} distinct things, because one thing is judged under two categories`));
    expect(html).toMatch(/Judged under two categories and shown once in the tables: Customer reviews \(also scored as Reviews are shown\)/);
  });

  it("puts each expanded table in a box that scrolls on a narrow screen", () => {
    const html = render(doc, { expandAll: true });
    // Each box is named for the chart its table belongs to, so landmark navigation can tell them apart.
    const labels = [...html.matchAll(/<div class="rp-scroll" role="region" aria-label="([^"]*table, scrolls sideways on small screens)" tabindex="0"><table class="rp-table">/g)].map((m) => m[1]);
    expect(labels.length).toBeGreaterThanOrEqual(2);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("shows no price or discount anywhere in the public service descriptions", () => {
    expect(render(doc)).not.toMatch(/\$\s?\d|\bdiscount\b|\bper month\b/i);
  });

  it("escapes third-party text and refuses non-web links", () => {
    const d = clone(doc);
    d.competitors[0]!.name = `<img src=x onerror=alert(1)>`;
    d.competitors[0]!.url = "javascript:alert(1)";
    d.evidence.push({ id: "evd_x", kind: "page", label: "<b>bold</b>", url: "javascript:alert(2)", mode: "live", provider: "test", collectedAt: doc.generatedAt, excerpt: "<script>alert(3)</script>" });
    const html = render(d);
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x");
    expect(html).not.toMatch(/href="javascript:/i);
    expect(html).not.toContain("<script>alert");
  });

  it("withholds the hero number when the overall score is null, and never prints a zero for it", () => {
    const d = clone(doc);
    d.score.overall = null;
    d.score.band = null;
    d.score.suppressedReason = "Only 44% of the weighted checks could be measured (minimum 60%), so no overall score is shown";
    const html = render(d);
    expect(html).toContain("Overall score withheld");
    expect(html).not.toContain("rp-hero__num");
    expect(html).toContain("Only 44% of the weighted checks could be measured");
  });

  it("shows 'Not measured' for a category with no score and n/m for an unmeasured heatmap cell", () => {
    const d = clone(doc);
    d.score.categories[0]!.score = null;
    d.score.categories[0]!.suppressedReason = "Only 9% of applicable checks could be measured, so no score is shown";
    const cmp = d.comparison!;
    cmp.heatmap.cells[0]![1] = { score: null, label: null };
    const html = render(d);
    expect(html).toContain("Not measured");
    expect(html).toContain("n/m");
    expect(html).not.toMatch(/rp-cats__score">0</);
  });

  it("shows a persistent banner when any data is not live", () => {
    const d = clone(doc);
    d.isLive = false;
    expect(render(d)).toContain("Demonstration data");
    expect(render(doc)).not.toContain("Demonstration data");
  });

  /** The fake shops measure too little for an overall comparison, so this gives the ranking real values to draw. */
  const publishable = (): ReportDocument => {
    const d = clone(doc);
    const cmp = d.comparison!;
    cmp.overallPublishable = true;
    cmp.bars.forEach((b, i) => {
      b.value = 72 - i * 6;
      b.band = { min: 65, id: "competitive", label: "Competitive but improvable" };
      b.rank = i + 1;
    });
    return d;
  };

  it("gives every chart a table twin, and opens them all for print", () => {
    const d = publishable();
    const html = render(d);
    expect((html.match(/View as a table/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(html).not.toMatch(/<details class="rp-twin" open/);
    expect(render(d, { expandAll: true })).toMatch(/<details class="rp-twin" open/);
  });

  it("draws no ranking, and says why, when the shared checks are too few for an overall comparison score", () => {
    expect(doc.comparison?.overallPublishable).toBe(false);
    const html = render(doc);
    expect(html).toMatch(/not enough for an overall comparison score/);
    expect(html).not.toMatch(/Score on shared checks, 0 to 100/);
    expect(html).not.toContain("Highest score on shared checks");
    expect(html).not.toMatch(/The highest-scoring business on the shared checks/);
    // The category and per-check comparisons are still shown.
    expect(html).toContain("Score by category, 0 to 100");
  });

  it("names the highest-scoring business only when the overall comparison is publishable", () => {
    const d = publishable();
    d.comparison!.strongestPeerKey = d.comparison!.bars.find((b) => b.role === "peer")!.key;
    expect(render(d)).toMatch(/The highest-scoring business on the shared checks is/);
    expect(render(d)).not.toMatch(/strongest peer on the checks we could compare/i);
  });

  it("calls a middling match a search competitor only when search results were sampled", () => {
    const d = clone(doc);
    d.competitors[0]!.class = "search";
    d.competitors[0]!.searchMeasured = false;
    d.competitors[1]!.class = "search";
    d.competitors[1]!.searchMeasured = true;
    const html = render(d);
    expect(html).toContain("Partly similar business");
    expect(html).toContain("Search competitor");
  });

  it("says when a similarity figure rests on a minority of the factors, and shows an unmeasured factor as not measured", () => {
    const d = clone(doc);
    d.competitors[0]!.relevanceCoverage = 0.4;
    d.competitors[0]!.breakdown[0]!.score = null;
    const html = render(d);
    expect(html).toMatch(/of factors that could be measured/);
    expect(html).toMatch(/\(left out\)/);
  });

  it("keeps the page short: three full roadmap cards per group, the rest folded", () => {
    const d = clone(doc);
    const bucket = d.roadmap![0]!;
    const base = bucket.items[0]!;
    bucket.items = Array.from({ length: 6 }, (_, i) => ({ ...base, id: `rec_${i}`, title: `Item ${i}` }));
    const html = render(d);
    expect((html.match(/class="rp-rec"/g) ?? []).length).toBeGreaterThanOrEqual(6); // 3 full + 3 inside folds
    expect(html).toContain("3 more in this group");
    expect((html.match(/rp-fold"/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it("tells the reader how peers were chosen, and who chose them", () => {
    const html = render(doc);
    expect(html).toContain("Chosen by an analyst");
    expect(html).toContain("Each was checked by an analyst");
    const d = clone(doc);
    d.competitors[0]!.origin = "auto";
    expect(render(d)).toContain("Found automatically");
    expect(render(d)).not.toContain("Each was checked by an analyst");
  });

  it("does not say an analyst checked peers that an operator chose", () => {
    const d = clone(doc);
    for (const c of d.competitors) c.origin = "operator";
    const html = render(d);
    expect(html).not.toContain("Each was checked by an analyst");
    expect(html).toContain("Each was chosen by a person from its public pages");
    expect(html).toContain("none has had a separate analyst review");
  });

  it("names the peer and both results under where you lead and trail, and never prints a negative number of points", () => {
    const trail = doc.comparison!.trails[0]!;
    expect(trail.bestPeerName.length).toBeGreaterThan(0);
    expect(trail.delta).toBeLessThan(0);
    const html = render(doc);
    expect(html).toMatch(/\d+ points behind /);
    expect(html).toContain(`${trail.bestPeerName}:`);
    expect(html).not.toMatch(/-\d+ points/);
    expect(html).not.toMatch(/by -\d/);
  });

  it("does not double the full stop when a peer name already ends in one", () => {
    const d = clone(doc);
    d.comparison!.trails[0]!.bestPeerName = "Sendero Provisions Co.";
    const html = render(d);
    expect(html).toContain("points behind Sendero Provisions Co.<");
    expect(html).not.toContain("Co..");
  });

  it("opens on the biggest gaps and keeps the remaining checks one click away", () => {
    const d = clone(doc);
    const h = d.comparison!.heatmap;
    // Pad to 20 shared checks so the fold has something to hold.
    while (h.rows.length < 20) {
      const i = h.rows.length;
      h.rows.push({ id: `pad.${i}`, label: `Padding check ${i}`, category: "seo", weight: 1 });
      h.cells.push(h.cols.map(() => ({ score: 1, label: "ok" })));
    }
    const html = render(d);
    expect(html).toMatch(/Show the other \d+ checks/);
    // Every check is still in the page.
    for (const r of h.rows) expect(html).toContain(r.label);
  });

  it("states each finding as a criterion with its result, not as a claim", () => {
    const html = render(doc);
    expect(html).toMatch(/Result:<\/span>/);
  });
});
