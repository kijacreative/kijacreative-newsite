import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { newId } from "../core/ids";
import { organizations } from "../db/schema";
import { eng } from "../db/util";

/** Self-serve scans belong to one organization, separate from Kija's studio data. */
export const PUBLIC_ORG_SLUG = "kija-public";

export async function ensurePublicOrg(db: Db): Promise<string> {
  const e = eng(db);
  const find = async () => (await e.select({ id: organizations.id }).from(organizations).where(eq(organizations.slug, PUBLIC_ORG_SLUG)).limit(1))[0]?.id;
  const existing = await find();
  if (existing) return existing;
  await e.insert(organizations).values({ id: newId("organization"), name: "Public scans", slug: PUBLIC_ORG_SLUG }).onConflictDoNothing();
  const id = await find();
  if (!id) throw new Error("Could not create the public scan organization.");
  return id;
}

/** The public scan organization's id if it exists. Unlike ensurePublicOrg this never creates it, so a screen can read it. */
export async function findPublicOrg(db: Db): Promise<string | null> {
  const [row] = await eng(db).select({ id: organizations.id }).from(organizations).where(eq(organizations.slug, PUBLIC_ORG_SLUG)).limit(1);
  return row?.id ?? null;
}
