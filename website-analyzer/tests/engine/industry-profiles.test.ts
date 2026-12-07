import { describe, expect, it } from "vitest";
import type { IndustryId } from "@/engine/core/evidence-kinds";
import { INDUSTRY_IDS, INDUSTRY_PROFILES, profileFor } from "@/engine/industry/profiles";
import { AEO_RULES } from "@/engine/rules/aeo";
import { CONVERSION_RULES } from "@/engine/rules/conversion";
import { DESIGN_RULES } from "@/engine/rules/design";
import { GEO_RULES } from "@/engine/rules/geo";
import { validateProfile } from "@/engine/scoring/engine";
import { BASE_WEIGHTS } from "@/engine/scoring/methodology";
import { CATEGORY_IDS } from "@/engine/scoring/types";
import { collectStrings, DASH_PATTERN } from "./fixtures/rule-helpers-b";

const EXPECTED: IndustryId[] = [
  "restaurants_hospitality",
  "ecommerce_apparel",
  "fitness_wellness",
  "professional_services",
  "home_services",
  "automotive",
  "medical_dental",
  "retail",
  "manufacturing",
  "nonprofit",
  "personal_brand",
  "b2b",
  "general",
];
const RULES = [...AEO_RULES, ...GEO_RULES, ...DESIGN_RULES, ...CONVERSION_RULES];
const profiles = Object.values(INDUSTRY_PROFILES);

describe("industry profiles", () => {
  it("defines all twelve industries plus general, keyed by their own id", () => {
    expect(Object.keys(INDUSTRY_PROFILES).sort()).toEqual([...EXPECTED].sort());
    expect(INDUSTRY_IDS.sort()).toEqual([...EXPECTED].sort());
    for (const [key, p] of Object.entries(INDUSTRY_PROFILES)) expect(p.id).toBe(key);
  });

  it.each(profiles)("$id: weights sum to exactly 100 and cover every category", (p) => {
    expect(Object.keys(p.categoryWeights).sort()).toEqual([...CATEGORY_IDS].sort());
    expect(CATEGORY_IDS.reduce((s, c) => s + p.categoryWeights[c], 0)).toBe(100);
  });

  it.each(profiles)("$id: every weight is a whole number from 5 to 30", (p) => {
    for (const c of CATEGORY_IDS) {
      const w = p.categoryWeights[c];
      expect(Number.isInteger(w), `${p.id}.${c}`).toBe(true);
      expect(w, `${p.id}.${c}`).toBeGreaterThanOrEqual(5);
      expect(w, `${p.id}.${c}`).toBeLessThanOrEqual(30);
    }
  });

  it.each(profiles)("$id: has a version, a label, a written rationale and no dashes", (p) => {
    expect(p.version).toBe("1.0.0");
    expect(p.label.trim().length).toBeGreaterThan(2);
    expect(p.rationale.trim().length).toBeGreaterThan(60);
    for (const s of collectStrings(p)) expect(DASH_PATTERN.test(s), `${p.id}: ${s.slice(0, 60)}`).toBe(false);
  });

  it.each(profiles)("$id: leaves rule multipliers and disabled rules empty for the lead to fill in", (p) => {
    expect(p.ruleWeightMultipliers ?? {}).toEqual({});
    expect(p.disabledRules ?? {}).toEqual({});
  });

  it.each(profiles)("$id: validates against all four rule sets", (p) => {
    expect(() => validateProfile(p, RULES)).not.toThrow();
  });

  it("general equals the base methodology weights", () => {
    expect(INDUSTRY_PROFILES.general.categoryWeights).toEqual(BASE_WEIGHTS);
    expect(INDUSTRY_PROFILES.general.categoryWeights).not.toBe(BASE_WEIGHTS);
  });

  it("gives every industry a different weighting from general, except general itself", () => {
    for (const p of profiles.filter((x) => x.id !== "general")) expect(p.categoryWeights, p.id).not.toEqual(BASE_WEIGHTS);
  });

  describe("shifts follow the written reasons", () => {
    const w = (id: IndustryId) => INDUSTRY_PROFILES[id].categoryWeights;
    it("ecommerce apparel raises design and conversion", () => {
      expect(w("ecommerce_apparel").design).toBeGreaterThan(BASE_WEIGHTS.design);
      expect(w("ecommerce_apparel").conversion).toBeGreaterThan(BASE_WEIGHTS.conversion);
    });
    it("home services raises local search and authority", () => {
      expect(w("home_services").seo).toBeGreaterThan(BASE_WEIGHTS.seo);
      expect(w("home_services").authority).toBeGreaterThan(BASE_WEIGHTS.authority);
    });
    it("b2b raises answer readiness and authority", () => {
      expect(w("b2b").aeo).toBeGreaterThan(BASE_WEIGHTS.aeo);
      expect(w("b2b").authority).toBeGreaterThan(BASE_WEIGHTS.authority);
    });
    it("nonprofit raises design and authority", () => {
      expect(w("nonprofit").design).toBeGreaterThan(BASE_WEIGHTS.design);
      expect(w("nonprofit").authority).toBeGreaterThan(BASE_WEIGHTS.authority);
    });
    it("medical and dental raises authority and technical health", () => {
      expect(w("medical_dental").authority).toBeGreaterThan(BASE_WEIGHTS.authority);
      expect(w("medical_dental").technical).toBeGreaterThan(BASE_WEIGHTS.technical);
    });
    it("restaurants raise local search and conversion", () => {
      expect(w("restaurants_hospitality").seo).toBeGreaterThan(BASE_WEIGHTS.seo);
      expect(w("restaurants_hospitality").conversion).toBeGreaterThan(BASE_WEIGHTS.conversion);
    });
  });

  describe("profileFor", () => {
    it("returns the profile for a known industry", () => {
      for (const id of EXPECTED) expect(profileFor(id)).toBe(INDUSTRY_PROFILES[id]);
    });
    it("falls back to general for anything unknown", () => {
      expect(profileFor("underwater_basketry")).toBe(INDUSTRY_PROFILES.general);
      expect(profileFor("")).toBe(INDUSTRY_PROFILES.general);
      expect(profileFor(undefined)).toBe(INDUSTRY_PROFILES.general);
      expect(profileFor(null)).toBe(INDUSTRY_PROFILES.general);
    });
    it("does not resolve inherited object keys as industries", () => {
      expect(profileFor("toString")).toBe(INDUSTRY_PROFILES.general);
      expect(profileFor("constructor")).toBe(INDUSTRY_PROFILES.general);
      expect(profileFor("__proto__")).toBe(INDUSTRY_PROFILES.general);
    });
  });
});
