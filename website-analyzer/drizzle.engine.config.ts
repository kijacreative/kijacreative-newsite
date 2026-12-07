import { defineConfig } from "drizzle-kit";

// Engine migrations. Generate with `npm run db:engine:generate`, then `npm run db:engine:embed`.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/engine/db/schema.ts",
  out: "./drizzle-engine",
  dbCredentials: { url: process.env.DATABASE_URL ?? "postgres://localhost:5432/kija_growth_intelligence" },
});
