CREATE TABLE "admin_audit_log" (
	"action" text NOT NULL,
	"actor_user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"ip_address" text,
	"metadata" jsonb,
	"method" text NOT NULL,
	"path" text NOT NULL,
	"request_id" text,
	"resource_id" text,
	"resource_type" text,
	"status_code" integer NOT NULL,
	"user_agent" text
);
--> statement-breakpoint
CREATE TABLE "platform_exposure" (
	"created_at" timestamp DEFAULT now() NOT NULL,
	"currency_breakdown" jsonb NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"net_exposure" bigint NOT NULL,
	"snapshot_at" timestamp DEFAULT now() NOT NULL,
	"total_active_bets" bigint NOT NULL,
	"total_locked_balance" bigint NOT NULL,
	"total_locked_for_bets" bigint NOT NULL,
	"total_locked_for_withdrawals" bigint NOT NULL,
	"total_locked_other" bigint NOT NULL,
	"total_potential_payout" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "admin_audit_log" ADD CONSTRAINT "admin_audit_log_actor_user_id_user_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_audit_log_created_idx" ON "admin_audit_log" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "admin_audit_log_actor_created_idx" ON "admin_audit_log" USING btree ("actor_user_id","created_at");--> statement-breakpoint
CREATE INDEX "admin_audit_log_resource_created_idx" ON "admin_audit_log" USING btree ("resource_type","resource_id","created_at");--> statement-breakpoint
CREATE INDEX "platform_exposure_snapshot_at_idx" ON "platform_exposure" USING btree ("snapshot_at");