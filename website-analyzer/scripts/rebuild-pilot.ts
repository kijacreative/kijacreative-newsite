/**
 * Rebuilds the pilot report from saved measurements, without recrawling anything:
 *
 *   npx tsx scripts/rebuild-pilot.ts <pilot.analyses.json> --candidates <file.json> [--out pilot-out/pilot.rebuilt.report.json]
 *
 * The score, the business profile, the peer choice and the report are deterministic functions of the saved
 * evidence, so a stored snapshot is re-scored and re-rendered whenever the rules, the profile builder or the
 * report builder improve. What was read from each page cannot change this way: extraction fixes only reach a
 * snapshot when the site is crawled again, and the output says so.
 */
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { readJson } from "./read-json";
import { assembleCompetitive } from "../src/engine/pipeline/competitive";
import { rescoreAnalysis, type SavedAnalysis } from "../src/engine/pipeline/rescore";
import { getDomain } from "tldts";
import { candidatesPath, flagValue, loadCandidates } from "./pilot-candidates";
import { toClient } from "../src/engine/reports/types";

const path = process.argv[2];
if (!path || path.startsWith("--")) throw new Error("usage: rebuild-pilot.ts <analyses.json> --candidates <file.json> [--out report.json]");
const CANDIDATES = loadCandidates(candidatesPath(process.argv, process.env));
const out = flagValue(process.argv, "out") ?? "pilot-out/pilot.rebuilt.report.json";
// pilot-out/ is git-ignored; a default that lands anywhere else could put measurements of a real site in a commit.
mkdirSync(dirname(out), { recursive: true });

// Saved analyses keep metadata only (no page bodies, no screenshot bytes), which is all the report needs.
const now = new Date().toISOString();
const analyses = readJson<SavedAnalysis[]>(path).map((a) => rescoreAnalysis(a, { now }));
const subject = analyses.find((a) => a.role === "subject");
if (!subject) throw new Error("no subject analysis in file");

const candidates = analyses
  .filter((a) => a.role === "peer")
  .map((analysis) => {
    const input = CANDIDATES.find((c) => {
      const host = new URL(c.url).hostname;
      return (getDomain(host) ?? host) === analysis.businessProfile.domain;
    });
    if (!input) throw new Error(`no candidate definition for ${analysis.businessProfile.domain} (is --candidates the list this snapshot was made with?)`);
    return { input, analysis };
  });

const result = assembleCompetitive({ subject, candidates, now, depth: "competitive", onStatus: (m) => console.error(`> ${m}`) });
// The shareable file carries no internal sales material; the full document, which does, is kept beside it.
writeFileSync(out, JSON.stringify(toClient(result.report), null, 2));
const internalOut = /\.json$/.test(out) ? out.replace(/\.json$/, ".internal.json") : `${out}.internal.json`;
writeFileSync(internalOut, JSON.stringify(result.report, null, 2));
console.error(`wrote ${out} (shareable) and ${internalOut} (internal, do not send)`);
const engine = (() => {
  try {
    const rev = execSync("git rev-parse --short HEAD", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const dirty = execSync("git status --porcelain -- src", { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().length > 0;
    return dirty ? `${rev}+uncommitted` : rev;
  } catch {
    return "unknown";
  }
})();
console.error(`engine ${engine}`);
console.log(JSON.stringify({ peers: result.report.competitors.map((c) => [c.name, c.class, c.relevance]), rejected: result.rejected, overall: result.report.score.overall, coverage: result.report.score.coverage, shared: result.report.comparison?.sharedChecks }, null, 1));
