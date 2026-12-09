import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { candidatesPath, flagValue, loadCandidates } from "../../scripts/pilot-candidates";

const dir = mkdtempSync(join(tmpdir(), "gi-candidates-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const source = { url: "https://peer.example/", title: "Peer home page", retrievedAt: "2026-01-01T00:00:00.000Z", kind: "home_page_read" };
const good = { url: "https://peer.example/", label: "Peer Shop", origin: "operator", sources: [source] };
function file(name: string, body: unknown): string {
  const path = join(dir, name);
  writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body));
  return path;
}

describe("flag parsing for the pilot scripts", () => {
  it("reads the value after a flag", () => {
    expect(flagValue(["--subject", "https://a.example/", "--browser"], "subject")).toBe("https://a.example/");
  });
  it("returns undefined for an absent flag", () => {
    expect(flagValue(["--browser"], "candidates")).toBeUndefined();
  });
  it("treats a flag with no value, or another flag in its place, as an error", () => {
    expect(() => flagValue(["--candidates"], "candidates")).toThrow(/--candidates needs a value/);
    expect(() => flagValue(["--candidates", "--browser"], "candidates")).toThrow(/--candidates needs a value/);
  });
  it("prefers the flag over the environment, and ignores an empty variable", () => {
    expect(candidatesPath(["--candidates", "a.json"], { KIJA_PILOT_CANDIDATES: "b.json" })).toBe("a.json");
    expect(candidatesPath([], { KIJA_PILOT_CANDIDATES: "b.json" })).toBe("b.json");
    expect(candidatesPath([], { KIJA_PILOT_CANDIDATES: "" })).toBeUndefined();
    expect(candidatesPath([], {})).toBeUndefined();
  });
});

describe("loading the candidate list", () => {
  it("returns a valid list unchanged", () => {
    expect(loadCandidates(file("good.json", [good]))).toEqual([good]);
  });
  it("says what to do when there is no file", () => {
    expect(() => loadCandidates(undefined)).toThrow(/--candidates/);
  });
  it("names the path when the file is missing or is not JSON", () => {
    const missing = join(dir, "missing.json");
    expect(() => loadCandidates(missing)).toThrow(new RegExp(`could not read candidates from ${missing.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    expect(() => loadCandidates(file("broken.json", "{not json"))).toThrow(/could not read candidates from .*broken\.json/);
  });
  it("refuses anything but a non-empty array", () => {
    expect(() => loadCandidates(file("empty.json", []))).toThrow(/non-empty JSON array/);
    expect(() => loadCandidates(file("object.json", { candidates: [good] }))).toThrow(/non-empty JSON array/);
  });
  it("points at the candidate number and url when an entry is wrong", () => {
    expect(() => loadCandidates(file("a.json", [good, "peer.example"]))).toThrow(/candidate 2 must be an object/);
    expect(() => loadCandidates(file("b.json", [{ ...good, url: "not a url" }]))).toThrow(/candidate 1 needs an http\(s\) "url"/);
    expect(() => loadCandidates(file("c.json", [{ ...good, url: "ftp://peer.example/" }]))).toThrow(/candidate 1 needs an http\(s\) "url"/);
    expect(() => loadCandidates(file("d.json", [{ ...good, sources: [] }]))).toThrow(/candidate 1 \(https:\/\/peer\.example\/\) needs at least one source/);
  });
  it("refuses a misspelt key, so a business meant to be excluded is not compared", () => {
    expect(() => loadCandidates(file("h.json", [{ ...good, excluded: "sells to a different customer" }]))).toThrow(/candidate 1 .* has unknown key: excluded/);
    expect(() => loadCandidates(file("i.json", [{ ...good, exclude: "" }]))).toThrow(/"exclude" must be a non-empty string/);
    expect(() => loadCandidates(file("j.json", [{ ...good, label: 7 }]))).toThrow(/"label" must be a non-empty string/);
  });
  it("checks the peer class and the origin against the values the engine knows", () => {
    expect(() => loadCandidates(file("k.json", [{ ...good, requested: "aspiration" }]))).toThrow(/"requested" must be one of direct, search, aspirational/);
    expect(() => loadCandidates(file("l.json", [{ ...good, origin: "Operator" }]))).toThrow(/"origin" must be one of auto, operator, analyst/);
    const ok = { ...good, requested: "aspirational", justification: "A larger brand used as a benchmark for the category", exclude: "does not sell to the same customers" };
    expect(loadCandidates(file("m.json", [ok]))).toEqual([ok]);
  });
  it("checks each source", () => {
    expect(() => loadCandidates(file("e.json", [{ ...good, sources: [source, { ...source, retrievedAt: 5 }] }]))).toThrow(/source 2 needs/);
    expect(() => loadCandidates(file("f.json", [{ ...good, sources: [{ ...source, url: "javascript:alert(1)" }] }]))).toThrow(/source 1 needs/);
    expect(() => loadCandidates(file("g.json", [{ ...good, sources: [{ url: source.url, retrievedAt: source.retrievedAt }] }]))).toThrow(/source 1 needs/);
  });
});
