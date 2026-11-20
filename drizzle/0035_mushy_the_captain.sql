ALTER TABLE "media_upload" DROP CONSTRAINT "media_upload_status_check";--> statement-breakpoint
ALTER TABLE "media_upload" ADD COLUMN "attached_at" timestamp;--> statement-breakpoint
ALTER TABLE "media_upload" ADD COLUMN "attached_resource_id" text;--> statement-breakpoint
ALTER TABLE "media_upload" ADD COLUMN "attached_resource_type" text;--> statement-breakpoint
CREATE INDEX "media_upload_attached_resource_idx" ON "media_upload" USING btree ("attached_resource_type","attached_resource_id");--> statement-breakpoint
ALTER TABLE "media_upload" ADD CONSTRAINT "media_upload_status_check" CHECK ("media_upload"."status" in ('ready', 'attached', 'detached', 'deleting'));