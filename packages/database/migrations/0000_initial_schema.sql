CREATE TABLE "agent_sessions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"host_id" uuid NOT NULL,
	"adapter_type" text NOT NULL,
	"external_session_id" text NOT NULL,
	"runtime_state" text NOT NULL,
	"listed" boolean DEFAULT true NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"last_sequence" bigint NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "agent_sessions_external_key" UNIQUE("org_id","host_id","adapter_type","external_session_id"),
	CONSTRAINT "agent_sessions_org_host_id_key" UNIQUE("org_id","host_id","id"),
	CONSTRAINT "agent_sessions_runtime_state_check" CHECK ("agent_sessions"."runtime_state" in ('working', 'waiting_input', 'idle', 'done', 'failed', 'unknown')),
	CONSTRAINT "agent_sessions_last_sequence_check" CHECK ("agent_sessions"."last_sequence" > 0),
	CONSTRAINT "agent_sessions_metadata_check" CHECK (jsonb_typeof("agent_sessions"."metadata") = 'object')
);
--> statement-breakpoint
CREATE TABLE "audit_entries" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"action" text NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" uuid,
	"subject_id" uuid,
	"outcome" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "audit_entries_actor_kind_check" CHECK ("audit_entries"."actor_kind" in ('user', 'host', 'system')),
	CONSTRAINT "audit_entries_actor_check" CHECK (("audit_entries"."actor_kind" = 'system') = ("audit_entries"."actor_id" is null))
);
--> statement-breakpoint
CREATE TABLE "board_columns" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "board_columns_org_project_id_key" UNIQUE("org_id","project_id","id"),
	CONSTRAINT "board_columns_name_check" CHECK (btrim("board_columns"."name") <> ''),
	CONSTRAINT "board_columns_kind_check" CHECK ("board_columns"."kind" in ('Todo', 'Ready', 'InProgress', 'NeedsInput', 'Blocked', 'InReview', 'Done'))
);
--> statement-breakpoint
CREATE TABLE "commands" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"host_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"idempotency_key" text NOT NULL,
	"lease_id" uuid,
	"lease_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"result" jsonb,
	CONSTRAINT "commands_idempotency_key" UNIQUE("org_id","host_id","idempotency_key"),
	CONSTRAINT "commands_kind_check" CHECK ("commands"."kind" in ('launch_agent', 'send_message', 'cancel_agent')),
	CONSTRAINT "commands_state_check" CHECK ("commands"."state" in ('queued', 'leased', 'acknowledged', 'executing', 'succeeded', 'failed', 'rejected', 'unknown', 'expired')),
	CONSTRAINT "commands_payload_check" CHECK (jsonb_typeof("commands"."payload") = 'object'),
	CONSTRAINT "commands_idempotency_key_check" CHECK (btrim("commands"."idempotency_key") <> ''),
	CONSTRAINT "commands_lease_pair_check" CHECK (("commands"."lease_id" is null) = ("commands"."lease_until" is null)),
	CONSTRAINT "commands_lease_state_check" CHECK (case "commands"."state" when 'queued' then "commands"."lease_id" is null when 'expired' then true else "commands"."lease_id" is not null end)
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"cursor" bigint NOT NULL,
	"schema_version" smallint NOT NULL,
	"type" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"actor_kind" text NOT NULL,
	"actor_id" uuid,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "events_cursor_key" UNIQUE("org_id","cursor"),
	CONSTRAINT "events_cursor_check" CHECK ("events"."cursor" > 0),
	CONSTRAINT "events_actor_kind_check" CHECK ("events"."actor_kind" in ('user', 'host', 'system')),
	CONSTRAINT "events_actor_check" CHECK (("events"."actor_kind" = 'system') = ("events"."actor_id" is null)),
	CONSTRAINT "events_payload_check" CHECK (jsonb_typeof("events"."payload") = 'object')
);
--> statement-breakpoint
CREATE TABLE "host_adapters" (
	"org_id" uuid NOT NULL,
	"host_id" uuid NOT NULL,
	"adapter_type" text NOT NULL,
	"simulated" boolean NOT NULL,
	"available" boolean NOT NULL,
	"unavailable_reason" text,
	"runtime_version" text,
	"version_tested" boolean,
	"capabilities" jsonb,
	"inventory_epoch" uuid,
	"inventory_sequence" bigint,
	"inventory_observed_at" timestamp with time zone,
	"inventory_omissions" text[],
	CONSTRAINT "host_adapters_pkey" PRIMARY KEY("org_id","host_id","adapter_type"),
	CONSTRAINT "host_adapters_unavailable_reason_check" CHECK ("host_adapters"."unavailable_reason" in ('not_installed', 'runtime_unreachable', 'incompatible_version', 'permission_denied', 'unexpected_response')),
	CONSTRAINT "host_adapters_availability_check" CHECK (case when "host_adapters"."available" then "host_adapters"."unavailable_reason" is null and num_nulls("host_adapters"."runtime_version", "host_adapters"."version_tested", "host_adapters"."capabilities") = 0 else "host_adapters"."unavailable_reason" is not null and num_nonnulls("host_adapters"."version_tested", "host_adapters"."capabilities") = 0 end),
	CONSTRAINT "host_adapters_capabilities_check" CHECK (jsonb_typeof("host_adapters"."capabilities") = 'object'),
	CONSTRAINT "host_adapters_inventory_check" CHECK (num_nulls("host_adapters"."inventory_epoch", "host_adapters"."inventory_sequence", "host_adapters"."inventory_observed_at", "host_adapters"."inventory_omissions") in (0, 4)),
	CONSTRAINT "host_adapters_inventory_sequence_check" CHECK ("host_adapters"."inventory_sequence" > 0),
	CONSTRAINT "host_adapters_inventory_omissions_check" CHECK ("host_adapters"."inventory_omissions" <@ array['hosts_omitted', 'truncated', 'unidentified_sessions', 'invalid_sessions'])
);
--> statement-breakpoint
CREATE TABLE "host_credentials" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"host_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "host_credentials_token_hash_key" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "host_repo_bindings" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"host_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"external_repo_ref" text NOT NULL,
	"approved_at" timestamp with time zone,
	CONSTRAINT "host_repo_bindings_repository_key" UNIQUE("org_id","host_id","repository_id")
);
--> statement-breakpoint
CREATE TABLE "hosts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"label" text NOT NULL,
	"os" text NOT NULL,
	"connector_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "hosts_org_id_key" UNIQUE("org_id","id"),
	CONSTRAINT "hosts_os_check" CHECK ("hosts"."os" in ('windows', 'macos', 'linux'))
);
--> statement-breakpoint
CREATE TABLE "invitations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" text NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	CONSTRAINT "invitations_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "invitations_role_check" CHECK ("invitations"."role" in ('owner', 'admin', 'member', 'viewer'))
);
--> statement-breakpoint
CREATE TABLE "org_event_cursors" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"last_cursor" bigint DEFAULT 0 NOT NULL,
	"min_cursor" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "org_event_cursors_range_check" CHECK ("org_event_cursors"."min_cursor" >= 0 and "org_event_cursors"."min_cursor" <= "org_event_cursors"."last_cursor")
);
--> statement-breakpoint
CREATE TABLE "organization_members" (
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organization_members_pkey" PRIMARY KEY("org_id","user_id"),
	CONSTRAINT "organization_members_role_check" CHECK ("organization_members"."role" in ('owner', 'admin', 'member', 'viewer'))
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "organizations_name_check" CHECK (btrim("organizations"."name") <> '')
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "projects_org_id_key" UNIQUE("org_id","id"),
	CONSTRAINT "projects_name_check" CHECK (btrim("projects"."name") <> '')
);
--> statement-breakpoint
CREATE TABLE "repositories" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"canonical_remote" text NOT NULL,
	"default_branch" text,
	CONSTRAINT "repositories_org_id_key" UNIQUE("org_id","id"),
	CONSTRAINT "repositories_remote_key" UNIQUE("org_id","project_id","canonical_remote")
);
--> statement-breakpoint
CREATE TABLE "review_refs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"run_id" uuid,
	"repository_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"external_number" integer NOT NULL,
	"url" text NOT NULL,
	"review_state" text NOT NULL,
	CONSTRAINT "review_refs_external_key" UNIQUE("org_id","task_id","repository_id","provider","external_number")
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"host_id" uuid NOT NULL,
	"agent_session_id" uuid,
	"requested_by" uuid NOT NULL,
	"attempt" integer NOT NULL,
	"state" text DEFAULT 'QUEUED' NOT NULL,
	"branch" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "runs_org_task_id_key" UNIQUE("org_id","task_id","id"),
	CONSTRAINT "runs_org_host_id_key" UNIQUE("org_id","host_id","id"),
	CONSTRAINT "runs_attempt_key" UNIQUE("org_id","task_id","attempt"),
	CONSTRAINT "runs_state_check" CHECK ("runs"."state" in ('QUEUED', 'DISPATCHED', 'STARTING', 'RUNNING', 'WAITING_INPUT', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'REJECTED', 'EXPIRED', 'UNKNOWN')),
	CONSTRAINT "runs_attempt_check" CHECK ("runs"."attempt" > 0)
);
--> statement-breakpoint
CREATE TABLE "task_comments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"author_user_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_comments_body_check" CHECK (btrim("task_comments"."body") <> '')
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"column_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"priority" text DEFAULT 'medium' NOT NULL,
	"position" integer NOT NULL,
	"assignee_user_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "tasks_org_id_key" UNIQUE("org_id","id"),
	CONSTRAINT "tasks_title_check" CHECK (btrim("tasks"."title") <> ''),
	CONSTRAINT "tasks_priority_check" CHECK ("tasks"."priority" in ('low', 'medium', 'high', 'urgent')),
	CONSTRAINT "tasks_version_check" CHECK ("tasks"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"email" text NOT NULL,
	"display_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_adapter_fkey" FOREIGN KEY ("org_id","host_id","adapter_type") REFERENCES "public"."host_adapters"("org_id","host_id","adapter_type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_entries" ADD CONSTRAINT "audit_entries_org_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_columns" ADD CONSTRAINT "board_columns_project_fkey" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commands" ADD CONSTRAINT "commands_run_fkey" FOREIGN KEY ("org_id","host_id","run_id") REFERENCES "public"."runs"("org_id","host_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_org_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "host_adapters" ADD CONSTRAINT "host_adapters_host_fkey" FOREIGN KEY ("org_id","host_id") REFERENCES "public"."hosts"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "host_credentials" ADD CONSTRAINT "host_credentials_host_fkey" FOREIGN KEY ("org_id","host_id") REFERENCES "public"."hosts"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "host_repo_bindings" ADD CONSTRAINT "host_repo_bindings_host_fkey" FOREIGN KEY ("org_id","host_id") REFERENCES "public"."hosts"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "host_repo_bindings" ADD CONSTRAINT "host_repo_bindings_repository_fkey" FOREIGN KEY ("org_id","repository_id") REFERENCES "public"."repositories"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosts" ADD CONSTRAINT "hosts_org_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosts" ADD CONSTRAINT "hosts_owner_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_org_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_event_cursors" ADD CONSTRAINT "org_event_cursors_org_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_org_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_members" ADD CONSTRAINT "organization_members_user_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_org_fkey" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_project_fkey" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_refs" ADD CONSTRAINT "review_refs_task_fkey" FOREIGN KEY ("org_id","task_id") REFERENCES "public"."tasks"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_refs" ADD CONSTRAINT "review_refs_run_fkey" FOREIGN KEY ("org_id","task_id","run_id") REFERENCES "public"."runs"("org_id","task_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_refs" ADD CONSTRAINT "review_refs_repository_fkey" FOREIGN KEY ("org_id","repository_id") REFERENCES "public"."repositories"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_task_fkey" FOREIGN KEY ("org_id","task_id") REFERENCES "public"."tasks"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_host_fkey" FOREIGN KEY ("org_id","host_id") REFERENCES "public"."hosts"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_agent_session_fkey" FOREIGN KEY ("org_id","host_id","agent_session_id") REFERENCES "public"."agent_sessions"("org_id","host_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_task_fkey" FOREIGN KEY ("org_id","task_id") REFERENCES "public"."tasks"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_author_fkey" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_column_fkey" FOREIGN KEY ("org_id","project_id","column_id") REFERENCES "public"."board_columns"("org_id","project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_assignee_fkey" FOREIGN KEY ("org_id","assignee_user_id") REFERENCES "public"."organization_members"("org_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_entries_org_idx" ON "audit_entries" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "commands_run_idx" ON "commands" USING btree ("org_id","host_id","run_id");--> statement-breakpoint
CREATE INDEX "commands_pending_idx" ON "commands" USING btree ("org_id","host_id","created_at") WHERE "commands"."state" in ('queued', 'leased', 'acknowledged', 'executing');--> statement-breakpoint
CREATE INDEX "host_credentials_host_idx" ON "host_credentials" USING btree ("org_id","host_id");--> statement-breakpoint
CREATE INDEX "host_repo_bindings_repository_idx" ON "host_repo_bindings" USING btree ("org_id","repository_id");--> statement-breakpoint
CREATE INDEX "hosts_owner_idx" ON "hosts" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "hosts_last_seen_idx" ON "hosts" USING btree ("org_id","last_seen_at");--> statement-breakpoint
CREATE INDEX "invitations_org_idx" ON "invitations" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "organization_members_user_idx" ON "organization_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "review_refs_run_idx" ON "review_refs" USING btree ("org_id","task_id","run_id");--> statement-breakpoint
CREATE INDEX "review_refs_repository_idx" ON "review_refs" USING btree ("org_id","repository_id");--> statement-breakpoint
CREATE UNIQUE INDEX "runs_one_active_per_task_key" ON "runs" USING btree ("task_id") WHERE "runs"."state" in ('QUEUED', 'DISPATCHED', 'STARTING', 'RUNNING', 'WAITING_INPUT', 'UNKNOWN');--> statement-breakpoint
CREATE INDEX "runs_agent_session_idx" ON "runs" USING btree ("org_id","host_id","agent_session_id");--> statement-breakpoint
CREATE INDEX "task_comments_task_idx" ON "task_comments" USING btree ("org_id","task_id","created_at");--> statement-breakpoint
CREATE INDEX "tasks_board_idx" ON "tasks" USING btree ("org_id","project_id","column_id","position");--> statement-breakpoint
CREATE INDEX "tasks_assignee_idx" ON "tasks" USING btree ("org_id","assignee_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_key" ON "users" USING btree (lower("email"));