import * as z from 'zod'

const Tier = z.object({
  amount: z.string(),
  claimable: z.boolean(),
  claimed: z.boolean(),
  requiredWagered: z.string(),
  tier: z.number().int().positive(),
})

export const WageringLadderQuery = z.object({
  currency: z.string().trim().min(1).max(16).optional(),
})

export const WageringLadder = z.object({
  cashbackBps: z.number().int().nonnegative(),
  cashbackEligible: z.boolean(),
  code: z.literal('wagering-bonus'),
  currency: z.string(),
  nextTier: z
    .object({
      amount: z.string(),
      requiredWagered: z.string(),
      tier: z.number().int().positive(),
    })
    .nullable(),
  tiers: z.array(Tier),
  wagered: z.string(),
})

export const ClaimWageringBonusResponse = z.object({
  alreadyClaimed: z.boolean(),
  amount: z.string(),
  cashbackAmount: z.string().nullable(),
  currency: z.string(),
  tier: z.number().int().positive(),
})

z.globalRegistry.add(Tier, { id: 'WageringBonusTier' })
z.globalRegistry.add(WageringLadder, { id: 'WageringBonusLadder' })
z.globalRegistry.add(ClaimWageringBonusResponse, {
  id: 'ClaimWageringBonus',
})
