/**
 * Pilot run: one subject business against a short list of candidate peers (see pilot-candidates.ts).
 *
 *   npx tsx scripts/run-pilot.ts --subject https://subject.example/ --label "Subject Name" [--out ./pilot-out] [--browser]
 *
 * The candidates come from scripts/pilot-candidates.ts. Each one is a candidate only: the run decides
 * which of them are comparable and records why. Nothing here contacts any business, and no paid
 * provider runs without a budget.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSafeFetcher } from "../src/engine/net";
import { closedBudgetGate } from "../src/engine/pipeline/budget";
import { runCompetitive } from "../src/engine/pipeline/competitive";
import { createProviders, describeProviders } from "../src/engine/providers/registry";
import { CANDIDATES } from "./pilot-candidates";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const subjectUrl = arg("subject");
  const subjectLabel = arg("label");
  if (!subjectUrl || !subjectLabel) throw new Error('usage: run-pilot.ts --subject <https://site/> --label "Business name" [--out ./pilot-out] [--browser]');
  const providers = createProviders({ browser: process.argv.includes("--browser") });
  for (const p of describeProviders(providers)) console.error(`  ${p.configured ? "ready      " : "not set up "} ${p.id} (${p.capability})`);

  const controller = new AbortController();
  const result = await runCompetitive({
    subjectUrl,
    subjectLabel,
    candidates: CANDIDATES,
    fetcher: createSafeFetcher(),
    providers: { psi: providers.psi, crux: providers.crux, ...(providers.browser ? { browser: providers.browser } : {}) },
    providerContext: { signal: controller.signal, budget: closedBudgetGate(), now: () => new Date().toISOString() },
    depth: "competitive",
    onStatus: (m) => console.error(`> ${m}`),
  });

  const out = arg("out") ?? "./pilot-out";
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "pilot.report.json"), JSON.stringify(result.report, null, 2));
  // Screenshots are written as PNG files; the JSON keeps only their metadata, never raw bytes.
  const slim = result.analyses.map((a) => {
    const shots = a.screenshots.map((shot) => {
      const file = `${a.domain.replace(/[^a-z0-9.-]/g, "_")}.${shot.device}${shot.fullPage ? ".full" : ""}.png`;
      writeFileSync(join(out, file), shot.bytes);
      return { file, device: shot.device, fullPage: shot.fullPage, evidence: shot.evidence };
    });
    return { ...a, bundle: undefined, htmlByUrl: undefined, screenshots: shots };
  });
  writeFileSync(join(out, "pilot.analyses.json"), JSON.stringify(slim, null, 2));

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
