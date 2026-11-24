import { domainError } from '@/lib/domain-errors'
import { PUBLIC_ERROR_CODE_SET } from '@/lib/error-codes'

export const RISK_RULE_CODES = [
  'self_excluded',
  'cooling_off',
  'single_bet_cap',
  'daily_bet_cap',
  'weekly_bet_cap',
  'daily_loss_cap',
  'weekly_loss_cap',
  'daily_deposit_cap',
  'daily_withdraw_cap',
  'withdraw_wagering',
] as const

export type RiskRuleCode = (typeof RISK_RULE_CODES)[number]

/**
 * Risk event types that suspend bonus payouts. They are declared once here so
 * the database check constraint, the bonus gate, and ranking settlement cannot
 * drift apart (the gate previously listed types the schema forbade, so it could
 * never match).
 */
export const BONUS_HOLD_RISK_TYPES = [
  'multi_account',
  'collusion',
  'bonus_abuse',
] as const
export type BonusHoldRiskType = (typeof BONUS_HOLD_RISK_TYPES)[number]

export const CHARGEBACK_DEBT_RISK_TYPE = 'chargeback_debt'

export const RISK_LIMIT_KEYS = [
  'singleBetCap',
  'dailyBetCap',
  'weeklyBetCap',
  'dailyLossCap',
  'weeklyLossCap',
  'dailyDepositCap',
  'dailyWithdrawCap',
] as const

export type RiskLimitKey = (typeof RISK_LIMIT_KEYS)[number]

export function riskRejected(code: RiskRuleCode, message: string) {
  return domainError(403, message, { code })
}

export function isRiskRejection(
  error: unknown,
): error is Error & { code: RiskRuleCode; statusCode: 403 } {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    PUBLIC_ERROR_CODE_SET.has(error.code) &&
    'statusCode' in error &&
    error.statusCode === 403
  )
}

export function dayBucket(date: Date) {
  return date.toISOString().slice(0, 10)
}

export function weekBucket(date: Date) {
  const target = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  )
  const day = target.getUTCDay() || 7
  target.setUTCDate(target.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1))
  const week = Math.ceil(
    ((target.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7,
  )
  return `${target.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}
