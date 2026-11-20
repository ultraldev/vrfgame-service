ALTER TABLE "case_open" ALTER COLUMN "seed_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "case_open" ADD COLUMN "battle_id" text;--> statement-breakpoint
CREATE INDEX "case_open_battle_id_idx" ON "case_open" USING btree ("battle_id");