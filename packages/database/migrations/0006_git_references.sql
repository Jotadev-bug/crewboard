ALTER TABLE "review_refs" DROP CONSTRAINT "review_refs_external_key";--> statement-breakpoint
ALTER TABLE "review_refs" DROP CONSTRAINT "review_refs_url_check";--> statement-breakpoint
DROP INDEX "review_refs_repository_idx";--> statement-breakpoint
ALTER TABLE "review_refs" ADD COLUMN "kind" text NOT NULL;--> statement-breakpoint
ALTER TABLE "review_refs" ADD COLUMN "value" text NOT NULL;--> statement-breakpoint
ALTER TABLE "review_refs" ADD COLUMN "pr_state" text;--> statement-breakpoint
ALTER TABLE "review_refs" ADD COLUMN "pr_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "review_refs" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "review_decision" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "reviewed_by" uuid;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "review_refs_repository_idx" ON "review_refs" USING btree ("org_id","repository_id","kind","value");--> statement-breakpoint
ALTER TABLE "review_refs" ADD CONSTRAINT "review_refs_value_key" UNIQUE("org_id","task_id","repository_id","kind","value");--> statement-breakpoint
ALTER TABLE "review_refs" ADD CONSTRAINT "review_refs_kind_check" CHECK ("review_refs"."kind" in ('branch', 'commit', 'pull_request'));--> statement-breakpoint
ALTER TABLE "review_refs" ADD CONSTRAINT "review_refs_value_check" CHECK (case "review_refs"."kind" when 'commit' then "review_refs"."value" ~ '^[0-9a-f]{40}$' when 'pull_request' then "review_refs"."value" ~ '^[1-9][0-9]{0,8}$' when 'branch' then "review_refs"."value" <> '' and char_length("review_refs"."value") <= 160 end);--> statement-breakpoint
ALTER TABLE "review_refs" ADD CONSTRAINT "review_refs_pr_state_check" CHECK ("review_refs"."pr_state" in ('open', 'closed', 'merged'));--> statement-breakpoint
ALTER TABLE "review_refs" ADD CONSTRAINT "review_refs_pr_check" CHECK (("review_refs"."pr_state" is null) = ("review_refs"."pr_updated_at" is null) and ("review_refs"."pr_state" is null or "review_refs"."kind" = 'pull_request'));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_review_decision_check" CHECK ("tasks"."review_decision" in ('accepted', 'changes_requested'));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_review_check" CHECK (num_nulls("tasks"."review_decision", "tasks"."reviewed_by", "tasks"."reviewed_at") in (0, 3));--> statement-breakpoint
ALTER TABLE "review_refs" DROP COLUMN "provider";--> statement-breakpoint
ALTER TABLE "review_refs" DROP COLUMN "external_number";--> statement-breakpoint
ALTER TABLE "review_refs" DROP COLUMN "url";--> statement-breakpoint
ALTER TABLE "review_refs" DROP COLUMN "review_state";