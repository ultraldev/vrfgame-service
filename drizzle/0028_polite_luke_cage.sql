ALTER TABLE "user" ALTER COLUMN "banned" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "game" ALTER COLUMN "is_featured" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "game" ALTER COLUMN "is_hot" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "game" ALTER COLUMN "is_new" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "game" ALTER COLUMN "sort_order" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "game_asset" ALTER COLUMN "sort_order" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_id_currency_idx" ON "wallet" USING btree ("id","currency");--> statement-breakpoint
ALTER TABLE "game_bet" ADD CONSTRAINT "game_bet_wallet_currency_fk" FOREIGN KEY ("wallet_id","currency") REFERENCES "public"."wallet"("id","currency") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crypto_deposit" ADD CONSTRAINT "crypto_deposit_wallet_currency_fk" FOREIGN KEY ("wallet_id","currency_code") REFERENCES "public"."wallet"("id","currency") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crypto_withdrawal" ADD CONSTRAINT "crypto_withdrawal_wallet_currency_fk" FOREIGN KEY ("wallet_id","currency_code") REFERENCES "public"."wallet"("id","currency") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiat_order" ADD CONSTRAINT "fiat_order_wallet_currency_fk" FOREIGN KEY ("wallet_id","currency_code") REFERENCES "public"."wallet"("id","currency") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_webhook_event_provider_event_idx" ON "payment_webhook_event" USING btree ("provider_id","provider_event_id") WHERE "payment_webhook_event"."provider_event_id" is not null;--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_account_type_check" CHECK ("user"."account_type" in ('real', 'demo', 'test'));--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_fund_mode_check" CHECK ("user"."fund_mode" in ('real', 'virtual'));--> statement-breakpoint
ALTER TABLE "user" ADD CONSTRAINT "user_role_check" CHECK ("user"."role" is null or "user"."role" in ('admin', 'user', 'system'));--> statement-breakpoint
ALTER TABLE "currency" ADD CONSTRAINT "currency_code_format_check" CHECK ("currency"."code" ~ '^[A-Z0-9]{2,10}$');--> statement-breakpoint
ALTER TABLE "currency" ADD CONSTRAINT "currency_decimals_check" CHECK ("currency"."decimals" >= 0 and "currency"."decimals" <= 18);--> statement-breakpoint
ALTER TABLE "currency" ADD CONSTRAINT "currency_locale_nonempty_check" CHECK (length(trim("currency"."locale")) > 0);--> statement-breakpoint
ALTER TABLE "currency" ADD CONSTRAINT "currency_symbol_nonempty_check" CHECK (length(trim("currency"."symbol")) > 0);--> statement-breakpoint
ALTER TABLE "currency" ADD CONSTRAINT "currency_type_check" CHECK ("currency"."type" in ('fiat', 'crypto'));--> statement-breakpoint
ALTER TABLE "wallet" ADD CONSTRAINT "wallet_balance_nonnegative_check" CHECK ("wallet"."balance" >= 0);