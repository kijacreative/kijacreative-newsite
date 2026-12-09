/**
 * Writes the documents that are generated from the code, so they cannot drift from it:
 *
 *   npx tsx scripts/generate-docs.ts          (rewrite docs/database-schema.md and docs/scoring-rules.md)
 *
 * tests/engine/docs-generated.test.ts fails when the committed files differ from what this produces.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { is } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "../src/engine/db/schema";
import { ALL_RULES } from "../src/engine/rules";
import { INDUSTRY_PROFILES } from "../src/engine/industry/profiles";
import { BASE_WEIGHTS, METHODOLOGY } from "../src/engine/scoring/methodology";
import { CATEGORY_IDS } from "../src/engine/scoring/types";

/** One line on what each table is for. A new table without a line fails the docs test. */
export const TABLE_PURPOSE: Record<string, string> = {
  gi_organizations: "Tenants. One for Kija staff, one (`kija-public`) that owns self-serve scans from the website.",
  gi_users: "Staff accounts with a role (viewer, sales, analyst, creative_director, admin, owner).",
  gi_sessions: "Staff login sessions: expiry and a salted hash of the network address.",
  gi_settings: "Per organization: daily and per-scan budget caps and kill switches (read by the budget gate). The columns for concurrency, per-address scan limits, retention and embed origins are reserved: nothing reads them yet (the limits are constants in `src/engine/scan/service.ts`, retention is `PUBLIC_RETENTION_DAYS`, embedding is the `EMBED_ALLOWED_ORIGINS` variable).",
  gi_rate_limits: "Fixed-window counters behind the public scan limits.",
  gi_audit_log: "Append-only, hash-chained record of staff and system actions (who, what, when). Each row holds a hash of the previous one, so editing or deleting a past row is detectable. Secret-looking keys are redacted before writing.",
  gi_methodologies: "Published methodology versions.",
  gi_scoring_rules: "The rule registry as it stood for each methodology version, so an old report can be explained.",
  gi_industry_profiles: "Versioned industry weight profiles.",
  gi_businesses: "A business: name, industry, business model, market.",
  gi_websites: "A website that belongs to a business, with its role (subject, competitor, own site).",
  gi_prospects: "A lead: stable lead key, owner, review status, gap metric, consent and suppression flags.",
  gi_prospect_events: "History of a lead: status changes, assignments, notes.",
  gi_import_batches: "One row per imported lead file: counts of rows, created, duplicates and errors.",
  gi_suppressions: "Suppressed emails, domains and phones, stored only as salted hashes.",
  gi_campaigns: "Campaigns with a key, attribution and the one approved CRM workflow they may enrol leads in.",
  gi_audit_jobs: "A durable job: level (quick, competitive, growth), status, budget, who asked, and the public result token hash.",
  gi_job_steps: "The steps of a job. Claimed with a lease, so a crashed worker's step is picked up again.",
  gi_audit_snapshots: "A frozen set of measurements for one site at one time. Reports are built from snapshots.",
  gi_crawled_pages: "Pages read by the crawler: status, type, sizes, timing. No full page bodies are kept.",
  gi_evidence_records: "Typed evidence (page facts, lab and field performance, structured data, links) with provenance.",
  gi_screenshots: "Screenshot records: device, page, storage key, capture conditions.",
  gi_search_queries: "Search queries sampled for a snapshot, with their intent and purpose.",
  gi_search_results: "What a search provider returned for a query, with the time it was fetched.",
  gi_ai_visibility_tests: "AI answer observations: platform, mode (consumer observed or API simulated), prompt, answer, citations, time.",
  gi_design_assessments: "Visual and brand rubric assessments, including a creative director's override and who made it.",
  gi_scoring_results: "One row per rule per snapshot: status, score, measured value, confidence, evidence ids.",
  gi_competitors: "Peers chosen for a job: class (direct, search, aspirational), relevance score and the reasons.",
  gi_comparisons: "Stored comparisons, including before and after against a labelled prototype.",
  gi_opportunities: "Opportunities derived from scored checks, with their working.",
  gi_recommendations: "What is wrong, why it matters, what to do, and how to confirm it.",
  gi_roadmap_items: "Roadmap entries and their progress.",
  gi_simulations: "Revenue simulator runs: the inputs with their origin, and the outputs.",
  gi_service_packages: "Kija packages. Internal pricing is kept apart from the public description.",
  gi_reports: "Stored reports. The public document never contains internal notes; those live in their own column.",
  gi_report_shares: "Share links: only a hash of the token, expiry, revocation, optional view limit and view count.",
  gi_monitors: "Recurring re-measurement definitions: cadence, level, budget cap.",
  gi_usage_logs: "Every provider call with units and cost, marked estimated or actual.",
  gi_crm_integrations: "CRM connections: provider, enabled flag, a reference to the secret (never the secret).",
  gi_crm_sync_log: "Every CRM push with its idempotency key and outcome.",
  gi_webhook_events: "Inbound webhook events: signature result, payload hash, processing status.",
};

