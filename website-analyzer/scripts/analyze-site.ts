/**
 * Live single-site analysis from the command line.
 *
 *   npx tsx scripts/analyze-site.ts https://example.com [--label "Example"] [--out ./out] [--depth quick|competitive|growth] [--browser]
 *
 * Reads credentials from the environment only. Paid calls are refused unless the budget gate is
 * opened; this script never opens it. Anything unavailable is printed as a gap, not guessed.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSafeFetcher } from "../src/engine/net";
import { analyzeSite, type AnalysisDepth } from "../src/engine/pipeline/analyze-site";
import { closedBudgetGate } from "../src/engine/pipeline/budget";
import { createProviders, describeProviders } from "../src/engine/providers/registry";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const url = process.argv[2];
  if (!url || url.startsWith("--")) {
    console.error("usage: analyze-site <url> [--label name] [--out dir] [--depth quick|competitive|growth] [--browser]");
    process.exit(2);
  }
  const depth = (arg("depth") ?? "competitive") as AnalysisDepth;
  const providers = createProviders({ browser: process.argv.includes("--browser") });
  console.error("providers:");
  for (const p of describeProviders(providers)) console.error(`  ${p.configured ? "ready      " : "not set up "} ${p.id} (${p.capability})${p.missing.length ? ` needs ${p.missing.join(", ")}` : ""}`);

  const controller = new AbortController();
  const analysis = await analyzeSite({
    siteKey: "subject",
    role: "subject",
    ...(arg("label") ? { label: arg("label") } : {}),
    url,
    fetcher: createSafeFetcher(),
    providers: { psi: providers.psi, crux: providers.crux, ...(providers.browser ? { browser: providers.browser } : {}) },
    providerContext: { signal: controller.signal, budget: closedBudgetGate(), now: () => new Date().toISOString() },
    depth,
    onProgress: (p) => console.error(`  crawl ${p.done}/${p.total} ${p.label}`),
  });

  const { score } = analysis;
  const summary = {
    url: analysis.url,
    label: analysis.label,
    industry: analysis.classification.industry,
    classificationConfidence: analysis.classification.confidence,
    businessModel: analysis.classification.businessModel,
    pagesCrawled: analysis.crawl.pageCount,
    blocked: analysis.crawl.blocked,
    failure: analysis.crawl.failure ?? null,
    overall: score.overall,
    band: score.band?.label ?? null,
    coverage: score.coverage,
    confidence: score.confidenceLabel,
    suppressed: score.overallSuppressedReason,
    categories: score.categories.map((c) => ({ id: c.id, score: c.score, coverage: c.coverage })),
    gaps: analysis.gaps.map((g) => `${g.capability}${g.device ? `:${g.device}` : ""} ${g.status}: ${g.message}`),
  };
  console.log(JSON.stringify(summary, null, 2));

  const out = arg("out");
  if (out) {
    mkdirSync(out, { recursive: true });
    const host = analysis.domain.replace(/[^a-z0-9.-]/g, "_");
    writeFileSync(join(out, `${host}.analysis.json`), JSON.stringify({ ...analysis, bundle: undefined, htmlByUrl: undefined }, null, 2));
    console.error(`wrote ${join(out, `${host}.analysis.json`)}`);
    for (const shot of analysis.screenshots) {
      const file = join(out, `${host}.${shot.device}${shot.fullPage ? ".full" : ""}.png`);
      writeFileSync(file, shot.bytes);
      console.error(`wrote ${file}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
