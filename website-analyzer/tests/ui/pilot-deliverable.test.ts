import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

// A sample report and its snapshot are kept privately, not in this public repository, so these checks run only where a copy
// has been put at `dir` (or KIJA_PILOT_DIR): report.html and snapshot.analyses.json.gz. KIJA_PILOT_SUBJECT optionally names
// the domain that must be in the snapshot.
const dir = process.env.KIJA_PILOT_DIR ?? "";
const present = dir !== "" && existsSync(`${dir}/report.html`) && existsSync(`${dir}/snapshot.analyses.json.gz`);

describe.skipIf(!present)("the stored pilot deliverable", () => {
  const read = () => readFileSync(`${dir}/report.html`, "utf8");

  it("is one self-contained, non-indexed page with no script", () => {
    const html = read();
    expect(html).toMatch(/<meta name="robots" content="[^"]*noindex/);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\son[a-z]+="/i);
    // No external stylesheet, font or image is requested when the page opens.
    expect(html).not.toMatch(/<link[^>]+href="https?:/i);
    expect(html).not.toMatch(/<img[^>]+src="https?:/i);
  });

  it("carries no internal sales material, price or discount", () => {
    const html = read();
    expect(html).not.toMatch(/talkingPoints|discoveryQuestions|internal-only/i);
    expect(html).not.toMatch(/\$\d|\bdiscount\b|per month/i);
  });

  it("is labelled as measured live and says why no overall score is shown", () => {
    const html = read();
    expect(html).toContain("Measured live");
    expect(html).toMatch(/Overall score withheld/i);
  });

  it("tallies leads, trails and ties over the same shared checks it states", () => {
    const html = read();
    const text = html.replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ");
    const shared = /on (\d+) shared checks/.exec(text);
    const tally = /leads on (\d+), trails on (\d+) and ties on (\d+)/.exec(text);
    expect(shared).not.toBeNull();
    expect(tally).not.toBeNull();
    expect(Number(tally![1]) + Number(tally![2]) + Number(tally![3])).toBe(Number(shared![1]));
  });

  it("is backed by a snapshot that is real measurement, not a demo fixture", () => {
    const snapshot = JSON.parse(gunzipSync(readFileSync(`${dir}/snapshot.analyses.json.gz`)).toString("utf8")) as Array<{ domain: string; label?: string }>;
    expect(snapshot.length).toBeGreaterThanOrEqual(3);
    if (process.env.KIJA_PILOT_SUBJECT) expect(snapshot.map((a) => a.domain)).toContain(process.env.KIJA_PILOT_SUBJECT);
    const modes = new Set([...JSON.stringify(snapshot).matchAll(/"mode":"([a-z]+)"/g)].map((m) => m[1]));
    expect([...modes]).toEqual(["live"]);
  });
});
