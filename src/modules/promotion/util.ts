import { floorBps } from '@/lib/money'

export const NEW_USER_DEPOSIT_WINDOW_MS = 2 * 60 * 60 * 1000
export const NEW_USER_CASHBACK_WINDOW_MS = 72 * 60 * 60 * 1000
export const NEW_USER_CASHBACK_BPS = 200
export const NEW_USER_LEADERBOARD_BONUS = '3'
export const NEW_USER_LEADERBOARD_CURRENCY = 'USDT'
export const NEW_USER_CASHBACK_GRANT_TYPE = 'new_user_cashback'
export const NEW_USER_LEADERBOARD_GRANT_TYPE = 'new_user_leaderboard_bonus'
export const NEW_USER_PROMOTION_CURRENCIES = ['USD', 'USDT'] as const
export const NEW_USER_DEPOSIT_BONUS_PRESETS = [
  { amount: '10', bonusBps: 500 },
  { amount: '20', bonusBps: 800 },
  { amount: '50', bonusBps: 1000 },
] as const

export const NEW_USER_DEPOSIT_GRANT_TYPE = 'new_user_deposit_bonus'
export const NEW_USER_DEPOSIT_PROMOTION_CODE = 'new-user-deposit-bonus'
export function addPromotionWindow(start: Date, windowMs: number) {
  return new Date(start.getTime() + windowMs)
}

export function isWithinPromotionWindow(
  registeredAt: Date,
  occurredAt: Date,
  windowMs: number,
) {
  const start = registeredAt.getTime()
  const end = start + windowMs
  const at = occurredAt.getTime()
  return at >= start && at < end
}

export function newUserActivityStatus(
  eligible: boolean,
  now: Date,
  endsAt: Date,
) {
  if (!eligible) {
    return 'unavailable' as const
  }
  return now < endsAt ? ('active' as const) : ('expired' as const)
}

export function isPromotionCurrency(currency: string) {
  return NEW_USER_PROMOTION_CURRENCIES.some(
    (promotionCurrency) => promotionCurrency === currency,
  )
}

export function findDepositBonusPreset(amount: bigint, decimals: number) {
  const factor = 10n ** BigInt(decimals)
  return NEW_USER_DEPOSIT_BONUS_PRESETS.find(
    (preset) => BigInt(preset.amount) * factor === amount,
  )
}

/**
 * Truncating basis-point share, re-exported so promotion call sites keep their
 * domain-specific name while the math lives in the shared money helpers.
 */
export function computeBpsAmount(amount: bigint, bps: number) {
  return floorBps(amount, bps)
}
