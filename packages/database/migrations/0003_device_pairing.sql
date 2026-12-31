CREATE TABLE "pairing_codes" (
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "pairing_codes_pkey" PRIMARY KEY("org_id","user_id"),
	CONSTRAINT "pairing_codes_code_hash_key" UNIQUE("code_hash"),
	CONSTRAINT "pairing_codes_code_hash_check" CHECK ("pairing_codes"."code_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "hosts" ADD COLUMN "mode" text;--> statement-breakpoint
ALTER TABLE "pairing_codes" ADD CONSTRAINT "pairing_codes_member_fkey" FOREIGN KEY ("org_id","user_id") REFERENCES "public"."organization_members"("org_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosts" ADD CONSTRAINT "hosts_mode_check" CHECK ("hosts"."mode" in ('monitor', 'control'));