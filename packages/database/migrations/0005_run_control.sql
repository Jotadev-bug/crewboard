CREATE TABLE "host_control_grants" (
	"org_id" uuid NOT NULL,
	"host_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"repository_ref" text NOT NULL,
	"allowed" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "host_control_grants_pkey" PRIMARY KEY("org_id","host_id","user_id","repository_ref"),
	CONSTRAINT "host_control_grants_repository_ref_check" CHECK ("host_control_grants"."repository_ref" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
	CONSTRAINT "host_control_grants_allowed_check" CHECK (cardinality("host_control_grants"."allowed") > 0 and "host_control_grants"."allowed" <@ array['launch_agent', 'send_message', 'cancel_agent'])
);
--> statement-breakpoint
ALTER TABLE "hosts" ADD COLUMN "control" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "adapter_type" text NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "repository_ref" text NOT NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD COLUMN "agent_type" text NOT NULL;--> statement-breakpoint
ALTER TABLE "host_control_grants" ADD CONSTRAINT "host_control_grants_host_fkey" FOREIGN KEY ("org_id","host_id") REFERENCES "public"."hosts"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "host_control_grants" ADD CONSTRAINT "host_control_grants_member_fkey" FOREIGN KEY ("org_id","user_id") REFERENCES "public"."organization_members"("org_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "host_control_grants_member_idx" ON "host_control_grants" USING btree ("org_id","user_id");--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_adapter_fkey" FOREIGN KEY ("org_id","host_id","adapter_type") REFERENCES "public"."host_adapters"("org_id","host_id","adapter_type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "runs_one_active_per_session_key" ON "runs" USING btree ("org_id","agent_session_id") WHERE "runs"."state" in ('QUEUED', 'DISPATCHED', 'STARTING', 'RUNNING', 'WAITING_INPUT', 'UNKNOWN');--> statement-breakpoint
ALTER TABLE "hosts" ADD CONSTRAINT "hosts_control_check" CHECK (jsonb_typeof("hosts"."control") = 'array');--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_repository_ref_check" CHECK ("runs"."repository_ref" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$');--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_agent_type_check" CHECK ("runs"."agent_type" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$');