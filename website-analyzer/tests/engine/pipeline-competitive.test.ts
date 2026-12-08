import { describe, expect, it } from "vitest";
import { closedBudgetGate } from "@/engine/pipeline/budget";
import { runCompetitive } from "@/engine/pipeline/competitive";
import { cand, fakeWeb, NOW, run, shop } from "./fixtures/fake-web";
import { toPublic } from "@/engine/reports/types";
import { DEFAULT_SERVICE_PACKAGES } from "@/engine/reports/packages";

/* ----------------------------------- the tests ----------------------------------- */

describe("runCompetitive: subject plus peers, end to end, no network and no provider keys", () => {
  const sites = () => ({
    "subject.test": shop({ brand: "Subject Shop", noindexProducts: true }),
    "peer-one.test": shop({ brand: "Peer One", withAbout: true, withTrust: true }),
    "peer-two.test": shop({ brand: "Peer Two", withAbout: true }),
    // "gone.test" does not exist: the fake resolver returns a DNS failure for it.
  });

  it("builds a report from measured crawls, compares only the readable peers, and lists the unreadable one without guessing", async () => {
    const web = fakeWeb(sites());
    const { result, statuses } = await run(web, [cand("peer-one.test", "Peer One"), cand("peer-two.test", "Peer Two"), cand("gone.test", "Gone Brand")]);
    const r = result.report;

    expect(statuses[0]).toMatch(/Analysing https:\/\/subject\.test/);
    expect(statuses.at(-1)).toBe("Building the report");

    // Subject measured from the crawl, with a real score and honest provenance.
    expect(r.subject.name).toBe("Subject Shop");
    expect(r.scope.pagesAnalysed).toBeGreaterThan(3);
    expect(r.isLive).toBe(true);

    // Every site in the run was fetched, and nothing outside the five known hosts was touched.
    expect(web.hosts().every((h) => /^(www\.)?(subject|peer-one|peer-two|gone)\.test$/.test(h))).toBe(true);

    // The unreadable candidate is never compared and never given a score. It is reported as
    // rejected with the real failure as the reason, so the reader can see it was tried.
    expect(result.analyses.map((a) => a.label)).not.toContain("Gone Brand");
    expect(r.competitors.map((c) => c.name)).not.toContain("Gone Brand");
    const gone = result.rejected.find((c) => c.name === "Gone Brand");
    expect(gone).toBeDefined();
    expect(gone?.reason).toMatch(/ENOTFOUND|dns|could not be read|resolve/i);
    expect(JSON.stringify(r.notices)).toMatch(/Gone Brand/);

    // Peers that were compared appear in the comparison, measured on shared checks only.
    expect(r.scope.competitorsCompared).toBe(r.comparison ? r.comparison.bars.length - 1 : 0);
    if (r.comparison) {
      expect(r.comparison.sharedChecks).toBeGreaterThan(0);
      expect(r.comparison.fairnessNote).toMatch(/every site/);
    }
  });

  it("withholds the overall score when too little could be measured, instead of inflating it", async () => {
    const { result } = await run(fakeWeb(sites()), [cand("peer-one.test", "Peer One")]);
    const s = result.report.score;
    // A crawl alone cannot measure speed, accessibility or design, so coverage is below the minimum.
    expect(s.overall).toBeNull();
    expect(s.coverage).toBeLessThan(0.6);
    expect(result.report.notices.some((n) => n.level === "caution" && n.area === "score" && /backed by measured checks/.test(n.text))).toBe(true);
    // Categories that did have enough measured checks still carry a score; the rest say why not.
    const seo = s.categories.find((c) => c.id === "seo");
    expect(seo?.score).not.toBeNull();
    const withheld = s.categories.filter((c) => c.score === null);
    expect(withheld.length).toBeGreaterThan(0);
    for (const c of withheld) expect(c.suppressedReason).toMatch(/could be measured/);
  });

  it("is deterministic: the same crawl gives the same scores", async () => {
    const a = await run(fakeWeb(sites()), [cand("peer-one.test", "Peer One")]);
    const b = await run(fakeWeb(sites()), [cand("peer-one.test", "Peer One")]);
    expect(a.result.subject.score.overall).toBe(b.result.subject.score.overall);
    expect(a.result.subject.score.categories.map((c) => [c.id, c.score])).toEqual(b.result.subject.score.categories.map((c) => [c.id, c.score]));
  });

  it("reports missing providers as gaps and never fills them in", async () => {
    const { result } = await run(fakeWeb(sites()), [cand("peer-one.test", "Peer One")]);
    const gaps = result.subject.gaps;
    expect(gaps.length).toBeGreaterThan(0);
    expect(gaps.every((g) => ["unavailable", "error", "not_configured", "skipped"].includes(g.status))).toBe(true);
    expect(gaps.some((g) => g.status === "not_configured")).toBe(true);
    // No field data was invented: the performance section carries no field figures.
    expect(result.report.performance?.field).toBe("unavailable");
    // And the limits section tells the reader so.
    expect(result.report.limitations.join(" ")).toMatch(/not (measured|configured|available)|unavailable|could not be measured/i);
  });

  it("finds the noindex product pages on the subject and does not call them a pass", async () => {
    const { result } = await run(fakeWeb(sites()), [cand("peer-one.test", "Peer One")]);
    const indexRules = result.subject.score.rules.filter((r) => r.ruleId.startsWith("seo.indexability"));
    expect(indexRules.length).toBeGreaterThan(0);
    expect(indexRules.some((r) => r.status === "scored" && (r.score ?? 1) < 0.85)).toBe(true);
  });

  it("keeps internal sales material out of the public render", async () => {
    const { result } = await run(fakeWeb(sites()), [cand("peer-one.test", "Peer One")]);
    expect(result.report.internal).toBeDefined();
    const pub = toPublic(result.report);
    expect(pub.internal).toBeUndefined();
    const text = JSON.stringify(pub);
    expect(text).not.toMatch(/talkingPoints|discoveryQuestions/);
    // Service descriptions are public and never carry a price or a discount.
    for (const p of DEFAULT_SERVICE_PACKAGES) expect(p.publicDescription).not.toMatch(/\$|%|discount|per month|price/i);
    expect(text).not.toMatch(/\$\d|\bdiscount/i);
  });

  it("does not use an aspirational peer without a written justification", async () => {
    const { result } = await run(fakeWeb(sites()), [{ ...cand("peer-one.test", "Peer One"), requested: "aspirational" }]);
    const peer = result.report.competitors.find((c) => c.name === "Peer One");
    expect(peer?.class).not.toBe("aspirational");
  });

  it("stops between candidates when the signal is aborted", async () => {
    const web = fakeWeb(sites());
    const controller = new AbortController();
    let n = 0;
    const result = await runCompetitive({
      subjectUrl: "https://subject.test/",
      candidates: [cand("peer-one.test", "Peer One"), cand("peer-two.test", "Peer Two")],
      fetcher: web.fetcher,
      providerContext: { signal: controller.signal, budget: closedBudgetGate(), now: () => NOW },
      onStatus: (m) => {
        if (m.startsWith("Analysing candidate") && ++n === 1) controller.abort();
      },
    });
    expect(result.analyses.length).toBeLessThanOrEqual(2);
    expect(web.hosts()).not.toContain("peer-two.test");
  });
});

describe("text shortened for the report never ends mid-sentence", () => {
  it("keeps short text as it is, cuts long text at a sentence or a word, and never leaves a stub", async () => {
    const { clean } = await import("@/engine/reports/build");
    expect(clean("Short text.")).toBe("Short text.");
    expect(clean("  spaced \n out\ttext ")).toBe("spaced out text");
    const long = "First sentence is here and complete. Second sentence runs on for a good while and would be cut in the middle of a thought.";
    expect(clean(long, 80)).toBe("First sentence is here and complete.");
    const noStops = "one two three four five six seven eight nine ten eleven twelve";
    const cut = clean(noStops, 30);
    expect(cut.endsWith("...")).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(33);
    expect(cut.replace("...", "")).toMatch(/\w$/);
    expect(noStops.startsWith(cut.replace("...", ""))).toBe(true);
    // The real CrUX reason is whole in the limitations list.
    const crux = "No field data available for this site. The Chrome UX Report only covers sites with enough real visitor traffic, so low traffic sites often have none; this is normal and is not a failure.";
    expect(clean(crux, 320)).toBe(crux);
  });
});
