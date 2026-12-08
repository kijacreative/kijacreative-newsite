import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const loader = readFileSync("public/embed.js", "utf8");
const form = readFileSync("src/app/(kija)/embed/EmbedForm.tsx", "utf8");
const snippet = readFileSync("integrations/kija-site/analyzer-section.html", "utf8");

describe("embed.js (runs on the host's page, so it is held to a strict standard)", () => {
  it("accepts a height only from its own frame, at its own origin, and only as a finite number", () => {
    expect(loader).toMatch(/event\.origin !== origin/);
    expect(loader).toMatch(/event\.source !== frame\.contentWindow/);
    expect(loader).toMatch(/typeof data\.height !== "number"/);
    expect(loader).toMatch(/isFinite\(data\.height\)/);
  });

  it("clamps the height so a hostile message cannot make the frame huge or invisible", () => {
    expect(loader).toMatch(/Math\.min\(Math\.max\(Math\.ceil\(data\.height\), 120\), 600\)/);
  });

  it("never evaluates strings, writes HTML, reads cookies or storage, or touches the host's content", () => {
    for (const bad of [/\beval\(/, /new Function/, /innerHTML/, /outerHTML/, /document\.write/, /document\.cookie/, /localStorage/, /sessionStorage/, /XMLHttpRequest/, /\bfetch\(/]) expect(loader).not.toMatch(bad);
  });

  it("makes exactly one lazy, titled iframe pointing at /embed on the script's own origin", () => {
    expect(loader).toMatch(/frame\.src = origin \+ "\/embed"/);
    expect(loader).toMatch(/frame\.loading = "lazy"/);
    expect(loader).toMatch(/frame\.title = /);
    expect(loader).toMatch(/mount\.querySelector\("iframe"\)/);
  });

  it("marks the mount ready only after a valid height message from its own frame", () => {
    const ready = loader.indexOf('mount.setAttribute("data-kgi-ready"');
    expect(ready).toBeGreaterThan(-1);
    expect(ready).toBeGreaterThan(loader.indexOf("typeof data.height"));
    expect(ready).toBeGreaterThan(loader.indexOf("event.source !== frame.contentWindow"));
  });

  it("is small enough not to matter for page speed", () => {
    expect(Buffer.byteLength(loader)).toBeLessThan(2500);
  });
});

describe("the embedded form", () => {
  it("sends the whole window to the private result page rather than showing it in the frame", () => {
    expect(form).toMatch(/window\.top/);
    expect(form).toMatch(/body\.resultUrl/);
  });

  it("starts the scan through the public API with a JSON body and nothing else", () => {
    expect(form).toMatch(/\/api\/v1\/public\/scans/);
    expect(form).toMatch(/JSON\.stringify\(\{ url:/);
  });

  it("carries the same hidden field that turns bots away", () => {
    expect(form).toMatch(/name="company"/);
    expect(form).toMatch(/if \(String\(data\.get\("company"\) \?\? ""\)\) return/);
  });
});

describe("the Kija site snippet", () => {
  it("keeps the headline and lead-in as real page text and reserves the frame's height", () => {
    expect(snippet).toMatch(/<h2 id="analyzer-heading">Is your website working as hard as you are\?<\/h2>/);
    expect(snippet).toMatch(/\.analyzer__frame \{ min-height: 190px; \}/);
    expect(snippet).toMatch(/max-width: 519px\) \{ \.analyzer__frame \{ min-height: 285px; \}/);
  });

  it("loads the script deferred, and offers a plain link when JavaScript is off", () => {
    expect(snippet).toMatch(/<script src="[^"]+\/embed\.js" defer /);
    expect(snippet).toMatch(/<noscript><a href="[^"]+">Analyze My Website<\/a><\/noscript>/);
  });
});
