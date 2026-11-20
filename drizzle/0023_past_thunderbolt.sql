CREATE TABLE "acquisition_channel" (
	"created_at" timestamp DEFAULT now() NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_attribution" (
	"attributed_at" timestamp DEFAULT now() NOT NULL,
	"captured_at" timestamp NOT NULL,
	"channel_id" text NOT NULL,
	"fbc" text,
	"fbp" text,
	"metadata" jsonb,
	"user_id" text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
ALTER TABLE "user_exclusion" ADD COLUMN "lifted_at" timestamp;--> statement-breakpoint
ALTER TABLE "user_attribution" ADD CONSTRAINT "user_attribution_channel_id_acquisition_channel_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."acquisition_channel"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_attribution" ADD CONSTRAINT "user_attribution_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "user_attribution_channel_id_idx" ON "user_attribution" USING btree ("channel_id");