import { ROLES, type Role } from "../db/schema";

/**
 * What each role may do. One table, read by every studio page and action, so a role's power is never a
 * scattered if-statement. Roles are ordered: a role may do whatever the roles below it may.
 *
 * Nothing here contacts anyone. Approving a report or a lead is a record that a person decided; sending is
 * always a separate, human act outside this product.
 */
export const ACTIONS = {
  "studio.view": "viewer",
  "report.view": "viewer",
  "report.view_internal": "sales",
  "report.share": "sales",
  "report.approve": "analyst",
  "report.publish": "analyst",
  "report.retire": "admin",
  "lead.view": "viewer",
  "lead.import": "sales",
  "lead.decide": "sales",
  "lead.note": "sales",
  "lead.suppress": "sales",
  "lead.export": "sales",
  "usage.view": "analyst",
  "settings.change": "admin",
  "audit.view": "admin",
  "staff.manage": "owner",
} as const satisfies Record<string, Role>;

export type Action = keyof typeof ACTIONS;

const RANK: Record<Role, number> = Object.fromEntries(ROLES.map((r, i) => [r, i])) as Record<Role, number>;

export const isRole = (value: unknown): value is Role => typeof value === "string" && (ROLES as readonly string[]).includes(value);
export const atLeast = (role: Role, minimum: Role) => RANK[role] >= RANK[minimum];
export const can = (role: Role, action: Action) => atLeast(role, ACTIONS[action]);
/** The lowest role that may take the action, for messages. */
export const roleNeeded = (action: Action): Role => ACTIONS[action];
