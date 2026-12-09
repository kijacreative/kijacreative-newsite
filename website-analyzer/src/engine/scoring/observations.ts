/**
 * Checks that look at the same thing from two categories.
 *
 * A review widget on product pages is evidence for Conversion (does it help a buyer decide) and for Authority
 * (does it show customers vouch for the business). Each rule keeps its own weight in the score, as the
 * methodology defines. But when the report says "it trails on 23 checks", counting one missing review widget as
 * two checks overstates the gap, so anything that tallies checks counts each observation once.
 */

/** Signal families that observe the same thing. The first family in a group is the one the group is named by. */
export const SAME_OBSERVATION: readonly (readonly string[])[] = [
  ["conv:reviews", "auth:reviews"],
  ["conv:checkout-trust", "auth:payment-badges"],
  ["conv:contact-action", "auth:contact"],
];

const HEAD_OF = new Map<string, string>(SAME_OBSERVATION.flatMap((group) => group.map((family) => [family, group[0]] as const)));

/**
 * The observation a rule belongs to. Rules in twinned families share their group's name; any other rule is its own
 * observation, even when it shares a family with a rule that is not its twin.
 */
export const observationOf = (family: string, ruleId: string): string => HEAD_OF.get(family) ?? `rule:${ruleId}`;

/**
 * One row per observation. A row that stands alone is kept as it is; the rows of a twinned observation are reduced
 * to the one with the most weight (the first by rule id on a tie), so the choice does not depend on input order.
 * The original order is preserved.
 */
export function distinctObservations<T extends { observation: string; weight: number; ruleId: string }>(rows: readonly T[]): T[] {
  const best = new Map<string, T>();
  for (const r of rows) {
    const held = best.get(r.observation);
    if (!held || r.weight > held.weight || (r.weight === held.weight && r.ruleId < held.ruleId)) best.set(r.observation, r);
  }
  return rows.filter((r) => best.get(r.observation) === r);
}
