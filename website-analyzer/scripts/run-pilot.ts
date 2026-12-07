/**
 * Pilot: Punchy Cowboy against verified independent western apparel peers.
 *
 *   npx tsx scripts/run-pilot.ts [--out ./out] [--browser]
 *
 * Candidates below were researched and checked by hand on 2026-12-07 (each home page was fetched
 * and read; the search evidence is recorded with it). A brand that could not be verified is not
 * listed. Nothing here contacts any business, and no paid provider runs without a budget.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSafeFetcher } from "../src/engine/net";
import { closedBudgetGate } from "../src/engine/pipeline/budget";
import { runCompetitive, type CandidateInput } from "../src/engine/pipeline/competitive";
import { createProviders, describeProviders } from "../src/engine/providers/registry";

const RETRIEVED = "2026-12-07T00:00:00.000Z";

const CANDIDATES: CandidateInput[] = [
  {
    url: "https://www.doublerwestern.com/",
    label: "Double R Western",
    origin: "analyst",
    sources: [{ url: "https://www.doublerwestern.com/", title: "Double R Western: Western Graphic Tees, Hats & Hoodies. Independent heritage Western apparel", retrievedAt: RETRIEVED, kind: "home_page_read" }],
  },
  {
    url: "https://steelsaddle.co/",
    label: "Steel & Saddle",
    origin: "analyst",
    sources: [{ url: "https://steelsaddle.co/", title: "Steel & Saddle: country western tees, hoodies and caps, every design a verse, printed in Nashville", retrievedAt: RETRIEVED, kind: "home_page_read" }],
  },
  {
    url: "https://cowboycool.com/",
    label: "Cowboy Cool",
    origin: "analyst",
    sources: [{ url: "https://cowboycool.com/", title: "Cowboy Cool: a Texas-based western lifestyle brand, apparel, hats and accessories", retrievedAt: RETRIEVED, kind: "home_page_read" }],
  },
  {
    url: "https://senderopc.com/",
    label: "Sendero Provisions Co.",
    requested: "aspirational",
    justification:
      "Independent Texas western brand known for funky art and one-of-a-kind graphic designs, sold direct and through retailers. It is larger and further along than Punchy Cowboy, so it shows what a strong brand story and storefront look like in this market.",
    origin: "analyst",
    sources: [
      { url: "https://senderopc.com/", title: "Sendero Provisions Co.: high quality goods inspired by the West", retrievedAt: RETRIEVED, kind: "home_page_read" },
      { url: "https://www.dallasmarketcenter.com/exhibitors/sendero-provisions-co/", title: "Dallas Market Center exhibitor listing", retrievedAt: RETRIEVED, kind: "web_search" },
    ],
  },
  {
    url: "https://thelittlewesternbrand.com/",
    label: "The Little Western Brand",
    origin: "analyst",
    sources: [{ url: "https://thelittlewesternbrand.com/", title: "Baby and kids western wear", retrievedAt: RETRIEVED, kind: "home_page_read" }],
  },
];

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const providers = createProviders({ browser: process.argv.includes("--browser") });
  for (const p of describeProviders(providers)) console.error(`  ${p.configured ? "ready      " : "not set up "} ${p.id} (${p.capability})`);

  const controller = new AbortController();
  const result = await runCompetitive({
    subjectUrl: "https://punchycowboy.com/",
    subjectLabel: "Punchy Cowboy",
    candidates: CANDIDATES,
    fetcher: createSafeFetcher(),
    providers: { psi: providers.psi, crux: providers.crux, ...(providers.browser ? { browser: providers.browser } : {}) },
    providerContext: { signal: controller.signal, budget: closedBudgetGate(), now: () => new Date().toISOString() },
    depth: "competitive",
    onStatus: (m) => console.error(`> ${m}`),
  });

  const out = arg("out") ?? "./pilot-out";
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "punchycowboy.report.json"), JSON.stringify(result.report, null, 2));
  // Screenshots are written as PNG files; the JSON keeps only their metadata, never raw bytes.
  const slim = result.analyses.map((a) => {
    const shots = a.screenshots.map((shot) => {
      const file = `${a.domain.replace(/[^a-z0-9.-]/g, "_")}.${shot.device}${shot.fullPage ? ".full" : ""}.png`;
      writeFileSync(join(out, file), shot.bytes);
      return { file, device: shot.device, fullPage: shot.fullPage, evidence: shot.evidence };
    });
    return { ...a, bundle: undefined, htmlByUrl: undefined, screenshots: shots };
  });
  writeFileSync(join(out, "punchycowboy.analyses.json"), JSON.stringify(slim, null, 2));

  const r = result.report;
  console.log(JSON.stringify({
    headline: r.headline,
    score: { overall: r.score.overall, coverage: r.score.coverage, categories: r.score.categories.map((c) => [c.id, c.score, Math.round(c.coverage * 100)]) },
    peers: r.competitors.map((c) => ({ name: c.name, class: c.class, relevance: c.relevance, notComparable: c.notComparableReason ?? null })),
    rejected: result.rejected,
    comparison: r.comparison && { shared: r.comparison.sharedChecks, subject: r.comparison.subjectChecks, bars: r.comparison.bars.map((b) => [b.label, b.value, b.rank]), leads: r.comparison.leads.length, trails: r.comparison.trails.length, ties: r.comparison.ties, strongest: r.comparison.strongestPeerKey },
    roadmap: r.roadmap?.map((b) => [b.bucket, b.items.map((i) => i.title)]),
  }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
