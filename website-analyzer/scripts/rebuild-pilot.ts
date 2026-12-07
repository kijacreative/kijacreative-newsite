/**
 * Rebuilds the pilot report from saved measurements, without recrawling anything:
 *
 *   npx tsx scripts/rebuild-pilot.ts <punchycowboy.analyses.json> [--out report.json]
 *
 * The peer choice and the report are deterministic functions of the saved analyses, so a stored snapshot
 * can be re-rendered whenever the report builder or the peer rules improve.
 */
import { writeFileSync } from "node:fs";
import { readJson } from "./read-json";
import { assembleCompetitive } from "../src/engine/pipeline/competitive";
import type { SiteAnalysis } from "../src/engine/pipeline/analyze-site";
import { CANDIDATES } from "./pilot-candidates";

const path = process.argv[2];
if (!path || path.startsWith("--")) throw new Error("usage: rebuild-pilot.ts <analyses.json> [--out report.json]");
const i = process.argv.indexOf("--out");
const out = i >= 0 ? process.argv[i + 1] : "punchycowboy.report.json";

// Saved analyses keep metadata only (no page bodies, no screenshot bytes), which is all the report needs.
const analyses = readJson<SiteAnalysis[]>(path);
const subject = analyses.find((a) => a.role === "subject");
if (!subject) throw new Error("no subject analysis in file");

const candidates = analyses
  .filter((a) => a.role === "peer")
  .map((analysis) => {
    const input = CANDIDATES.find((c) => new URL(c.url).hostname.replace(/^www\./, "") === analysis.businessProfile.domain);
    if (!input) throw new Error(`no candidate definition for ${analysis.businessProfile.domain}`);
    return { input, analysis };
  });

const result = assembleCompetitive({ subject, candidates, now: new Date().toISOString(), depth: "competitive", onStatus: (m) => console.error(`> ${m}`) });
writeFileSync(out, JSON.stringify(result.report, null, 2));
console.error(`wrote ${out}`);
console.log(JSON.stringify({ peers: result.report.competitors.map((c) => [c.name, c.class, c.relevance]), rejected: result.rejected, overall: result.report.score.overall, coverage: result.report.score.coverage, shared: result.report.comparison?.sharedChecks }, null, 1));
