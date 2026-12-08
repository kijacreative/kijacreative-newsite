import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Db } from "@/lib/db";
import { applyEngineMigrations } from "@/engine/db/migrate";
import { newId } from "@/engine/core/ids";
import { organizations, websites } from "@/engine/db/schema";
import type { JobPlan, StepSpec } from "@/engine/jobs/types";

export async function memoryDb(): Promise<{ db: Db; close: () => Promise<void> }> {
  const client = new PGlite();
  const db = drizzle(client) as unknown as Db;
  await applyEngineMigrations(db);
  return { db, close: () => client.close() };
}

export async function seedOrg(db: Db) {
  const e = db as unknown as ReturnType<typeof drizzle>;
  const organizationId = newId("organization");
  await e.insert(organizations).values({ id: organizationId, name: "T", slug: `t-${organizationId}` });
  const websiteId = newId("website");
  await e.insert(websites).values({ id: websiteId, organizationId, url: "https://example.test", host: `h-${websiteId}.test`, domain: "example.test" });
  return { organizationId, websiteId };
}

export const step = (key: string, over: Partial<StepSpec> = {}): StepSpec => ({ key, label: key, siteKey: "subject", weight: 1, dependsOn: [], ...over });
export const planOf = (...steps: StepSpec[]): JobPlan => ({ level: "quick", steps, estimatedUsd: 0 });
