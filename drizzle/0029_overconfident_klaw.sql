ALTER TABLE "risk_event" ADD COLUMN "resolution_reason" text;--> statement-breakpoint
ALTER TABLE "risk_event" ADD COLUMN "resolved_at" timestamp;--> statement-breakpoint
ALTER TABLE "risk_event" ADD COLUMN "resolved_by" text;--> statement-breakpoint
ALTER TABLE "user_exclusion" ADD COLUMN "created_by" text;--> statement-breakpoint
ALTER TABLE "user_exclusion" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "risk_event" ADD CONSTRAINT "risk_event_resolved_by_user_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_exclusion" ADD CONSTRAINT "user_exclusion_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_exclusion_active_created_idx" ON "user_exclusion" USING btree ("active","created_at");