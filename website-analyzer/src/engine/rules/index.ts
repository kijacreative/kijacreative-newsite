import type { RuleDef } from "../scoring/types";
import { validateProfile, validateRegistry } from "../scoring/engine";
import { INDUSTRY_PROFILES } from "../industry/profiles";
import { AEO_RULES } from "./aeo";
import { AUTHORITY_RULES } from "./authority";
import { CONVERSION_RULES } from "./conversion";
import { DESIGN_RULES } from "./design";
import { GEO_RULES } from "./geo";
import { SEO_RULES } from "./seo";
import { TECHNICAL_RULES } from "./technical";

/**
 * The complete, versioned rule registry for the KIJA Digital Growth Score. Validated once at load: duplicate ids,
 * a signal counted in two categories, missing methodology or source, and profiles that reference unknown rules all
 * fail loudly here rather than corrupting a score later.
 */
export const ALL_RULES: RuleDef[] = [...SEO_RULES, ...TECHNICAL_RULES, ...AEO_RULES, ...GEO_RULES, ...DESIGN_RULES, ...CONVERSION_RULES, ...AUTHORITY_RULES];

validateRegistry(ALL_RULES);
for (const profile of Object.values(INDUSTRY_PROFILES)) validateProfile(profile, ALL_RULES);

export const RULE_INDEX: ReadonlyMap<string, RuleDef> = new Map(ALL_RULES.map((r) => [r.id, r]));

export { AEO_RULES, AUTHORITY_RULES, CONVERSION_RULES, DESIGN_RULES, GEO_RULES, SEO_RULES, TECHNICAL_RULES };
