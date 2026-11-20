CREATE TABLE "case_battle" (
	"cancelled_at" timestamp,
	"cases" jsonb NOT NULL,
	"client_seed" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"created_by_user_id" text NOT NULL,
	"currency" text NOT NULL,
	"entry_amount" bigint NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"idempotency_key" text NOT NULL,
	"invite_token" text,
	"locked_at" timestamp,
	"mode" text NOT NULL,
	"rake_bps" integer DEFAULT 0 NOT NULL,
	"request_hash" text NOT NULL,
	"round_count" integer NOT NULL,
	"round_duration_ms" integer NOT NULL,
	"server_seed" text,
	"server_seed_hash" text,
	"settled_at" timestamp,
	"slot_count" integer NOT NULL,
	"started_at" timestamp,
	"status" text DEFAULT 'waiting' NOT NULL,
	"team_size" integer,
	"total_pot" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"visibility" text DEFAULT 'public' NOT NULL,
	CONSTRAINT "case_battle_status_check" CHECK ("case_battle"."status" in ('waiting', 'locked', 'in_progress', 'settled', 'cancelled')),
	CONSTRAINT "case_battle_mode_check" CHECK ("case_battle"."mode" in ('standard', 'crazy')),
	CONSTRAINT "case_battle_team_size_check" CHECK ("case_battle"."team_size" is null or "case_battle"."team_size" in (2, 3)),
	CONSTRAINT "case_battle_visibility_check" CHECK ("case_battle"."visibility" in ('public', 'private')),
	CONSTRAINT "case_battle_slot_count_check" CHECK ("case_battle"."slot_count" between 2 and 6),
	CONSTRAINT "case_battle_round_count_check" CHECK ("case_battle"."round_count" between 1 and 30),
	CONSTRAINT "case_battle_entry_amount_check" CHECK ("case_battle"."entry_amount" > 0),
	CONSTRAINT "case_battle_total_pot_check" CHECK ("case_battle"."total_pot" >= 0),
	CONSTRAINT "case_battle_rake_bps_check" CHECK ("case_battle"."rake_bps" >= 0 and "case_battle"."rake_bps" <= 5000),
	CONSTRAINT "case_battle_round_duration_check" CHECK ("case_battle"."round_duration_ms" between 500 and 20000)
);
--> statement-breakpoint
CREATE TABLE "case_battle_player" (
	"battle_id" text NOT NULL,
	"client_seed" text NOT NULL,
	"final_value" bigint,
	"id" text PRIMARY KEY NOT NULL,
	"is_bot" boolean DEFAULT false NOT NULL,
	"joined_at" timestamp DEFAULT now() NOT NULL,
	"payout" bigint DEFAULT 0 NOT NULL,
	"rank" integer,
	"seat" integer NOT NULL,
	"total_value" bigint DEFAULT 0 NOT NULL,
	"user_id" text,
	"wallet_id" text NOT NULL,
	CONSTRAINT "case_battle_player_bot_check" CHECK (("case_battle_player"."is_bot" and "case_battle_player"."user_id" is null) or (not "case_battle_player"."is_bot" and "case_battle_player"."user_id" is not null)),
	CONSTRAINT "case_battle_player_seat_check" CHECK ("case_battle_player"."seat" >= 0),
	CONSTRAINT "case_battle_player_value_check" CHECK ("case_battle_player"."total_value" >= 0 and ("case_battle_player"."final_value" is null or "case_battle_player"."final_value" >= 0)),
	CONSTRAINT "case_battle_player_payout_check" CHECK ("case_battle_player"."payout" >= 0),
	CONSTRAINT "case_battle_player_rank_check" CHECK ("case_battle_player"."rank" is null or "case_battle_player"."rank" > 0)
);
--> statement-breakpoint
CREATE TABLE "case_battle_round" (
	"battle_id" text NOT NULL,
	"crate_id" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"nonce" integer NOT NULL,
	"open_id" text,
	"player_id" text NOT NULL,
	"result" jsonb NOT NULL,
	"revealed_at" timestamp,
	"revision_id" text NOT NULL,
	"round_index" integer NOT NULL,
	"seat" integer NOT NULL,
	"value" bigint NOT NULL,
	CONSTRAINT "case_battle_round_value_check" CHECK ("case_battle_round"."value" >= 0),
	CONSTRAINT "case_battle_round_index_check" CHECK ("case_battle_round"."round_index" >= 0 and "case_battle_round"."seat" >= 0 and "case_battle_round"."nonce" >= 0)
);
--> statement-breakpoint
CREATE TABLE "case_battle_settings" (
	"allowed_modes" jsonb DEFAULT '["standard", "crazy"]'::jsonb NOT NULL,
	"bot_enabled" boolean DEFAULT false NOT NULL,
	"id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"lobby_seeder_crate_slugs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"lobby_seeder_rooms" integer DEFAULT 0 NOT NULL,
	"max_rounds" integer DEFAULT 10 NOT NULL,
	"max_slots" integer DEFAULT 6 NOT NULL,
	"public_enabled" boolean DEFAULT true NOT NULL,
	"rake_bps" integer DEFAULT 0 NOT NULL,
	"round_duration_ms" integer DEFAULT 3600 NOT NULL,
	"spectators_enabled" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"waiting_timeout_ms" integer DEFAULT 600000 NOT NULL,
	CONSTRAINT "case_battle_settings_rake_check" CHECK ("case_battle_settings"."rake_bps" >= 0 and "case_battle_settings"."rake_bps" <= 5000),
	CONSTRAINT "case_battle_settings_slots_check" CHECK ("case_battle_settings"."max_slots" between 2 and 6),
	CONSTRAINT "case_battle_settings_seeder_check" CHECK ("case_battle_settings"."lobby_seeder_rooms" between 0 and 6),
	CONSTRAINT "case_battle_settings_rounds_check" CHECK ("case_battle_settings"."max_rounds" between 1 and 30),
	CONSTRAINT "case_battle_settings_duration_check" CHECK ("case_battle_settings"."round_duration_ms" between 500 and 20000),
	CONSTRAINT "case_battle_settings_waiting_check" CHECK ("case_battle_settings"."waiting_timeout_ms" between 30000 and 3600000)
);
--> statement-breakpoint
ALTER TABLE "case_battle" ADD CONSTRAINT "case_battle_created_by_user_id_user_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_battle" ADD CONSTRAINT "case_battle_currency_currency_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."currency"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_battle_player" ADD CONSTRAINT "case_battle_player_battle_id_case_battle_id_fk" FOREIGN KEY ("battle_id") REFERENCES "public"."case_battle"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_battle_player" ADD CONSTRAINT "case_battle_player_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_battle_player" ADD CONSTRAINT "case_battle_player_wallet_id_wallet_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."wallet"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_battle_round" ADD CONSTRAINT "case_battle_round_battle_id_case_battle_id_fk" FOREIGN KEY ("battle_id") REFERENCES "public"."case_battle"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_battle_round" ADD CONSTRAINT "case_battle_round_crate_id_crate_id_fk" FOREIGN KEY ("crate_id") REFERENCES "public"."crate"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_battle_round" ADD CONSTRAINT "case_battle_round_open_id_case_open_id_fk" FOREIGN KEY ("open_id") REFERENCES "public"."case_open"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_battle_round" ADD CONSTRAINT "case_battle_round_player_id_case_battle_player_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."case_battle_player"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "case_battle_round" ADD CONSTRAINT "case_battle_round_revision_id_crate_revision_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."crate_revision"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "case_battle_invite_token_idx" ON "case_battle" USING btree ("invite_token") WHERE "case_battle"."invite_token" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "case_battle_idempotency_idx" ON "case_battle" USING btree ("created_by_user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "case_battle_status_created_idx" ON "case_battle" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "case_battle_visibility_status_idx" ON "case_battle" USING btree ("visibility","status");--> statement-breakpoint
CREATE INDEX "case_battle_created_by_idx" ON "case_battle" USING btree ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "case_battle_currency_idx" ON "case_battle" USING btree ("currency");--> statement-breakpoint
CREATE UNIQUE INDEX "case_battle_player_seat_idx" ON "case_battle_player" USING btree ("battle_id","seat");--> statement-breakpoint
CREATE UNIQUE INDEX "case_battle_player_user_idx" ON "case_battle_player" USING btree ("battle_id","user_id") WHERE "case_battle_player"."user_id" is not null;--> statement-breakpoint
CREATE INDEX "case_battle_player_user_joined_idx" ON "case_battle_player" USING btree ("user_id","joined_at");--> statement-breakpoint
CREATE INDEX "case_battle_player_wallet_idx" ON "case_battle_player" USING btree ("wallet_id");--> statement-breakpoint
CREATE UNIQUE INDEX "case_battle_round_cell_idx" ON "case_battle_round" USING btree ("battle_id","round_index","seat");--> statement-breakpoint
CREATE INDEX "case_battle_round_reveal_idx" ON "case_battle_round" USING btree ("battle_id","round_index","revealed_at");--> statement-breakpoint
CREATE INDEX "case_battle_round_player_idx" ON "case_battle_round" USING btree ("player_id");--> statement-breakpoint
CREATE INDEX "case_battle_round_crate_idx" ON "case_battle_round" USING btree ("crate_id");--> statement-breakpoint
CREATE INDEX "case_battle_round_revision_idx" ON "case_battle_round" USING btree ("revision_id");--> statement-breakpoint
CREATE INDEX "case_battle_round_open_idx" ON "case_battle_round" USING btree ("open_id");