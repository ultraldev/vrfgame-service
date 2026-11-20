export const WAGERING_BONUS_CURRENCY = 'USDT'
export const WAGERING_BONUS_TIERS = [
  { amount: 150_000n, requiredWagered: 100_000_000n, tier: 1 },
  { amount: 750_000n, requiredWagered: 500_000_000n, tier: 2 },
  { amount: 3_000_000n, requiredWagered: 2_000_000_000n, tier: 3 },
  { amount: 15_000_000n, requiredWagered: 10_000_000_000n, tier: 4 },
  { amount: 75_000_000n, requiredWagered: 50_000_000_000n, tier: 5 },
] as const

export interface WageringBonusTier {
  amount: bigint
  requiredWagered: bigint
  tier: number
}

export function canonicalWageringBonusCurrency(value?: string) {
  const currency = value?.trim().toUpperCase()
  return !currency || currency === 'USDT' || currency === 'USD'
    ? WAGERING_BONUS_CURRENCY
    : null
}

export function findWageringBonusTier(tier: number) {
  return WAGERING_BONUS_TIERS.find((candidate) => candidate.tier === tier)
}

export function annotateWageringBonusTiers(
  wagered: bigint,
  claimedTiers: ReadonlySet<number>,
) {
  return WAGERING_BONUS_TIERS.map((tier) => ({
    ...tier,
    claimable: !claimedTiers.has(tier.tier) && wagered >= tier.requiredWagered,
    claimed: claimedTiers.has(tier.tier),
  }))
}

export function nextWageringBonusTier(
  wagered: bigint,
  claimedTiers: ReadonlySet<number>,
) {
  const unmet = WAGERING_BONUS_TIERS.filter(
    (tier) => !claimedTiers.has(tier.tier),
  ).toSorted((left, right) => left.tier - right.tier)
  return (
    unmet.find((tier) => wagered < tier.requiredWagered) ?? unmet[0] ?? null
  )
}
