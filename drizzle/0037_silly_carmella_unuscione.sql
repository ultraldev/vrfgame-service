CREATE INDEX "case_open_currency_status_created_idx" ON "case_open" USING btree ("currency","status","created_at");--> statement-breakpoint
CREATE INDEX "game_bet_currency_status_created_idx" ON "game_bet" USING btree ("currency","status","created_at");--> statement-breakpoint
CREATE INDEX "game_bet_user_status_currency_idx" ON "game_bet" USING btree ("user_id","status","currency");--> statement-breakpoint
CREATE INDEX "raffle_entry_currency_refunded_created_idx" ON "raffle_entry" USING btree ("currency","refunded","created_at");