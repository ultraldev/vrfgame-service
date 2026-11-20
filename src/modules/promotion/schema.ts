import * as z from 'zod'

import {
  ClaimWageringBonusResponse,
  WageringLadder,
} from '@/modules/bonus/schema'

const DepositBonusPreset = z.object({
  amount: z.string(),
  bonusBps: z.number().int().nonnegative(),
})

export const PromotionReward = z.object({
  amount: z.string(),
  claimedAt: z.iso.datetime(),
  currency: z.string(),
  decimals: z.number().int(),
})

export const NewUserDepositBonus = z.object({
  claimedAt: z.iso.datetime().nullable(),
  code: z.literal('new-user-deposit-bonus'),
  endsAt: z.iso.datetime().nullable(),
  presets: z.array(DepositBonusPreset),
  registeredAt: z.iso.datetime().nullable(),
  rewards: z.array(PromotionReward),
  status: z.enum([
    'active',
    'claimable',
    'claimed',
    'expired',
    'signed_out',
    'unavailable',
  ]),
})

export const ClaimDepositBonus = z.object({
  alreadyClaimed: z.boolean(),
  amount: z.string().nullable(),
  claimedAt: z.iso.datetime().nullable(),
  currency: z.string().nullable(),
})

z.globalRegistry.add(DepositBonusPreset, { id: 'PromotionDepositBonusPreset' })
z.globalRegistry.add(PromotionReward, { id: 'PromotionReward' })
z.globalRegistry.add(NewUserDepositBonus, {
  id: 'NewUserDepositBonus',
})
z.globalRegistry.add(ClaimDepositBonus, { id: 'ClaimDepositBonus' })

export const NewUserCashback = z.object({
  bonusBps: z.number().int().nonnegative(),
  code: z.literal('new-user-cashback'),
  endsAt: z.iso.datetime().nullable(),
  rewards: z.array(PromotionReward),
  status: z.enum(['active', 'expired', 'signed_out', 'unavailable']),
})

export const NewUserLeaderboardBonus = z.object({
  bonusAmount: z.string(),
  code: z.literal('new-user-leaderboard-bonus'),
  currency: z.string(),
  endsAt: z.iso.datetime().nullable(),
  rewards: z.array(PromotionReward),
  status: z.enum(['active', 'expired', 'signed_out', 'unavailable']),
})

export const Promotion = z.union([
  NewUserDepositBonus,
  NewUserCashback,
  NewUserLeaderboardBonus,
  WageringLadder,
])

export const PromotionList = z.object({
  items: z.array(Promotion),
})

export const ClaimPromotionInput = z.union([
  z.object({
    currency: z.string().trim().min(1).max(16).default('USDT'),
    tier: z.number().int().positive().optional(),
  }),
  z.undefined(),
])

export const PromotionClaimParams = z.object({
  promotionCode: z.string().trim().min(1).max(64),
})

export const ClaimPromotionResult = z.union([
  ClaimDepositBonus,
  ClaimWageringBonusResponse,
])

z.globalRegistry.add(NewUserCashback, { id: 'NewUserCashback' })
z.globalRegistry.add(NewUserLeaderboardBonus, {
  id: 'NewUserLeaderboardBonus',
})
z.globalRegistry.add(Promotion, { id: 'PromotionPromotion' })
z.globalRegistry.add(PromotionList, { id: 'PromotionList' })
