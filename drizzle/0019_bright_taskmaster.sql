CREATE TABLE "promotion_grant" (
	"amount" bigint NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"currency_code" text NOT NULL,
	"grant_type" text NOT NULL,
	"granted_at" timestamp DEFAULT now() NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"metadata" jsonb,
	"reference_id" text NOT NULL,
	"user_id" text NOT NULL,
	"wallet_transaction_id" text,
	CONSTRAINT "promotion_grant_amount_check" CHECK ("promotion_grant"."amount" >= 0),
	CONSTRAINT "promotion_grant_type_check" CHECK ("promotion_grant"."grant_type" in ('new_user_deposit_bonus', 'new_user_cashback', 'new_user_leaderboard_bonus', 'wagering_bonus'))
);
--> statement-breakpoint
ALTER TABLE "promotion_grant" ADD CONSTRAINT "promotion_grant_currency_code_currency_code_fk" FOREIGN KEY ("currency_code") REFERENCES "public"."currency"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_grant" ADD CONSTRAINT "promotion_grant_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "promotion_grant_user_type_reference_idx" ON "promotion_grant" USING btree ("user_id","grant_type","reference_id");--> statement-breakpoint
CREATE INDEX "promotion_grant_user_type_granted_idx" ON "promotion_grant" USING btree ("user_id","grant_type","granted_at");--> statement-breakpoint
CREATE INDEX "promotion_grant_type_reference_idx" ON "promotion_grant" USING btree ("grant_type","reference_id");