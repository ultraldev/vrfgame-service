CREATE TABLE "media_upload" (
	"byte_size" integer NOT NULL,
	"checksum_sha256" text NOT NULL,
	"content_type" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"height" integer NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"purpose" text NOT NULL,
	"status" text DEFAULT 'ready' NOT NULL,
	"storage_key" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"user_id" text,
	"width" integer NOT NULL,
	CONSTRAINT "media_upload_purpose_check" CHECK ("media_upload"."purpose" in ('avatar', 'admin')),
	CONSTRAINT "media_upload_status_check" CHECK ("media_upload"."status" in ('ready', 'attached')),
	CONSTRAINT "media_upload_byte_size_check" CHECK ("media_upload"."byte_size" > 0),
	CONSTRAINT "media_upload_width_check" CHECK ("media_upload"."width" > 0),
	CONSTRAINT "media_upload_height_check" CHECK ("media_upload"."height" > 0),
	CONSTRAINT "media_upload_checksum_check" CHECK ("media_upload"."checksum_sha256" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
ALTER TABLE "media_upload" ADD CONSTRAINT "media_upload_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "media_upload_storage_key_idx" ON "media_upload" USING btree ("storage_key");--> statement-breakpoint
CREATE INDEX "media_upload_user_created_idx" ON "media_upload" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "media_upload_purpose_status_idx" ON "media_upload" USING btree ("purpose","status");