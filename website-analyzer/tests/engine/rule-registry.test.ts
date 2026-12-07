import { describe, expect, it } from "vitest";
import { ALL_RULES, RULE_INDEX } from "@/engine/rules";
import { INDUSTRY_PROFILES } from "@/engine/industry/profiles";
import { CATEGORY_IDS } from "@/engine/scoring/types";
import { validateProfile, validateRegistry } from "@/engine/scoring/engine";

describe("assembled rule registry", () => {
  it("is valid: unique ids, no double counted signals, methodology and source on every rule", () => {
    expect(() => validateRegistry(ALL_RULES)).not.toThrow();
    expect(RULE_INDEX.size).toBe(ALL_RULES.length);
  });

  it("covers all seven scored categories and every rule id is prefixed with its category", () => {
    for (const c of CATEGORY_IDS) expect(ALL_RULES.some((r) => r.category === c), c).toBe(true);
    for (const r of ALL_RULES) expect(r.id.startsWith(`${r.category}.`), r.id).toBe(true);
  });

  it("every profile is valid against the registry and weights sum to 100", () => {
    for (const p of Object.values(INDUSTRY_PROFILES)) {
      expect(() => validateProfile(p, ALL_RULES), p.id).not.toThrow();
      expect(Object.values(p.categoryWeights).reduce((a, b) => a + b, 0), p.id).toBe(100);
    }
    expect(Object.keys(INDUSTRY_PROFILES)).toHaveLength(13);
  });

  it("every rule states what it needs, how it is measured and where the evidence comes from", () => {
    for (const r of ALL_RULES) {
      expect(r.methodology.trim().length, r.id).toBeGreaterThan(20);
      expect(r.source.trim().length, r.id).toBeGreaterThan(2);
      expect(r.title.trim().length, r.id).toBeGreaterThan(3);
      expect(r.weight, r.id).toBeGreaterThan(0);
    }
  });

  it("keeps the three score groups separate: readiness, visibility and commercial all exist", () => {
    for (const g of ["readiness", "visibility", "commercial"] as const) expect(ALL_RULES.some((r) => r.group === g), g).toBe(true);
  });
});
