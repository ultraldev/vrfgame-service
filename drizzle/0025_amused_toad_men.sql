ALTER TABLE "risk_event" DROP CONSTRAINT "risk_event_type_check";--> statement-breakpoint
ALTER TABLE "case_battle_player" ADD COLUMN "payout_capped" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "crypto_withdrawal" ADD COLUMN "submit_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "game_bet_result_round_idx" ON "game_bet" USING btree (("result" ->> 'roundId'));--> statement-breakpoint
ALTER TABLE "crypto_withdrawal" ADD CONSTRAINT "crypto_withdrawal_submit_attempts_check" CHECK ("crypto_withdrawal"."submit_attempts" >= 0);--> statement-breakpoint
ALTER TABLE "risk_event" ADD CONSTRAINT "risk_event_type_check" CHECK ("risk_event"."type" in ('bet_rejected', 'chargeback_debt', 'multi_account', 'collusion', 'bonus_abuse'));