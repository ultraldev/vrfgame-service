import { httpErrors } from '@fastify/sensible'
import { and, eq, gt, inArray, isNull, lte, or } from 'drizzle-orm'
import type Redis from 'ioredis'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { currency as findCurrency } from '@/lib/currency'
import { formatAmount, parseAmount } from '@/lib/money'
import { creditPromotionGrantInTransaction } from '@/modules/promotion/service'
import {
  computeBpsAmount,
  isWithinPromotionWindow,
  NEW_USER_CASHBACK_BPS,
  NEW_USER_CASHBACK_WINDOW_MS,
} from '@/modules/promotion/util'
import { getWageringSummary } from '@/modules/risk/wagering'
import type { QueryDatabase } from '@/modules/risk/wagering'
import { ensureWallet, publishWalletBalance } from '@/modules/wallet/service'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import {
  annotateWageringBonusTiers,
  canonicalWageringBonusCurrency,
  findWageringBonusTier,
  nextWageringBonusTier,
  WAGERING_BONUS_CURRENCY,
} from './util'
import type { WageringBonusTier } from './util'

const WAGERING_BONUS_GRANT_TYPE = 'wagering_bonus'
const NEW_USER_CASHBACK_GRANT_TYPE = 'new_user_cashback'
const BONUS_HOLD_TYPES = ['multi_account', 'collusion', 'bonus_abuse'] as const

async function loadUser(db: Db, userId: string) {
  return (
    (await db.query.user.findFirst({
      columns: { banned: true, createdAt: true, fundMode: true },
      where: eq(schema.user.id, userId),
    })) ?? null
  )
}

function loadWageringGrant(
  db: Pick<Db, 'query'>,
  userId: string,
  tier: number,
) {
  return db.query.promotionGrant.findFirst({
    where: and(
      eq(schema.promotionGrant.userId, userId),
      eq(schema.promotionGrant.grantType, WAGERING_BONUS_GRANT_TYPE),
      eq(schema.promotionGrant.referenceId, `tier:${tier}`),
    ),
  })
}

async function assertEligible(db: Db, userId: string) {
  const user = await loadUser(db, userId)
  if (!user) {
    throw httpErrors.notFound('User not found')
  }
  if (user.banned || user.fundMode !== 'real') {
    throw httpErrors.forbidden(
      'Bonus claims are not available for this account',
    )
  }

  const now = new Date()
  const exclusion = await db.query.userExclusion.findFirst({
    where: and(
      eq(schema.userExclusion.userId, userId),
      eq(schema.userExclusion.active, true),
      lte(schema.userExclusion.startsAt, now),
      or(
        isNull(schema.userExclusion.expiresAt),
        gt(schema.userExclusion.expiresAt, now),
      ),
    ),
  })
  if (exclusion) {
    throw httpErrors.forbidden(
      'Bonus claims are unavailable while an account restriction is active',
    )
  }

  const risk = await db.query.riskEvent.findFirst({
    where: and(
      eq(schema.riskEvent.userId, userId),
      eq(schema.riskEvent.status, 'open'),
      inArray(schema.riskEvent.type, [...BONUS_HOLD_TYPES]),
    ),
  })
  if (risk) {
    throw httpErrors.forbidden('Bonus claims are on hold pending a risk review')
  }

  const deposit = await db
    .select({ id: schema.walletTransaction.id })
    .from(schema.walletTransaction)
    .innerJoin(
      schema.wallet,
      eq(schema.wallet.id, schema.walletTransaction.walletId),
    )
    .where(
      and(
        eq(schema.wallet.userId, userId),
        eq(schema.walletTransaction.referenceType, WALLET_REFERENCES.deposit),
        inArray(schema.wallet.currency, ['USD', 'USDT']),
      ),
    )
    .limit(1)
  if (deposit.length === 0) {
    throw httpErrors.forbidden('A USD or USDT deposit is required')
  }
  return user
}

async function loadWagered(
  db: QueryDatabase,
  userId: string,
  decimals: number,
) {
  const summary = await getWageringSummary(
    db,
    userId,
    WAGERING_BONUS_CURRENCY,
    {
      ratio: 0,
      reportingCurrency: WAGERING_BONUS_CURRENCY,
    },
  )
  return parseAmount(summary.wageringAmount, decimals)
}

async function loadClaimedTiers(db: Db, userId: string) {
  const rows = await db.query.promotionGrant.findMany({
    columns: { referenceId: true },
    where: and(
      eq(schema.promotionGrant.userId, userId),
      eq(schema.promotionGrant.grantType, WAGERING_BONUS_GRANT_TYPE),
    ),
  })
  return new Set(
    rows.flatMap((row) => {
      const tier = Number(row.referenceId.replace(/^tier:/u, ''))
      return Number.isInteger(tier) && tier > 0 ? [tier] : []
    }),
  )
}

function ladderTier(
  tier: WageringBonusTier,
  decimals: number,
  claimed: ReadonlySet<number>,
  wagered: bigint,
) {
  return {
    amount: formatAmount(tier.amount, decimals),
    claimable: !claimed.has(tier.tier) && wagered >= tier.requiredWagered,
    claimed: claimed.has(tier.tier),
    requiredWagered: formatAmount(tier.requiredWagered, decimals),
    tier: tier.tier,
  }
}

