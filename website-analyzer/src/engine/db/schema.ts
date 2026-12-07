/**
 * KIJA Growth Intelligence schema.
 *
 * All tables are prefixed `gi_` so they live beside the legacy analyzer tables in
 * one database without collision. Every tenant-owned row carries organization_id.
 * Children of a job or snapshot cascade on delete so a retention sweep is one
 * DELETE on gi_audit_jobs. Secrets are never stored here: integrations keep only
 * the NAME of the environment variable that holds a credential.
 */
import { sql } from "drizzle-orm";
import { bigserial, boolean, index, integer, jsonb, pgTable, primaryKey, real, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { Provenance, DataMode } from "../core/provenance";
import type { EvidenceKind, IndustryClassification, IndustryId } from "../core/evidence-kinds";
import type { BusinessModel, CategoryId, GroupId, IndustryProfile, RuleResult, SiteScore } from "../scoring/types";

const pk = () => text("id").primaryKey();
const org = () => text("organization_id").notNull();
const tstz = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => tstz("created_at").notNull().defaultNow();
const updatedAt = () => tstz("updated_at").notNull().defaultNow();

export const ROLES = ["viewer", "sales", "analyst", "creative_director", "admin", "owner"] as const;
export type Role = (typeof ROLES)[number];
export const AUDIT_LEVELS = ["quick", "competitive", "growth"] as const;
export type AuditLevel = (typeof AUDIT_LEVELS)[number];
export const JOB_STATUSES = ["queued", "running", "succeeded", "partial", "failed", "cancelled"] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const STEP_STATUSES = ["pending", "leased", "running", "succeeded", "unavailable", "failed", "skipped", "cancelled"] as const;
export type StepStatus = (typeof STEP_STATUSES)[number];

/* ------------------------------ tenancy and access ------------------------------ */

export const organizations = pgTable("gi_organizations", {
  id: pk(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const users = pgTable(
  "gi_users",
  {
    id: pk(),
    organizationId: org().references(() => organizations.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    name: text("name").notNull(),
    role: text("role").$type<Role>().notNull().default("viewer"),
    passwordHash: text("password_hash"),
    disabled: boolean("disabled").notNull().default(false),
    lastLoginAt: tstz("last_login_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("gi_users_org_email").on(t.organizationId, t.email)],
);

export const sessions = pgTable(
  "gi_sessions",
  {
    /** sha256 of the session token. The token itself is only ever in the cookie. */
    id: pk(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    organizationId: org(),
    expiresAt: tstz("expires_at").notNull(),
    ipHash: text("ip_hash"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
  },
  (t) => [index("gi_sessions_user").on(t.userId), index("gi_sessions_exp").on(t.expiresAt)],
);

export const rateLimits = pgTable(
  "gi_rate_limits",
  {
    key: text("key").notNull(),
    windowStart: tstz("window_start").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);

/** Budgets, concurrency and kill switches. One row per organization. */
export const settings = pgTable("gi_settings", {
  organizationId: text("organization_id").primaryKey().references(() => organizations.id, { onDelete: "cascade" }),
  dailyUsdCap: real("daily_usd_cap").notNull().default(0),
  perScanUsdCap: jsonb("per_scan_usd_cap").$type<Record<"quick" | "competitive" | "growth", number>>().notNull().default({ quick: 0, competitive: 0, growth: 0 }),
  maxConcurrentJobs: integer("max_concurrent_jobs").notNull().default(2),
  publicScansPerIpPerDay: integer("public_scans_per_ip_per_day").notNull().default(5),
  publicScansPerDay: integer("public_scans_per_day").notNull().default(200),
  /** Names: global_paid, public_scans, serp, ai_visibility, lighthouse, discovery, crm_push, bulk, monitoring */
  killSwitches: jsonb("kill_switches").$type<Record<string, boolean>>().notNull().default({}),
  retentionDays: jsonb("retention_days").$type<{ publicScans: number; prospects: number; evidence: number; reports: number }>().notNull().default({ publicScans: 30, prospects: 365, evidence: 365, reports: 730 }),
  allowedEmbedOrigins: jsonb("allowed_embed_origins").$type<string[]>().notNull().default([]),
  updatedBy: text("updated_by"),
  updatedAt: updatedAt(),
});

/** Hash-chained: each row stores sha256(prev_hash + canonical payload). Tampering breaks the chain. */
export const auditLog = pgTable(
  "gi_audit_log",
  {
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    organizationId: org(),
    at: tstz("at").notNull().defaultNow(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    prevHash: text("prev_hash").notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [index("gi_audit_log_org_at").on(t.organizationId, t.at)],
);

/* --------------------------------- methodology --------------------------------- */

export const methodologies = pgTable("gi_methodologies", {
  version: text("version").primaryKey(),
  name: text("name").notNull(),
  config: jsonb("config").$type<Record<string, unknown>>().notNull(),
  publishedAt: tstz("published_at").notNull().defaultNow(),
  active: boolean("active").notNull().default(true),
});

/** A frozen copy of each rule as it stood in a methodology version, so old reports stay explainable. */
export const scoringRules = pgTable(
  "gi_scoring_rules",
  {
    methodologyVersion: text("methodology_version").notNull().references(() => methodologies.version, { onDelete: "cascade" }),
    ruleId: text("rule_id").notNull(),
    ruleVersion: integer("rule_version").notNull(),
    category: text("category").$type<CategoryId>().notNull(),
    group: text("group_id").$type<GroupId>().notNull(),
    title: text("title").notNull(),
    weight: real("weight").notNull(),
    signalFamily: text("signal_family").notNull(),
    methodology: text("methodology").notNull(),
    source: text("source").notNull(),
  },
  (t) => [primaryKey({ columns: [t.methodologyVersion, t.ruleId] })],
);

export const industryProfiles = pgTable(
  "gi_industry_profiles",
  {
    id: pk(),
    /** null organization = built-in profile shipped with the engine. */
    organizationId: text("organization_id").references(() => organizations.id, { onDelete: "cascade" }),
    industry: text("industry").$type<IndustryId>().notNull(),
    version: text("version").notNull(),
    definition: jsonb("definition").$type<IndustryProfile>().notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("gi_industry_profiles_uq").on(t.organizationId, t.industry, t.version)],
);

/* --------------------------- businesses, websites, prospects --------------------------- */

export const businesses = pgTable(
  "gi_businesses",
  {
    id: pk(),
    organizationId: org().references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    industry: text("industry").$type<IndustryId>(),
    subcategory: text("subcategory"),
    businessModel: text("business_model").$type<BusinessModel>(),
    geo: jsonb("geo").$type<{ city?: string; region?: string; country?: string }>(),
    /** Google place_id only. Place details are never persisted (Maps Platform terms). */
    placeId: text("place_id"),
    classification: jsonb("classification").$type<IndustryClassification>(),
    operatorCorrected: boolean("operator_corrected").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("gi_businesses_org").on(t.organizationId)],
);

export const websites = pgTable(
  "gi_websites",
  {
    id: pk(),
    organizationId: org().references(() => organizations.id, { onDelete: "cascade" }),
    businessId: text("business_id").references(() => businesses.id, { onDelete: "set null" }),
    /** Normalised origin, https://host. */
    url: text("url").notNull(),
    host: text("host").notNull(),
    /** Registrable domain (public-suffix aware): the dedupe key across hosts. */
    domain: text("domain").notNull(),
    role: text("role").$type<"subject" | "competitor" | "staging" | "client">().notNull().default("subject"),
    platform: text("platform"),
    /** For staging sites. Credentials are NEVER stored: only the name of the env var that holds them. */
    accessMode: text("access_mode").$type<"public" | "protected">().notNull().default("public"),
    accessSecretRef: text("access_secret_ref"),
    stagingOf: text("staging_of"),
    lastAuditedAt: tstz("last_audited_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("gi_websites_org_host").on(t.organizationId, t.host), index("gi_websites_domain").on(t.organizationId, t.domain)],
);

export const importBatches = pgTable("gi_import_batches", {
  id: pk(),
  organizationId: org().references(() => organizations.id, { onDelete: "cascade" }),
  filename: text("filename"),
  format: text("format").$type<"csv" | "json" | "urls" | "discovery">().notNull(),
  rows: integer("rows").notNull().default(0),
  created: integer("created").notNull().default(0),
  duplicates: integer("duplicates").notNull().default(0),
  rejected: integer("rejected").notNull().default(0),
  errors: jsonb("errors").$type<Array<{ row: number; message: string }>>().notNull().default([]),
  createdBy: text("created_by"),
  createdAt: createdAt(),
});

export const PROSPECT_STATUSES = ["new", "reviewing", "approved", "queued", "in_crm", "won", "lost", "suppressed"] as const;
export type ProspectStatus = (typeof PROSPECT_STATUSES)[number];

export const prospects = pgTable(
  "gi_prospects",
  {
    id: pk(),
    organizationId: org().references(() => organizations.id, { onDelete: "cascade" }),
    /** Stable lead id: survives re-imports, safe to hand to the CRM. */
    leadKey: text("lead_key").notNull(),
    businessId: text("business_id").references(() => businesses.id, { onDelete: "set null" }),
    websiteId: text("website_id").references(() => websites.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    websiteUrl: text("website_url"),
    domain: text("domain"),
    industry: text("industry").$type<IndustryId>(),
    city: text("city"),
    region: text("region"),
    country: text("country"),
    phoneDigits: text("phone_digits"),
    source: text("source").$type<"csv" | "json" | "urls" | "manual" | "discovery" | "public_scan" | "lcc">().notNull(),
    importBatchId: text("import_batch_id").references(() => importBatches.id, { onDelete: "set null" }),
    status: text("status").$type<ProspectStatus>().notNull().default("new"),
    assigneeId: text("assignee_id").references(() => users.id, { onDelete: "set null" }),
    tags: text("tags").array().notNull().default(sql`ARRAY[]::text[]`),
    /** Keys used for duplicate detection: name+state, registrable domain, phone digits. */
    dedupeKeys: jsonb("dedupe_keys").$type<{ nameState?: string; domain?: string; phone?: string }>().notNull().default({}),
    duplicateOf: text("duplicate_of"),
    /** Lead metrics, kept apart on purpose: digital weakness is not business attractiveness. */
    growthScore: real("growth_score"),
    attractiveness: real("attractiveness"),
    weakness: real("weakness"),
    gapScore: real("gap_score"),
    gapConfidence: real("gap_confidence"),
    gapDetail: jsonb("gap_detail").$type<Record<string, unknown>>(),
    lastSnapshotId: text("last_snapshot_id"),
    approvedBy: text("approved_by"),
    approvedAt: tstz("approved_at"),
    suppressed: boolean("suppressed").notNull().default(false),
    suppressionReason: text("suppression_reason"),
    /** Opaque id placed in campaign links. Contains no personal data. */
    campaignRef: text("campaign_ref"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("gi_prospects_lead_key").on(t.organizationId, t.leadKey),
    index("gi_prospects_domain").on(t.organizationId, t.domain),
    index("gi_prospects_status").on(t.organizationId, t.status),
    index("gi_prospects_gap").on(t.organizationId, t.gapScore),
  ],
);

export const prospectEvents = pgTable(
  "gi_prospect_events",
  {
    id: pk(),
    organizationId: org(),
    prospectId: text("prospect_id").notNull().references(() => prospects.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    actor: text("actor").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    at: tstz("at").notNull().defaultNow(),
  },
  (t) => [index("gi_prospect_events_p").on(t.prospectId, t.at)],
);

/** Opt-out and suppression. Only hashes are stored. Checked before any export or CRM push. */
export const suppressions = pgTable(
  "gi_suppressions",
  {
    organizationId: org(),
    kind: text("kind").$type<"email_hash" | "domain" | "phone_hash">().notNull(),
    valueHash: text("value_hash").notNull(),
    reason: text("reason").notNull(),
    source: text("source").notNull(),
    at: tstz("at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.kind, t.valueHash] })],
);

/* ------------------------------ jobs, steps, snapshots ------------------------------ */

export const campaigns = pgTable(
  "gi_campaigns",
  {
    id: pk(),
    organizationId: org().references(() => organizations.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    status: text("status").$type<"draft" | "active" | "paused" | "ended">().notNull().default("draft"),
    attribution: jsonb("attribution").$type<{ utmSource?: string; utmMedium?: string; utmCampaign?: string }>().notNull().default({}),
    /** Reference to an approved CRM workflow. Enrolment requires it and explicit human approval. */
    crmWorkflowRef: text("crm_workflow_ref"),
    createdBy: text("created_by"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("gi_campaigns_key").on(t.organizationId, t.key)],
);

export const auditJobs = pgTable(
  "gi_audit_jobs",
  {
    id: pk(),
    organizationId: org().references(() => organizations.id, { onDelete: "cascade" }),
    websiteId: text("website_id").notNull().references(() => websites.id, { onDelete: "cascade" }),
    prospectId: text("prospect_id").references(() => prospects.id, { onDelete: "set null" }),
    campaignId: text("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    monitorId: text("monitor_id"),
    level: text("level").$type<AuditLevel>().notNull(),
    status: text("status").$type<JobStatus>().notNull().default("queued"),
    origin: text("origin").$type<"public" | "studio" | "api" | "batch" | "monitor" | "embed">().notNull(),
    requestedBy: text("requested_by").notNull(),
    params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
    budgetUsdCap: real("budget_usd_cap").notNull().default(0),
    spentUsd: real("spent_usd").notNull().default(0),
    idempotencyKey: text("idempotency_key"),
    /** Salted hash only. Never the raw address. */
    requesterIpHash: text("requester_ip_hash"),
    cachedFromJobId: text("cached_from_job_id"),
    /** sha256 of the visitor's scan token. The token is the visitor's only key to the result and is never stored. */
    publicTokenHash: text("public_token_hash").unique(),
    /** The report this job produced, once it has. */
    resultReportId: text("result_report_id"),
    error: text("error"),
    createdAt: createdAt(),
    startedAt: tstz("started_at"),
    finishedAt: tstz("finished_at"),
  },
  (t) => [
    index("gi_jobs_status").on(t.status, t.createdAt),
    index("gi_jobs_website").on(t.websiteId, t.createdAt),
    uniqueIndex("gi_jobs_idem").on(t.organizationId, t.idempotencyKey),
  ],
);

/** Progress is derived from completed steps: nothing here is a fake indicator. */
export const jobSteps = pgTable(
  "gi_job_steps",
  {
    id: pk(),
    jobId: text("job_id").notNull().references(() => auditJobs.id, { onDelete: "cascade" }),
    organizationId: org(),
    /** Stable step key, e.g. "crawl:subject", "lighthouse:mobile:subject", "serp:q3". */
    key: text("key").notNull(),
    label: text("label").notNull(),
    siteKey: text("site_key").notNull().default("subject"),
    provider: text("provider"),
    /** Relative share of the job's progress bar. */
    weight: real("weight").notNull().default(1),
    status: text("status").$type<StepStatus>().notNull().default("pending"),
    attempt: integer("attempt").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(2),
    dependsOn: text("depends_on").array().notNull().default(sql`ARRAY[]::text[]`),
    runAfter: tstz("run_after").notNull().defaultNow(),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: tstz("lease_expires_at"),
    startedAt: tstz("started_at"),
    finishedAt: tstz("finished_at"),
    costUsd: real("cost_usd").notNull().default(0),
    /** Why a step is unavailable or failed, in words a customer can read. */
    message: text("message"),
    params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [uniqueIndex("gi_steps_job_key").on(t.jobId, t.key), index("gi_steps_claim").on(t.status, t.runAfter)],
);

export const auditSnapshots = pgTable(
  "gi_audit_snapshots",
  {
    id: pk(),
    organizationId: org().references(() => organizations.id, { onDelete: "cascade" }),
    jobId: text("job_id").notNull().references(() => auditJobs.id, { onDelete: "cascade" }),
    websiteId: text("website_id").notNull().references(() => websites.id, { onDelete: "cascade" }),
    /** "subject", or the competitor id when this snapshot measures a peer. */
    siteKey: text("site_key").notNull(),
    kind: text("kind").$type<"subject" | "competitor" | "staging">().notNull(),
    level: text("level").$type<AuditLevel>().notNull(),
    methodologyVersion: text("methodology_version").notNull(),
    profileId: text("profile_id").$type<IndustryId>(),
    profileVersion: text("profile_version"),
    score: jsonb("score").$type<SiteScore>(),
    overall: integer("overall"),
    band: text("band"),
    coverage: real("coverage"),
    confidence: real("confidence"),
    isLive: boolean("is_live").notNull().default(true),
    dataModes: text("data_modes").array().$type<DataMode[]>().notNull().default(sql`ARRAY[]::text[]`),
    startedAt: tstz("started_at").notNull().defaultNow(),
    finishedAt: tstz("finished_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("gi_snapshots_job_site").on(t.jobId, t.siteKey), index("gi_snapshots_website").on(t.websiteId, t.createdAt)],
);

export const crawledPages = pgTable(
  "gi_crawled_pages",
  {
    id: pk(),
    organizationId: org(),
    snapshotId: text("snapshot_id").notNull().references(() => auditSnapshots.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    finalUrl: text("final_url"),
    status: integer("status"),
    pageType: text("page_type"),
    bytes: integer("bytes"),
    contentHash: text("content_hash"),
    depth: integer("depth").notNull().default(0),
    fetchedAt: tstz("fetched_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("gi_pages_snap_url").on(t.snapshotId, t.url)],
);

export const evidenceRecords = pgTable(
  "gi_evidence_records",
  {
    id: pk(),
    organizationId: org(),
    snapshotId: text("snapshot_id").notNull().references(() => auditSnapshots.id, { onDelete: "cascade" }),
    siteKey: text("site_key").notNull(),
    kind: text("kind").$type<EvidenceKind>().notNull(),
    url: text("url"),
    payload: jsonb("payload").$type<unknown>().notNull(),
    provenance: jsonb("provenance").$type<Provenance>().notNull(),
    /** Denormalised so reports can filter demo and manual data without parsing json. */
    mode: text("mode").$type<DataMode>().notNull(),
    provider: text("provider").notNull(),
    collectedAt: tstz("collected_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("gi_evidence_snap_kind").on(t.snapshotId, t.siteKey, t.kind)],
);

export const scoringResults = pgTable(
  "gi_scoring_results",
  {
    id: pk(),
    organizationId: org(),
    snapshotId: text("snapshot_id").notNull().references(() => auditSnapshots.id, { onDelete: "cascade" }),
    ruleId: text("rule_id").notNull(),
    ruleVersion: integer("rule_version").notNull(),
    category: text("category").$type<CategoryId>().notNull(),
    group: text("group_id").$type<GroupId>().notNull(),
    status: text("status").$type<RuleResult["status"]>().notNull(),
    score: real("score"),
    weight: real("weight").notNull(),
    severity: text("severity").$type<RuleResult["severity"]>().notNull(),
    /** The whole RuleResult, including evidence ids, affected URLs, methodology text and timestamp. */
    result: jsonb("result").$type<RuleResult>().notNull(),
    scoredAt: tstz("scored_at").notNull(),
  },
  (t) => [uniqueIndex("gi_results_snap_rule").on(t.snapshotId, t.ruleId)],
);

/* ---------------------------------- competitors ---------------------------------- */

export const competitors = pgTable(
  "gi_competitors",
  {
    id: pk(),
    organizationId: org().references(() => organizations.id, { onDelete: "cascade" }),
    jobId: text("job_id").references(() => auditJobs.id, { onDelete: "cascade" }),
    subjectWebsiteId: text("subject_website_id").notNull().references(() => websites.id, { onDelete: "cascade" }),
    competitorWebsiteId: text("competitor_website_id").notNull().references(() => websites.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    class: text("class").$type<"direct" | "search" | "aspirational">().notNull(),
    relevanceScore: real("relevance_score").notNull(),
    /** product 30, geography 20, business model 20, customer and pricing 15, search intent 15 (adjustable). */
    relevanceBreakdown: jsonb("relevance_breakdown").$type<Record<string, { weight: number; score: number; note: string }>>().notNull(),
    /** Plain-language reason this business was chosen. Every selection is explained. */
    rationale: text("rationale").notNull(),
    sources: jsonb("sources").$type<Array<{ url: string; title?: string; retrievedAt: string; kind: string }>>().notNull().default([]),
    origin: text("origin").$type<"auto" | "operator" | "analyst">().notNull(),
    status: text("status").$type<"suggested" | "accepted" | "removed" | "replaced">().notNull().default("suggested"),
    replacedBy: text("replaced_by"),
    strongestComparable: boolean("strongest_comparable").notNull().default(false),
    decidedBy: text("decided_by"),
    decidedAt: tstz("decided_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("gi_competitors_pair").on(t.subjectWebsiteId, t.competitorWebsiteId, t.jobId)],
);

/* ------------------------------ search and AI observations ------------------------------ */

export const searchQueries = pgTable(
  "gi_search_queries",
  {
    id: pk(),
    organizationId: org(),
    snapshotId: text("snapshot_id").notNull().references(() => auditSnapshots.id, { onDelete: "cascade" }),
    query: text("query").notNull(),
    intent: text("intent"),
    purpose: text("purpose"),
    location: text("location").notNull(),
    language: text("language").notNull().default("en"),
    device: text("device").$type<"mobile" | "desktop">().notNull(),
    engine: text("engine").notNull().default("google"),
    depth: integer("depth").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("gi_queries_snap").on(t.snapshotId)],
);

export const searchResults = pgTable(
  "gi_search_results",
  {
    id: pk(),
    organizationId: org(),
    snapshotId: text("snapshot_id").notNull().references(() => auditSnapshots.id, { onDelete: "cascade" }),
    queryId: text("query_id").notNull().references(() => searchQueries.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    fetchedAt: tstz("fetched_at").notNull(),
    items: jsonb("items").$type<unknown[]>().notNull(),
    features: jsonb("features").$type<string[]>().notNull().default([]),
    subjectRank: integer("subject_rank"),
    evidenceId: text("evidence_id"),
    costUsd: real("cost_usd").notNull().default(0),
  },
  (t) => [index("gi_serp_query").on(t.queryId)],
);

export const aiVisibilityTests = pgTable(
  "gi_ai_visibility_tests",
  {
    id: pk(),
    organizationId: org(),
    snapshotId: text("snapshot_id").notNull().references(() => auditSnapshots.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(),
    /** api_simulated, consumer_observed, web_search_analyst or manual_import. Never blurred. */
    mode: text("mode").notNull(),
    provider: text("provider").notNull(),
    model: text("model"),
    prompt: text("prompt").notNull(),
    promptIntent: text("prompt_intent").notNull(),
    geo: text("geo"),
    repeatIndex: integer("repeat_index").notNull().default(0),
    answerText: text("answer_text").notNull(),
    citations: jsonb("citations").$type<Array<{ url: string; domain: string; title?: string }>>().notNull().default([]),
    mentions: jsonb("mentions").$type<unknown[]>().notNull().default([]),
    costUsd: real("cost_usd").notNull().default(0),
    evidenceId: text("evidence_id"),
    testedAt: tstz("tested_at").notNull(),
  },
  (t) => [index("gi_ai_snap").on(t.snapshotId, t.platform)],
);

/* ------------------------------------ visual ------------------------------------ */

export const screenshots = pgTable(
  "gi_screenshots",
  {
    id: pk(),
    organizationId: org(),
    snapshotId: text("snapshot_id").notNull().references(() => auditSnapshots.id, { onDelete: "cascade" }),
    siteKey: text("site_key").notNull(),
    device: text("device").$type<"mobile" | "desktop">().notNull(),
    url: text("url").notNull(),
    storageKey: text("storage_key").notNull(),
    sha256: text("sha256").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    bytes: integer("bytes").notNull(),
    capturedAt: tstz("captured_at").notNull(),
  },
  (t) => [index("gi_shots_snap").on(t.snapshotId, t.siteKey)],
);

export const designAssessments = pgTable(
  "gi_design_assessments",
  {
    id: pk(),
    organizationId: org(),
    snapshotId: text("snapshot_id").notNull().references(() => auditSnapshots.id, { onDelete: "cascade" }),
    siteKey: text("site_key").notNull(),
    rubricVersion: text("rubric_version").notNull(),
    device: text("device").notNull(),
    url: text("url").notNull(),
    criteria: jsonb("criteria").$type<unknown[]>().notNull(),
    /** Every override by a creative director is appended here with who, when and why. */
    audit: jsonb("audit").$type<unknown[]>().notNull().default([]),
    reviewed: boolean("reviewed").notNull().default(false),
    reviewedBy: text("reviewed_by"),
    reviewedAt: tstz("reviewed_at"),
    createdAt: createdAt(),
  },
  (t) => [index("gi_design_snap").on(t.snapshotId, t.siteKey)],
);

/* --------------------------- opportunities and recommendations --------------------------- */

export const servicePackages = pgTable(
  "gi_service_packages",
  {
    id: pk(),
    organizationId: org().references(() => organizations.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    /** Safe to show a client. */
    publicDescription: text("public_description").notNull(),
    /** Categories and rule ids this package addresses. */
    addresses: jsonb("addresses").$type<{ categories: CategoryId[]; ruleIds: string[] }>().notNull(),
    /** Internal only. Never serialised into a public report. */
    internalPricing: jsonb("internal_pricing").$type<Record<string, unknown>>().notNull().default({}),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("gi_packages_key").on(t.organizationId, t.key)],
);

export const opportunities = pgTable(
  "gi_opportunities",
  {
    id: pk(),
    organizationId: org(),
    snapshotId: text("snapshot_id").notNull().references(() => auditSnapshots.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    title: text("title").notNull(),
    category: text("category").$type<CategoryId>().notNull(),
    /** Competitive Opportunity Map axes, all 0..1 with the working shown in `basis`. */
    relevance: real("relevance").notNull(),
    differentiation: real("differentiation").notNull(),
    impact: real("impact").notNull(),
    feasibility: real("feasibility").notNull(),
    priority: real("priority").notNull(),
    ruleIds: text("rule_ids").array().notNull().default(sql`ARRAY[]::text[]`),
    evidenceIds: text("evidence_ids").array().notNull().default(sql`ARRAY[]::text[]`),
    basis: jsonb("basis").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("gi_opps_snap_key").on(t.snapshotId, t.key)],
);

export const recommendations = pgTable(
  "gi_recommendations",
  {
    id: pk(),
    organizationId: org(),
    snapshotId: text("snapshot_id").notNull().references(() => auditSnapshots.id, { onDelete: "cascade" }),
    opportunityId: text("opportunity_id").references(() => opportunities.id, { onDelete: "set null" }),
    bucket: text("bucket").$type<"immediate" | "website_brand" | "search" | "conversion" | "long_term">().notNull(),
    whatIsWrong: text("what_is_wrong").notNull(),
    evidence: jsonb("evidence").$type<unknown[]>().notNull().default([]),
    whyItMatters: text("why_it_matters").notNull(),
    competitorComparison: text("competitor_comparison"),
    solution: text("solution").notNull(),
    effort: text("effort").$type<"small" | "medium" | "large">().notNull(),
    expectedBenefit: text("expected_benefit").notNull(),
    confidence: real("confidence").notNull(),
    successMeasure: text("success_measure").notNull(),
    servicePackageKey: text("service_package_key"),
    /** True when targeted fixes suffice. A full rebuild is only recommended when evidence demands it. */
    targetedFix: boolean("targeted_fix").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("gi_recs_snap").on(t.snapshotId, t.bucket)],
);

export const roadmapItems = pgTable("gi_roadmap_items", {
  id: pk(),
  organizationId: org(),
  websiteId: text("website_id").notNull().references(() => websites.id, { onDelete: "cascade" }),
  recommendationId: text("recommendation_id").references(() => recommendations.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  status: text("status").$type<"planned" | "in_progress" | "done" | "dropped">().notNull().default("planned"),
  completedAt: tstz("completed_at"),
  /** The later snapshot whose measurements show the item took effect. */
  verifiedBySnapshotId: text("verified_by_snapshot_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/* ------------------------------ reports and sharing ------------------------------ */

export const REPORT_TYPES = ["public", "competitive", "proposal", "before_after", "monitoring", "internal"] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

export const reports = pgTable(
  "gi_reports",
  {
    id: pk(),
    organizationId: org().references(() => organizations.id, { onDelete: "cascade" }),
    jobId: text("job_id").references(() => auditJobs.id, { onDelete: "set null" }),
    snapshotId: text("snapshot_id").references(() => auditSnapshots.id, { onDelete: "set null" }),
    type: text("type").$type<ReportType>().notNull(),
    title: text("title").notNull(),
    status: text("status").$type<"draft" | "in_review" | "approved" | "published" | "retired">().notNull().default("draft"),
    version: integer("version").notNull().default(1),
    parentReportId: text("parent_report_id"),
    methodologyVersion: text("methodology_version").notNull(),
    /** The frozen view model. A published report never changes when the engine does. */
    document: jsonb("document").$type<unknown>().notNull(),
    /** Internal notes live here, never inside `document`. */
    internalNotes: text("internal_notes"),
    createdBy: text("created_by").notNull(),
    approvedBy: text("approved_by"),
    approvedAt: tstz("approved_at"),
    publishedAt: tstz("published_at"),
    createdAt: createdAt(),
  },
  (t) => [index("gi_reports_snap").on(t.snapshotId), index("gi_reports_status").on(t.organizationId, t.status)],
);

export const reportShares = pgTable(
  "gi_report_shares",
  {
    id: pk(),
    organizationId: org(),
    reportId: text("report_id").notNull().references(() => reports.id, { onDelete: "cascade" }),
    campaignId: text("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    prospectId: text("prospect_id").references(() => prospects.id, { onDelete: "set null" }),
    /** sha256 of the token. The token appears once, in the link, and is never recoverable. */
    tokenHash: text("token_hash").notNull().unique(),
    kind: text("kind").$type<"report_link" | "campaign_link" | "scan_result">().notNull(),
    expiresAt: tstz("expires_at").notNull(),
    revokedAt: tstz("revoked_at"),
    maxViews: integer("max_views"),
    viewCount: integer("view_count").notNull().default(0),
    lastViewedAt: tstz("last_viewed_at"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("gi_shares_report").on(t.reportId)],
);

export const comparisons = pgTable("gi_comparisons", {
  id: pk(),
  organizationId: org(),
  type: text("type").$type<"competitive" | "before_after">().notNull(),
  subjectSnapshotId: text("subject_snapshot_id").notNull().references(() => auditSnapshots.id, { onDelete: "cascade" }),
  otherSnapshotIds: text("other_snapshot_ids").array().notNull().default(sql`ARRAY[]::text[]`),
  /** True when the "after" side is a prototype, not a deployed staging site. Always labelled in the UI. */
  prototype: boolean("prototype").notNull().default(false),
  label: text("label"),
  result: jsonb("result").$type<unknown>().notNull(),
  createdAt: createdAt(),
});

export const simulations = pgTable("gi_simulations", {
  id: pk(),
  organizationId: org(),
  prospectId: text("prospect_id").references(() => prospects.id, { onDelete: "set null" }),
  snapshotId: text("snapshot_id").references(() => auditSnapshots.id, { onDelete: "set null" }),
  /** Every input carries its source label: user_entered, first_party or third_party_estimate. */
  inputs: jsonb("inputs").$type<Record<string, unknown>>().notNull(),
  outputs: jsonb("outputs").$type<Record<string, unknown>>().notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt(),
});

/* ------------------------------ integrations and ops ------------------------------ */

export const crmIntegrations = pgTable(
  "gi_crm_integrations",
  {
    id: pk(),
    organizationId: org().references(() => organizations.id, { onDelete: "cascade" }),
    provider: text("provider").$type<"gohighlevel" | "kija_ops" | "webhook">().notNull(),
    enabled: boolean("enabled").notNull().default(false),
    /** Non-secret configuration: location id, pipeline ids, field map. */
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    /** The NAME of the environment variable holding the credential. The value is never stored. */
    secretRef: text("secret_ref"),
    lastSyncAt: tstz("last_sync_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("gi_crm_provider").on(t.organizationId, t.provider)],
);

export const crmSyncLog = pgTable(
  "gi_crm_sync_log",
  {
    id: pk(),
    organizationId: org(),
    integrationId: text("integration_id").notNull().references(() => crmIntegrations.id, { onDelete: "cascade" }),
    prospectId: text("prospect_id").references(() => prospects.id, { onDelete: "set null" }),
    direction: text("direction").$type<"out" | "in">().notNull(),
    action: text("action").notNull(),
    /** Same key twice = same effect once. */
    idempotencyKey: text("idempotency_key").notNull(),
    status: text("status").$type<"pending" | "sent" | "skipped" | "failed">().notNull(),
    requestHash: text("request_hash"),
    summary: text("summary"),
    error: text("error"),
    at: tstz("at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("gi_crm_sync_idem").on(t.integrationId, t.idempotencyKey)],
);

export const webhookEvents = pgTable(
  "gi_webhook_events",
  {
    id: pk(),
    organizationId: org(),
    source: text("source").notNull(),
    eventId: text("event_id").notNull(),
    signatureValid: boolean("signature_valid").notNull(),
    payloadHash: text("payload_hash").notNull(),
    status: text("status").$type<"received" | "processed" | "rejected" | "duplicate">().notNull(),
    error: text("error"),
    receivedAt: tstz("received_at").notNull().defaultNow(),
    processedAt: tstz("processed_at"),
  },
  (t) => [uniqueIndex("gi_webhooks_event").on(t.organizationId, t.source, t.eventId)],
);

export const usageLogs = pgTable(
  "gi_usage_logs",
  {
    id: pk(),
    organizationId: org(),
    jobId: text("job_id").references(() => auditJobs.id, { onDelete: "set null" }),
    stepId: text("step_id"),
    provider: text("provider").notNull(),
    operation: text("operation").notNull(),
    units: real("units").notNull().default(0),
    costUsd: real("cost_usd").notNull().default(0),
    /** True when cost is our estimate from the price book rather than a figure the provider returned. */
    estimated: boolean("estimated").notNull().default(true),
    outcome: text("outcome").$type<"ok" | "unavailable" | "error" | "blocked_by_budget">().notNull(),
    at: tstz("at").notNull().defaultNow(),
  },
  (t) => [index("gi_usage_org_at").on(t.organizationId, t.at), index("gi_usage_job").on(t.jobId)],
);

export const monitors = pgTable("gi_monitors", {
  id: pk(),
  organizationId: org().references(() => organizations.id, { onDelete: "cascade" }),
  websiteId: text("website_id").notNull().references(() => websites.id, { onDelete: "cascade" }),
  cadence: text("cadence").$type<"weekly" | "monthly">().notNull(),
  level: text("level").$type<AuditLevel>().notNull(),
  /** A recurring paid scan needs an explicit cap or it is refused. */
  budgetUsdCap: real("budget_usd_cap").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  nextRunAt: tstz("next_run_at"),
  lastJobId: text("last_job_id"),
  createdBy: text("created_by").notNull(),
  createdAt: createdAt(),
});

export const ALL_TABLES = {
  organizations,
  users,
  sessions,
  rateLimits,
  settings,
  auditLog,
  methodologies,
  scoringRules,
  industryProfiles,
  businesses,
  websites,
  importBatches,
  prospects,
  prospectEvents,
  suppressions,
  campaigns,
  auditJobs,
  jobSteps,
  auditSnapshots,
  crawledPages,
  evidenceRecords,
  scoringResults,
  competitors,
  searchQueries,
  searchResults,
  aiVisibilityTests,
  screenshots,
  designAssessments,
  servicePackages,
  opportunities,
  recommendations,
  roadmapItems,
  reports,
  reportShares,
  comparisons,
  simulations,
  crmIntegrations,
  crmSyncLog,
  webhookEvents,
  usageLogs,
  monitors,
};
