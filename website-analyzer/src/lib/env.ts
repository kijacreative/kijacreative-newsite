import "server-only";
import { z } from "zod";

/**
 * The environment variables the shared database connection reads. Everything else the app reads is read where it is
 * used (providers, budgets, the studio), each with its own default, and documented in docs/environment-variables.md.
 * Secrets are never exported to client code: this module is marked server-only.
 */
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().optional(),
});

function blankToUndefined(raw: NodeJS.ProcessEnv) {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(raw)) out[k] = v === "" ? undefined : v;
  return out;
}

export const env = schema.parse(blankToUndefined(process.env));
