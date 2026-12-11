/**
 * Reads the candidate peers for a pilot run from a JSON file kept outside this repository.
 *
 * The file is a JSON array of candidates, for example:
 *
 *   [
 *     {
 *       "url": "https://peer.example/",
 *       "label": "Peer Shop",
 *       "origin": "operator",
 *       "sources": [{ "url": "https://peer.example/", "title": "Peer Shop home page", "retrievedAt": "2026-01-01T00:00:00.000Z", "kind": "home_page_read" }]
 *     }
 *   ]
 *
 * Each entry is a candidate only: the run decides which of them are comparable and records why. An entry may carry
 * `requested: "aspirational"` with a justification, or `exclude` with a reason (see CandidateInput). Keep the real list
 * under docs/pilot/, which is git-ignored, and pass it with --candidates <file> or KIJA_PILOT_CANDIDATES.
 * Nothing here contacts any business.
 */
import { readJson } from "./read-json";
import type { CandidateInput } from "../src/engine/pipeline/competitive";

/** The value after `--name`, or undefined when the flag is absent. A flag with no value after it is an error, not a silent default. */
export function flagValue(argv: readonly string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = argv[i + 1];
  if (value === undefined || value.startsWith("--")) throw new Error(`--${name} needs a value`);
  return value;
}

/** Where the candidate list is: `--candidates <file>` first, then KIJA_PILOT_CANDIDATES. */
export function candidatesPath(argv: readonly string[], env: Record<string, string | undefined>): string | undefined {
  return flagValue(argv, "candidates") ?? (env.KIJA_PILOT_CANDIDATES || undefined);
}

const KNOWN_KEYS = new Set(["url", "label", "requested", "justification", "origin", "exclude", "sources"]);
const PEER_CLASSES = ["direct", "search", "aspirational"];
const ORIGINS = ["auto", "operator", "analyst"];
const nonEmpty = (value: unknown): boolean => typeof value === "string" && value.trim() !== "";

const isHttpUrl = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  try {
    return /^https?:$/.test(new URL(value).protocol);
  } catch {
    return false;
  }
};

export function loadCandidates(path: string | undefined): CandidateInput[] {
  if (!path) throw new Error("no candidates file: pass --candidates <file.json> or set KIJA_PILOT_CANDIDATES (format: see scripts/pilot-candidates.ts)");
  let data: unknown;
  try {
    data = readJson<unknown>(path);
  } catch (e) {
    throw new Error(`could not read candidates from ${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!Array.isArray(data) || data.length === 0) throw new Error(`${path} must hold a non-empty JSON array of candidates`);
  data.forEach((c, i) => {
    const where = `${path}: candidate ${i + 1}`;
    const entry = c as Partial<CandidateInput> | null;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`${where} must be an object`);
    if (!isHttpUrl(entry.url)) throw new Error(`${where} needs an http(s) "url" string`);
    // A misspelt key (for example "excluded" for "exclude") would otherwise be ignored, and a business meant to be left out would be compared.
    const unknown = Object.keys(entry).filter((k) => !KNOWN_KEYS.has(k));
    if (unknown.length) throw new Error(`${where} (${entry.url}) has unknown ${unknown.length === 1 ? "key" : "keys"}: ${unknown.join(", ")}`);
    for (const key of ["label", "justification", "exclude"] as const) {
      if (key in entry && !nonEmpty(entry[key])) throw new Error(`${where} (${entry.url}): "${key}" must be a non-empty string when present`);
    }
    if ("requested" in entry && !PEER_CLASSES.includes(entry.requested as string)) throw new Error(`${where} (${entry.url}): "requested" must be one of ${PEER_CLASSES.join(", ")}`);
    if ("origin" in entry && !ORIGINS.includes(entry.origin as string)) throw new Error(`${where} (${entry.url}): "origin" must be one of ${ORIGINS.join(", ")}`);
    if (!Array.isArray(entry.sources) || entry.sources.length === 0) throw new Error(`${where} (${entry.url}) needs at least one source`);
    entry.sources.forEach((src, j) => {
      const s = src as Partial<CandidateInput["sources"][number]> | null;
      if (!s || typeof s !== "object" || !isHttpUrl(s.url) || typeof s.retrievedAt !== "string" || typeof s.kind !== "string") {
        throw new Error(`${where} (${entry.url}): source ${j + 1} needs an http(s) "url", a "retrievedAt" string and a "kind" string`);
      }
    });
  });
  return data as CandidateInput[];
}
