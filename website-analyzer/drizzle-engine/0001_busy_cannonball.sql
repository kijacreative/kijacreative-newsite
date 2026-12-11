ALTER TABLE "gi_audit_jobs" ADD COLUMN "public_token_hash" text;--> statement-breakpoint
ALTER TABLE "gi_audit_jobs" ADD COLUMN "result_report_id" text;--> statement-breakpoint
ALTER TABLE "gi_audit_jobs" ADD CONSTRAINT "gi_audit_jobs_public_token_hash_unique" UNIQUE("public_token_hash");