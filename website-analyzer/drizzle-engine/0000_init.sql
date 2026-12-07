CREATE TABLE "gi_ai_visibility_tests" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"snapshot_id" text NOT NULL,
	"platform" text NOT NULL,
	"mode" text NOT NULL,
	"provider" text NOT NULL,
	"model" text,
	"prompt" text NOT NULL,
	"prompt_intent" text NOT NULL,
	"geo" text,
	"repeat_index" integer DEFAULT 0 NOT NULL,
	"answer_text" text NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"mentions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cost_usd" real DEFAULT 0 NOT NULL,
	"evidence_id" text,
	"tested_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_audit_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"website_id" text NOT NULL,
	"prospect_id" text,
	"campaign_id" text,
	"monitor_id" text,
	"level" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"origin" text NOT NULL,
	"requested_by" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"budget_usd_cap" real DEFAULT 0 NOT NULL,
	"spent_usd" real DEFAULT 0 NOT NULL,
	"idempotency_key" text,
	"requester_ip_hash" text,
	"cached_from_job_id" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "gi_audit_log" (
	"seq" bigserial PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"target_type" text,
	"target_id" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"prev_hash" text NOT NULL,
	"hash" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_audit_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"job_id" text NOT NULL,
	"website_id" text NOT NULL,
	"site_key" text NOT NULL,
	"kind" text NOT NULL,
	"level" text NOT NULL,
	"methodology_version" text NOT NULL,
	"profile_id" text,
	"profile_version" text,
	"score" jsonb,
	"overall" integer,
	"band" text,
	"coverage" real,
	"confidence" real,
	"is_live" boolean DEFAULT true NOT NULL,
	"data_modes" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_businesses" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"industry" text,
	"subcategory" text,
	"business_model" text,
	"geo" jsonb,
	"place_id" text,
	"classification" jsonb,
	"operator_corrected" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_campaigns" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"attribution" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"crm_workflow_ref" text,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_comparisons" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"type" text NOT NULL,
	"subject_snapshot_id" text NOT NULL,
	"other_snapshot_ids" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"prototype" boolean DEFAULT false NOT NULL,
	"label" text,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_competitors" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"job_id" text,
	"subject_website_id" text NOT NULL,
	"competitor_website_id" text NOT NULL,
	"name" text NOT NULL,
	"class" text NOT NULL,
	"relevance_score" real NOT NULL,
	"relevance_breakdown" jsonb NOT NULL,
	"rationale" text NOT NULL,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"origin" text NOT NULL,
	"status" text DEFAULT 'suggested' NOT NULL,
	"replaced_by" text,
	"strongest_comparable" boolean DEFAULT false NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_crawled_pages" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"snapshot_id" text NOT NULL,
	"url" text NOT NULL,
	"final_url" text,
	"status" integer,
	"page_type" text,
	"bytes" integer,
	"content_hash" text,
	"depth" integer DEFAULT 0 NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_crm_integrations" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"provider" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret_ref" text,
	"last_sync_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_crm_sync_log" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"integration_id" text NOT NULL,
	"prospect_id" text,
	"direction" text NOT NULL,
	"action" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text NOT NULL,
	"request_hash" text,
	"summary" text,
	"error" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_design_assessments" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"snapshot_id" text NOT NULL,
	"site_key" text NOT NULL,
	"rubric_version" text NOT NULL,
	"device" text NOT NULL,
	"url" text NOT NULL,
	"criteria" jsonb NOT NULL,
	"audit" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reviewed" boolean DEFAULT false NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_evidence_records" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"snapshot_id" text NOT NULL,
	"site_key" text NOT NULL,
	"kind" text NOT NULL,
	"url" text,
	"payload" jsonb NOT NULL,
	"provenance" jsonb NOT NULL,
	"mode" text NOT NULL,
	"provider" text NOT NULL,
	"collected_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_import_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"filename" text,
	"format" text NOT NULL,
	"rows" integer DEFAULT 0 NOT NULL,
	"created" integer DEFAULT 0 NOT NULL,
	"duplicates" integer DEFAULT 0 NOT NULL,
	"rejected" integer DEFAULT 0 NOT NULL,
	"errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_industry_profiles" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text,
	"industry" text NOT NULL,
	"version" text NOT NULL,
	"definition" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_job_steps" (
	"id" text PRIMARY KEY NOT NULL,
	"job_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"site_key" text DEFAULT 'subject' NOT NULL,
	"provider" text,
	"weight" real DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempt" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 2 NOT NULL,
	"depends_on" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"run_after" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_owner" text,
	"lease_expires_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"cost_usd" real DEFAULT 0 NOT NULL,
	"message" text,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_methodologies" (
	"version" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"config" jsonb NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_monitors" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"website_id" text NOT NULL,
	"cadence" text NOT NULL,
	"level" text NOT NULL,
	"budget_usd_cap" real NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_job_id" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_opportunities" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"snapshot_id" text NOT NULL,
	"key" text NOT NULL,
	"title" text NOT NULL,
	"category" text NOT NULL,
	"relevance" real NOT NULL,
	"differentiation" real NOT NULL,
	"impact" real NOT NULL,
	"feasibility" real NOT NULL,
	"priority" real NOT NULL,
	"rule_ids" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"evidence_ids" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"basis" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_organizations" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gi_organizations_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "gi_prospect_events" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"prospect_id" text NOT NULL,
	"type" text NOT NULL,
	"actor" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_prospects" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"lead_key" text NOT NULL,
	"business_id" text,
	"website_id" text,
	"name" text NOT NULL,
	"website_url" text,
	"domain" text,
	"industry" text,
	"city" text,
	"region" text,
	"country" text,
	"phone_digits" text,
	"source" text NOT NULL,
	"import_batch_id" text,
	"status" text DEFAULT 'new' NOT NULL,
	"assignee_id" text,
	"tags" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"dedupe_keys" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"duplicate_of" text,
	"growth_score" real,
	"attractiveness" real,
	"weakness" real,
	"gap_score" real,
	"gap_confidence" real,
	"gap_detail" jsonb,
	"last_snapshot_id" text,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"suppressed" boolean DEFAULT false NOT NULL,
	"suppression_reason" text,
	"campaign_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_rate_limits" (
	"key" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "gi_rate_limits_key_window_start_pk" PRIMARY KEY("key","window_start")
);
--> statement-breakpoint
CREATE TABLE "gi_recommendations" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"snapshot_id" text NOT NULL,
	"opportunity_id" text,
	"bucket" text NOT NULL,
	"what_is_wrong" text NOT NULL,
	"evidence" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"why_it_matters" text NOT NULL,
	"competitor_comparison" text,
	"solution" text NOT NULL,
	"effort" text NOT NULL,
	"expected_benefit" text NOT NULL,
	"confidence" real NOT NULL,
	"success_measure" text NOT NULL,
	"service_package_key" text,
	"targeted_fix" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_report_shares" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"report_id" text NOT NULL,
	"campaign_id" text,
	"prospect_id" text,
	"token_hash" text NOT NULL,
	"kind" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"max_views" integer,
	"view_count" integer DEFAULT 0 NOT NULL,
	"last_viewed_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gi_report_shares_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "gi_reports" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"job_id" text,
	"snapshot_id" text,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"parent_report_id" text,
	"methodology_version" text NOT NULL,
	"document" jsonb NOT NULL,
	"internal_notes" text,
	"created_by" text NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_roadmap_items" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"website_id" text NOT NULL,
	"recommendation_id" text,
	"title" text NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"completed_at" timestamp with time zone,
	"verified_by_snapshot_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_scoring_results" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"snapshot_id" text NOT NULL,
	"rule_id" text NOT NULL,
	"rule_version" integer NOT NULL,
	"category" text NOT NULL,
	"group_id" text NOT NULL,
	"status" text NOT NULL,
	"score" real,
	"weight" real NOT NULL,
	"severity" text NOT NULL,
	"result" jsonb NOT NULL,
	"scored_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_scoring_rules" (
	"methodology_version" text NOT NULL,
	"rule_id" text NOT NULL,
	"rule_version" integer NOT NULL,
	"category" text NOT NULL,
	"group_id" text NOT NULL,
	"title" text NOT NULL,
	"weight" real NOT NULL,
	"signal_family" text NOT NULL,
	"methodology" text NOT NULL,
	"source" text NOT NULL,
	CONSTRAINT "gi_scoring_rules_methodology_version_rule_id_pk" PRIMARY KEY("methodology_version","rule_id")
);
--> statement-breakpoint
CREATE TABLE "gi_screenshots" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"snapshot_id" text NOT NULL,
	"site_key" text NOT NULL,
	"device" text NOT NULL,
	"url" text NOT NULL,
	"storage_key" text NOT NULL,
	"sha256" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"bytes" integer NOT NULL,
	"captured_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_search_queries" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"snapshot_id" text NOT NULL,
	"query" text NOT NULL,
	"intent" text,
	"purpose" text,
	"location" text NOT NULL,
	"language" text DEFAULT 'en' NOT NULL,
	"device" text NOT NULL,
	"engine" text DEFAULT 'google' NOT NULL,
	"depth" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_search_results" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"snapshot_id" text NOT NULL,
	"query_id" text NOT NULL,
	"provider" text NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"items" jsonb NOT NULL,
	"features" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"subject_rank" integer,
	"evidence_id" text,
	"cost_usd" real DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_service_packages" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"public_description" text NOT NULL,
	"addresses" jsonb NOT NULL,
	"internal_pricing" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_hash" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_settings" (
	"organization_id" text PRIMARY KEY NOT NULL,
	"daily_usd_cap" real DEFAULT 0 NOT NULL,
	"per_scan_usd_cap" jsonb DEFAULT '{"quick":0,"competitive":0,"growth":0}'::jsonb NOT NULL,
	"max_concurrent_jobs" integer DEFAULT 2 NOT NULL,
	"public_scans_per_ip_per_day" integer DEFAULT 5 NOT NULL,
	"public_scans_per_day" integer DEFAULT 200 NOT NULL,
	"kill_switches" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"retention_days" jsonb DEFAULT '{"publicScans":30,"prospects":365,"evidence":365,"reports":730}'::jsonb NOT NULL,
	"allowed_embed_origins" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_simulations" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"prospect_id" text,
	"snapshot_id" text,
	"inputs" jsonb NOT NULL,
	"outputs" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_suppressions" (
	"organization_id" text NOT NULL,
	"kind" text NOT NULL,
	"value_hash" text NOT NULL,
	"reason" text NOT NULL,
	"source" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gi_suppressions_organization_id_kind_value_hash_pk" PRIMARY KEY("organization_id","kind","value_hash")
);
--> statement-breakpoint
CREATE TABLE "gi_usage_logs" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"job_id" text,
	"step_id" text,
	"provider" text NOT NULL,
	"operation" text NOT NULL,
	"units" real DEFAULT 0 NOT NULL,
	"cost_usd" real DEFAULT 0 NOT NULL,
	"estimated" boolean DEFAULT true NOT NULL,
	"outcome" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_users" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"role" text DEFAULT 'viewer' NOT NULL,
	"password_hash" text,
	"disabled" boolean DEFAULT false NOT NULL,
	"last_login_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gi_webhook_events" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"source" text NOT NULL,
	"event_id" text NOT NULL,
	"signature_valid" boolean NOT NULL,
	"payload_hash" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "gi_websites" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"business_id" text,
	"url" text NOT NULL,
	"host" text NOT NULL,
	"domain" text NOT NULL,
	"role" text DEFAULT 'subject' NOT NULL,
	"platform" text,
	"access_mode" text DEFAULT 'public' NOT NULL,
	"access_secret_ref" text,
	"staging_of" text,
	"last_audited_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gi_ai_visibility_tests" ADD CONSTRAINT "gi_ai_visibility_tests_snapshot_id_gi_audit_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."gi_audit_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_audit_jobs" ADD CONSTRAINT "gi_audit_jobs_organization_id_gi_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."gi_organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_audit_jobs" ADD CONSTRAINT "gi_audit_jobs_website_id_gi_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."gi_websites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_audit_jobs" ADD CONSTRAINT "gi_audit_jobs_prospect_id_gi_prospects_id_fk" FOREIGN KEY ("prospect_id") REFERENCES "public"."gi_prospects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_audit_jobs" ADD CONSTRAINT "gi_audit_jobs_campaign_id_gi_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."gi_campaigns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_audit_snapshots" ADD CONSTRAINT "gi_audit_snapshots_organization_id_gi_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."gi_organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_audit_snapshots" ADD CONSTRAINT "gi_audit_snapshots_job_id_gi_audit_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."gi_audit_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_audit_snapshots" ADD CONSTRAINT "gi_audit_snapshots_website_id_gi_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."gi_websites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_businesses" ADD CONSTRAINT "gi_businesses_organization_id_gi_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."gi_organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_campaigns" ADD CONSTRAINT "gi_campaigns_organization_id_gi_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."gi_organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_comparisons" ADD CONSTRAINT "gi_comparisons_subject_snapshot_id_gi_audit_snapshots_id_fk" FOREIGN KEY ("subject_snapshot_id") REFERENCES "public"."gi_audit_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_competitors" ADD CONSTRAINT "gi_competitors_organization_id_gi_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."gi_organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_competitors" ADD CONSTRAINT "gi_competitors_job_id_gi_audit_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."gi_audit_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_competitors" ADD CONSTRAINT "gi_competitors_subject_website_id_gi_websites_id_fk" FOREIGN KEY ("subject_website_id") REFERENCES "public"."gi_websites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_competitors" ADD CONSTRAINT "gi_competitors_competitor_website_id_gi_websites_id_fk" FOREIGN KEY ("competitor_website_id") REFERENCES "public"."gi_websites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_crawled_pages" ADD CONSTRAINT "gi_crawled_pages_snapshot_id_gi_audit_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."gi_audit_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_crm_integrations" ADD CONSTRAINT "gi_crm_integrations_organization_id_gi_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."gi_organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_crm_sync_log" ADD CONSTRAINT "gi_crm_sync_log_integration_id_gi_crm_integrations_id_fk" FOREIGN KEY ("integration_id") REFERENCES "public"."gi_crm_integrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_crm_sync_log" ADD CONSTRAINT "gi_crm_sync_log_prospect_id_gi_prospects_id_fk" FOREIGN KEY ("prospect_id") REFERENCES "public"."gi_prospects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_design_assessments" ADD CONSTRAINT "gi_design_assessments_snapshot_id_gi_audit_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."gi_audit_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_evidence_records" ADD CONSTRAINT "gi_evidence_records_snapshot_id_gi_audit_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."gi_audit_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_import_batches" ADD CONSTRAINT "gi_import_batches_organization_id_gi_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."gi_organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_industry_profiles" ADD CONSTRAINT "gi_industry_profiles_organization_id_gi_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."gi_organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_job_steps" ADD CONSTRAINT "gi_job_steps_job_id_gi_audit_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."gi_audit_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_monitors" ADD CONSTRAINT "gi_monitors_organization_id_gi_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."gi_organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_monitors" ADD CONSTRAINT "gi_monitors_website_id_gi_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."gi_websites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_opportunities" ADD CONSTRAINT "gi_opportunities_snapshot_id_gi_audit_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."gi_audit_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_prospect_events" ADD CONSTRAINT "gi_prospect_events_prospect_id_gi_prospects_id_fk" FOREIGN KEY ("prospect_id") REFERENCES "public"."gi_prospects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_prospects" ADD CONSTRAINT "gi_prospects_organization_id_gi_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."gi_organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_prospects" ADD CONSTRAINT "gi_prospects_business_id_gi_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."gi_businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_prospects" ADD CONSTRAINT "gi_prospects_website_id_gi_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."gi_websites"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_prospects" ADD CONSTRAINT "gi_prospects_import_batch_id_gi_import_batches_id_fk" FOREIGN KEY ("import_batch_id") REFERENCES "public"."gi_import_batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_prospects" ADD CONSTRAINT "gi_prospects_assignee_id_gi_users_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."gi_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_recommendations" ADD CONSTRAINT "gi_recommendations_snapshot_id_gi_audit_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."gi_audit_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_recommendations" ADD CONSTRAINT "gi_recommendations_opportunity_id_gi_opportunities_id_fk" FOREIGN KEY ("opportunity_id") REFERENCES "public"."gi_opportunities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_report_shares" ADD CONSTRAINT "gi_report_shares_report_id_gi_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."gi_reports"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_report_shares" ADD CONSTRAINT "gi_report_shares_campaign_id_gi_campaigns_id_fk" FOREIGN KEY ("campaign_id") REFERENCES "public"."gi_campaigns"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_report_shares" ADD CONSTRAINT "gi_report_shares_prospect_id_gi_prospects_id_fk" FOREIGN KEY ("prospect_id") REFERENCES "public"."gi_prospects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_reports" ADD CONSTRAINT "gi_reports_organization_id_gi_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."gi_organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_reports" ADD CONSTRAINT "gi_reports_job_id_gi_audit_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."gi_audit_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_reports" ADD CONSTRAINT "gi_reports_snapshot_id_gi_audit_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."gi_audit_snapshots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_roadmap_items" ADD CONSTRAINT "gi_roadmap_items_website_id_gi_websites_id_fk" FOREIGN KEY ("website_id") REFERENCES "public"."gi_websites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_roadmap_items" ADD CONSTRAINT "gi_roadmap_items_recommendation_id_gi_recommendations_id_fk" FOREIGN KEY ("recommendation_id") REFERENCES "public"."gi_recommendations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_scoring_results" ADD CONSTRAINT "gi_scoring_results_snapshot_id_gi_audit_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."gi_audit_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_scoring_rules" ADD CONSTRAINT "gi_scoring_rules_methodology_version_gi_methodologies_version_fk" FOREIGN KEY ("methodology_version") REFERENCES "public"."gi_methodologies"("version") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_screenshots" ADD CONSTRAINT "gi_screenshots_snapshot_id_gi_audit_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."gi_audit_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_search_queries" ADD CONSTRAINT "gi_search_queries_snapshot_id_gi_audit_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."gi_audit_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_search_results" ADD CONSTRAINT "gi_search_results_snapshot_id_gi_audit_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."gi_audit_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_search_results" ADD CONSTRAINT "gi_search_results_query_id_gi_search_queries_id_fk" FOREIGN KEY ("query_id") REFERENCES "public"."gi_search_queries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_service_packages" ADD CONSTRAINT "gi_service_packages_organization_id_gi_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."gi_organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_sessions" ADD CONSTRAINT "gi_sessions_user_id_gi_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."gi_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_settings" ADD CONSTRAINT "gi_settings_organization_id_gi_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."gi_organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_simulations" ADD CONSTRAINT "gi_simulations_prospect_id_gi_prospects_id_fk" FOREIGN KEY ("prospect_id") REFERENCES "public"."gi_prospects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_simulations" ADD CONSTRAINT "gi_simulations_snapshot_id_gi_audit_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."gi_audit_snapshots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_usage_logs" ADD CONSTRAINT "gi_usage_logs_job_id_gi_audit_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."gi_audit_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_users" ADD CONSTRAINT "gi_users_organization_id_gi_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."gi_organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_websites" ADD CONSTRAINT "gi_websites_organization_id_gi_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."gi_organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gi_websites" ADD CONSTRAINT "gi_websites_business_id_gi_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."gi_businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gi_ai_snap" ON "gi_ai_visibility_tests" USING btree ("snapshot_id","platform");--> statement-breakpoint
CREATE INDEX "gi_jobs_status" ON "gi_audit_jobs" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "gi_jobs_website" ON "gi_audit_jobs" USING btree ("website_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_jobs_idem" ON "gi_audit_jobs" USING btree ("organization_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "gi_audit_log_org_at" ON "gi_audit_log" USING btree ("organization_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_snapshots_job_site" ON "gi_audit_snapshots" USING btree ("job_id","site_key");--> statement-breakpoint
CREATE INDEX "gi_snapshots_website" ON "gi_audit_snapshots" USING btree ("website_id","created_at");--> statement-breakpoint
CREATE INDEX "gi_businesses_org" ON "gi_businesses" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_campaigns_key" ON "gi_campaigns" USING btree ("organization_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_competitors_pair" ON "gi_competitors" USING btree ("subject_website_id","competitor_website_id","job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_pages_snap_url" ON "gi_crawled_pages" USING btree ("snapshot_id","url");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_crm_provider" ON "gi_crm_integrations" USING btree ("organization_id","provider");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_crm_sync_idem" ON "gi_crm_sync_log" USING btree ("integration_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "gi_design_snap" ON "gi_design_assessments" USING btree ("snapshot_id","site_key");--> statement-breakpoint
CREATE INDEX "gi_evidence_snap_kind" ON "gi_evidence_records" USING btree ("snapshot_id","site_key","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_industry_profiles_uq" ON "gi_industry_profiles" USING btree ("organization_id","industry","version");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_steps_job_key" ON "gi_job_steps" USING btree ("job_id","key");--> statement-breakpoint
CREATE INDEX "gi_steps_claim" ON "gi_job_steps" USING btree ("status","run_after");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_opps_snap_key" ON "gi_opportunities" USING btree ("snapshot_id","key");--> statement-breakpoint
CREATE INDEX "gi_prospect_events_p" ON "gi_prospect_events" USING btree ("prospect_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_prospects_lead_key" ON "gi_prospects" USING btree ("organization_id","lead_key");--> statement-breakpoint
CREATE INDEX "gi_prospects_domain" ON "gi_prospects" USING btree ("organization_id","domain");--> statement-breakpoint
CREATE INDEX "gi_prospects_status" ON "gi_prospects" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "gi_prospects_gap" ON "gi_prospects" USING btree ("organization_id","gap_score");--> statement-breakpoint
CREATE INDEX "gi_recs_snap" ON "gi_recommendations" USING btree ("snapshot_id","bucket");--> statement-breakpoint
CREATE INDEX "gi_shares_report" ON "gi_report_shares" USING btree ("report_id");--> statement-breakpoint
CREATE INDEX "gi_reports_snap" ON "gi_reports" USING btree ("snapshot_id");--> statement-breakpoint
CREATE INDEX "gi_reports_status" ON "gi_reports" USING btree ("organization_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_results_snap_rule" ON "gi_scoring_results" USING btree ("snapshot_id","rule_id");--> statement-breakpoint
CREATE INDEX "gi_shots_snap" ON "gi_screenshots" USING btree ("snapshot_id","site_key");--> statement-breakpoint
CREATE INDEX "gi_queries_snap" ON "gi_search_queries" USING btree ("snapshot_id");--> statement-breakpoint
CREATE INDEX "gi_serp_query" ON "gi_search_results" USING btree ("query_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_packages_key" ON "gi_service_packages" USING btree ("organization_id","key");--> statement-breakpoint
CREATE INDEX "gi_sessions_user" ON "gi_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "gi_sessions_exp" ON "gi_sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "gi_usage_org_at" ON "gi_usage_logs" USING btree ("organization_id","at");--> statement-breakpoint
CREATE INDEX "gi_usage_job" ON "gi_usage_logs" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_users_org_email" ON "gi_users" USING btree ("organization_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_webhooks_event" ON "gi_webhook_events" USING btree ("organization_id","source","event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gi_websites_org_host" ON "gi_websites" USING btree ("organization_id","host");--> statement-breakpoint
CREATE INDEX "gi_websites_domain" ON "gi_websites" USING btree ("organization_id","domain");