export async function getWageringLadder(
  db: Db,
  userId?: string,
  requestedCurrency?: string,
) {
  const currency = canonicalWageringBonusCurrency(requestedCurrency)
  if (!currency) {
    throw httpErrors.badRequest('Unsupported wagering bonus currency')
  }
  const active = await findCurrency(db, currency)
  if (!userId) {
    const next = nextWageringBonusTier(0n, new Set())
    return {
      cashbackBps: NEW_USER_CASHBACK_BPS,
      cashbackEligible: false,
      code: 'wagering-bonus' as const,
      currency,
      nextTier: next
        ? {
            amount: formatAmount(next.amount, active.decimals),
            requiredWagered: formatAmount(
              next.requiredWagered,
              active.decimals,
            ),
            tier: next.tier,
          }
        : null,
      tiers: annotateWageringBonusTiers(0n, new Set()).map((tier) => ({
        amount: formatAmount(tier.amount, active.decimals),
        claimable: false,
        claimed: false,
        requiredWagered: formatAmount(tier.requiredWagered, active.decimals),
        tier: tier.tier,
      })),
      wagered: formatAmount(0n, active.decimals),
    }
  }

  const user = await loadUser(db, userId)
  if (!user) {
    throw httpErrors.notFound('User not found')
  }
  const wagered = await loadWagered(db, userId, active.decimals)
  const claimed = await loadClaimedTiers(db, userId)
  const next = nextWageringBonusTier(wagered, claimed)
  const cashbackEligible =
    user.fundMode === 'real' &&
    isWithinPromotionWindow(
      user.createdAt,
      new Date(),
      NEW_USER_CASHBACK_WINDOW_MS,
    )
  return {
    cashbackBps: NEW_USER_CASHBACK_BPS,
    cashbackEligible,
    code: 'wagering-bonus' as const,
    currency,
    nextTier: next
      ? {
          amount: formatAmount(next.amount, active.decimals),
          requiredWagered: formatAmount(next.requiredWagered, active.decimals),
          tier: next.tier,
        }
      : null,
    tiers: annotateWageringBonusTiers(wagered, claimed).map((tier) =>
      ladderTier(tier, active.decimals, claimed, wagered),
    ),
    wagered: formatAmount(wagered, active.decimals),
  }
}

export async function claimWageringBonus(
  db: Db,
  redis: Pick<Redis, 'publish'>,
  userId: string,
  requestedCurrency: string,
  tierNumber: number,
) {
  const currency = canonicalWageringBonusCurrency(requestedCurrency)
  if (!currency) {
    throw httpErrors.badRequest('Unsupported wagering bonus currency')
  }
  const active = await findCurrency(db, currency)
  const tier = findWageringBonusTier(tierNumber)
  if (!tier) {
    throw httpErrors.badRequest(`Unknown wagering bonus tier ${tierNumber}`)
  }
  const user = await assertEligible(db, userId)
  if ((await loadWagered(db, userId, active.decimals)) < tier.requiredWagered) {
    throw httpErrors.badRequest(
      'Wagering requirement for this bonus tier has not been met yet',
    )
  }

  const wallet = await ensureWallet(db, userId, currency)
  const now = new Date()
  const result = await db.transaction(async (tx) => {
    const existing = await loadWageringGrant(tx, userId, tier.tier)
    if (existing) {
      return {
        alreadyClaimed: true,
        amount: existing.amount,
        cashbackAmount: null as bigint | null,
      }
    }

    const wagered = await loadWagered(tx, userId, active.decimals)
    if (wagered < tier.requiredWagered) {
      throw httpErrors.badRequest(
        'Wagering requirement for this bonus tier has not been met yet',
      )
    }
    const base = await creditPromotionGrantInTransaction(tx, {
      amount: tier.amount,
      currencyCode: currency,
      grantType: WAGERING_BONUS_GRANT_TYPE,
      grantedAt: now,
      idempotencyKey: `wagering-bonus:${userId}:${tier.tier}`,
      metadata: {
        requiredWagered: tier.requiredWagered.toString(),
        tier: tier.tier,
      },
      referenceId: `tier:${tier.tier}`,
      referenceType: WALLET_REFERENCES.wageringBonusClaim,
      userId,
      walletId: wallet.id,
    })
    if (!base) {
      const replay = await loadWageringGrant(tx, userId, tier.tier)
      if (!replay) {
        throw httpErrors.conflict('Wagering bonus claim conflicted')
      }
      return {
        alreadyClaimed: true,
        amount: replay.amount,
        cashbackAmount: null,
      }
    }

    let cashbackAmount: bigint | null = null
    if (
      isWithinPromotionWindow(user.createdAt, now, NEW_USER_CASHBACK_WINDOW_MS)
    ) {
      const cashback = computeBpsAmount(tier.amount, NEW_USER_CASHBACK_BPS)
      if (cashback > 0n) {
        const cashbackGrant = await creditPromotionGrantInTransaction(tx, {
          amount: cashback,
          currencyCode: currency,
          grantType: NEW_USER_CASHBACK_GRANT_TYPE,
          grantedAt: now,
          idempotencyKey: `new-user-cashback:${userId}:${tier.tier}`,
          metadata: {
            bonusBps: NEW_USER_CASHBACK_BPS,
            sourceTier: tier.tier,
          },
          referenceId: `wagering-tier:${tier.tier}`,
          referenceType: WALLET_REFERENCES.newUserCashback,
          userId,
          walletId: wallet.id,
        })
        cashbackAmount = cashbackGrant?.amount ?? null
      }
    }

    return { alreadyClaimed: false, amount: tier.amount, cashbackAmount }
  })

  if (!result.alreadyClaimed) {
    await publishWalletBalance(redis, db, userId, currency)
  }
  return {
    alreadyClaimed: result.alreadyClaimed,
    amount: formatAmount(result.amount, active.decimals),
    cashbackAmount:
      result.cashbackAmount === null
        ? null
        : formatAmount(result.cashbackAmount, active.decimals),
    currency,
    tier: tier.tier,
  }
}
