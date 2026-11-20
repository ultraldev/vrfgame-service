ALTER TABLE "wallet" DROP CONSTRAINT "wallet_balance_nonnegative_check";--> statement-breakpoint
ALTER TABLE "wallet_transaction" DROP CONSTRAINT "wallet_transaction_amount_nonnegative_check";--> statement-breakpoint
ALTER TABLE "wallet_transaction" DROP CONSTRAINT "wallet_transaction_type_check";--> statement-breakpoint
ALTER TABLE "crypto_withdrawal" DROP CONSTRAINT "crypto_withdrawal_wallet_id_wallet_id_fk";
--> statement-breakpoint
DROP INDEX "payment_webhook_event_provider_event_idx";--> statement-breakpoint
ALTER TABLE "payment_webhook_event" ADD COLUMN "attempt_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payment_webhook_event" ADD COLUMN "claim_token" text;--> statement-breakpoint
ALTER TABLE "payment_webhook_event" ADD COLUMN "claimed_at" timestamp;--> statement-breakpoint
ALTER TABLE "wallet_transaction" ADD COLUMN "locked_amount" bigint;--> statement-breakpoint
ALTER TABLE "crypto_withdrawal" ADD CONSTRAINT "crypto_withdrawal_wallet_id_wallet_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."wallet"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_transaction" ADD CONSTRAINT "wallet_transaction_amount_check" CHECK (("wallet_transaction"."type" = 'settle' and "wallet_transaction"."amount" >= 0) or ("wallet_transaction"."type" <> 'settle' and "wallet_transaction"."amount" > 0));--> statement-breakpoint
ALTER TABLE "wallet_transaction" ADD CONSTRAINT "wallet_transaction_locked_amount_check" CHECK ("wallet_transaction"."locked_amount" is null or "wallet_transaction"."locked_amount" > 0);--> statement-breakpoint
ALTER TABLE "wallet_transaction" ADD CONSTRAINT "wallet_transaction_locked_amount_type_check" CHECK ("wallet_transaction"."type" = 'settle' or "wallet_transaction"."locked_amount" is null);--> statement-breakpoint
ALTER TABLE "wallet_transaction" ADD CONSTRAINT "wallet_transaction_balance_after_check" CHECK ("wallet_transaction"."balance_after" >= 0 or "wallet_transaction"."reference_type" = 'deposit_refund');--> statement-breakpoint
ALTER TABLE "wallet_transaction" ADD CONSTRAINT "wallet_transaction_type_check" CHECK ("wallet_transaction"."type" in ('debit', 'credit', 'lock', 'unlock', 'settle', 'chargeback'));