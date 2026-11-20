ALTER TABLE "user_risk_limit" ADD COLUMN "daily_deposit_cap" bigint;--> statement-breakpoint
ALTER TABLE "user_risk_limit" ADD COLUMN "daily_withdraw_cap" bigint;--> statement-breakpoint
ALTER TABLE "user_risk_limit" ADD CONSTRAINT "user_risk_limit_daily_deposit_check" CHECK ("user_risk_limit"."daily_deposit_cap" is null or "user_risk_limit"."daily_deposit_cap" > 0);--> statement-breakpoint
ALTER TABLE "user_risk_limit" ADD CONSTRAINT "user_risk_limit_daily_withdraw_check" CHECK ("user_risk_limit"."daily_withdraw_cap" is null or "user_risk_limit"."daily_withdraw_cap" > 0);