const GENERATED = "<!-- Generated by scripts/generate-docs.ts. Do not edit by hand. -->";

export function renderDatabaseSchema(): string {
  // The schema module also exports constant lists (roles, statuses), so keep only the tables.
  const tables = (Object.values(schema).filter((v) => is(v, PgTable)) as unknown as PgTable[])
    .map((t) => getTableConfig(t))
    .sort((a, b) => a.name.localeCompare(b.name));

  const out: string[] = [GENERATED, "", "# Database schema", ""];
  out.push(
    "PostgreSQL through Drizzle ORM. Every table of the Signal Test product starts with `gi_` so it can share a database with other tools without collision.",
    "Without `DATABASE_URL` the app uses an embedded PGlite database, which is for development and tests only.",
    "",
    "- Source of truth: `src/engine/db/schema.ts`.",
    "- Migrations: `drizzle-engine/*.sql`, generated with `npm run db:engine:generate` and embedded into `src/engine/db/migrations.generated.ts`. They are applied once per process, each in a transaction, by `getEngineDb()`.",
    "- Every row belongs to an `organization_id`, and every query in the engine filters by it.",
    `- ${tables.length} tables.`,
    "",
    "## Tables",
    "",
    "| Table | Purpose |",
    "| --- | --- |",
    ...tables.map((t) => `| \`${t.name}\` | ${TABLE_PURPOSE[t.name] ?? "(undocumented)"} |`),
    "",
  );

  for (const t of tables) {
    out.push(`## ${t.name}`, "", TABLE_PURPOSE[t.name] ?? "", "", "| Column | Type | Notes |", "| --- | --- | --- |");
    for (const c of t.columns) {
      const notes = [c.primary ? "primary key" : "", c.notNull && !c.primary ? "required" : "", c.hasDefault ? "has default" : ""].filter(Boolean).join(", ");
      out.push(`| \`${c.name}\` | ${c.getSQLType()} | ${notes} |`);
    }
    const refs = t.foreignKeys.map((fk) => {
      const r = fk.reference();
      return `\`${r.columns.map((c) => c.name).join(", ")}\` references \`${getTableConfig(r.foreignTable as PgTable).name}\`(\`${r.foreignColumns.map((c) => c.name).join(", ")}\`)`;
    });
    if (refs.length) out.push("", `References: ${refs.join("; ")}.`);
    const idx = t.indexes.map((i) => `\`${i.config.name}\`${i.config.unique ? " (unique)" : ""}`);
    if (idx.length) out.push("", `Indexes: ${idx.join(", ")}.`);
    out.push("");
  }
  return out.join("\n");
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();

export function renderScoringRules(): string {
  const out: string[] = [GENERATED, "", "# Scoring rules", ""];
  out.push(
    `Methodology \`${METHODOLOGY.version}\`. ${ALL_RULES.length} rules in ${CATEGORY_IDS.length} categories. The same list is published, with the full method text for each rule, on the public \`/methodology\` page.`,
    "",
    "`Weight` is the rule's share inside its category. `Needs` is the evidence the rule reads; when it is missing the rule is reported as unavailable, never as zero.",
    "",
    "## Category weights",
    "",
    "| Category | Base weight | Rules |",
    "| --- | --- | --- |",
    ...CATEGORY_IDS.map((c) => `| ${METHODOLOGY.categoryLabels[c]} (\`${c}\`) | ${BASE_WEIGHTS[c]} | ${ALL_RULES.filter((r) => r.category === c).length} |`),
    "",
    "## Industry profiles",
    "",
    "Each profile moves the category weights and sums to 100. Rule-level adjustments, each with a stated reason, are in `src/engine/industry/tuning.ts`.",
    "",
    `| Profile | ${CATEGORY_IDS.join(" | ")} |`,
    `| --- | ${CATEGORY_IDS.map(() => "---").join(" | ")} |`,
    ...Object.values(INDUSTRY_PROFILES).map((p) => `| ${p.label} | ${CATEGORY_IDS.map((c) => p.categoryWeights[c]).join(" | ")} |`),
    "",
  );
  for (const c of CATEGORY_IDS) {
    out.push(`## ${METHODOLOGY.categoryLabels[c]} (\`${c}\`)`, "", "| Rule | Check | Weight | Impact | Needs | Source |", "| --- | --- | --- | --- | --- | --- |");
    for (const r of ALL_RULES.filter((x) => x.category === c)) {
      out.push(`| \`${r.id}\` | ${cell(r.title)} | ${r.weight} | ${r.impact} | ${cell(r.needs.join(", "))} | ${cell(r.source)} |`);
    }
    out.push("");
  }
  return out.join("\n");
}

export const GENERATED_DOCS = [
  { path: "docs/database-schema.md", render: renderDatabaseSchema },
  { path: "docs/scoring-rules.md", render: renderScoringRules },
] as const;

if (process.argv[1] && /generate-docs\.ts$/.test(process.argv[1])) {
  for (const d of GENERATED_DOCS) {
    writeFileSync(join(__dirname, "..", d.path), d.render());
    console.log("wrote", d.path);
  }
}
