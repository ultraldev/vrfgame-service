import { and, asc, desc, eq, gte, lt } from 'drizzle-orm'
import type Redis from 'ioredis'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { badRequest, conflict, forbidden, notFound } from '@/lib/domain-errors'
import { formatAmount } from '@/lib/money'
import { publishWalletBalance } from '@/modules/wallet/service'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import { creditPromotionGrantInTransaction } from './grant'
import {
  ClaimDepositBonus,
  NewUserCashback,
  NewUserDepositBonus,
  NewUserLeaderboardBonus,
} from './schema'
import {
  addPromotionWindow,
  computeBpsAmount,
  findDepositBonusPreset,
  isPromotionCurrency,
  newUserActivityStatus,
  NEW_USER_CASHBACK_BPS,
  NEW_USER_CASHBACK_GRANT_TYPE,
  NEW_USER_CASHBACK_WINDOW_MS,
  NEW_USER_DEPOSIT_BONUS_PRESETS,
  NEW_USER_DEPOSIT_GRANT_TYPE,
  NEW_USER_DEPOSIT_PROMOTION_CODE,
  NEW_USER_DEPOSIT_WINDOW_MS,
  NEW_USER_LEADERBOARD_BONUS,
  NEW_USER_LEADERBOARD_CURRENCY,
  NEW_USER_LEADERBOARD_GRANT_TYPE,
} from './util'

const RECENT_DEPOSIT_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000
const RECENT_DEPOSIT_BATCH_SIZE = 200

interface UserRow {
  banned: boolean | null
  createdAt: Date
  fundMode: string
  id: string
}

interface DepositCandidate {
  amount: bigint
  bonusBps: number
  currency: string
  decimals: number
  depositedAt: Date
  transactionId: string
  userId: string
  walletId: string
}

function depositBonusStatus(
  claimed: boolean,
  claimable: boolean,
  now: Date,
  endsAt: Date,
) {
  if (claimed) {
    return 'claimed' as const
  }
  if (claimable) {
    return 'claimable' as const
  }
  return now < endsAt ? ('active' as const) : ('expired' as const)
}

function isPromotionEligible(user: Pick<UserRow, 'banned' | 'fundMode'>) {
  return !user.banned && user.fundMode === 'real'
}

function assertEligible(user: UserRow) {
  if (!isPromotionEligible(user)) {
    throw forbidden('Promotion is not available for this account')
  }
}

async function loadUser(db: Db, userId: string) {
  const user = await db.query.user.findFirst({
    columns: { banned: true, createdAt: true, fundMode: true, id: true },
    where: eq(schema.user.id, userId),
  })
  return user ?? null
}

async function loadGrant(db: Db, userId: string) {
  const grant = await db
    .select({
      amount: schema.promotionGrant.amount,
      currencyCode: schema.promotionGrant.currencyCode,
      decimals: schema.currency.decimals,
      grantedAt: schema.promotionGrant.grantedAt,
    })
    .from(schema.promotionGrant)
    .innerJoin(
      schema.currency,
      eq(schema.currency.code, schema.promotionGrant.currencyCode),
    )
    .where(
      and(
        eq(schema.promotionGrant.userId, userId),
        eq(schema.promotionGrant.grantType, NEW_USER_DEPOSIT_GRANT_TYPE),
        eq(schema.promotionGrant.referenceId, 'initial'),
      ),
    )
    .limit(1)
  return grant[0] ?? null
}

async function loadPromotionRewards(db: Db, userId: string, grantType: string) {
  const rows = await db
    .select({
      amount: schema.promotionGrant.amount,
      currencyCode: schema.promotionGrant.currencyCode,
      decimals: schema.currency.decimals,
      grantedAt: schema.promotionGrant.grantedAt,
    })
    .from(schema.promotionGrant)
    .innerJoin(
      schema.currency,
      eq(schema.currency.code, schema.promotionGrant.currencyCode),
    )
    .where(
      and(
        eq(schema.promotionGrant.userId, userId),
        eq(schema.promotionGrant.grantType, grantType),
      ),
    )
    .orderBy(desc(schema.promotionGrant.grantedAt))

  return rows.map((row) => ({
    amount: formatAmount(row.amount, row.decimals),
    claimedAt: row.grantedAt.toISOString(),
    currency: row.currencyCode,
    decimals: row.decimals,
  }))
}

async function findDepositCandidate(db: Db, user: UserRow) {
  const windowEnd = addPromotionWindow(
    user.createdAt,
    NEW_USER_DEPOSIT_WINDOW_MS,
  )
  const rows = await db
    .select({
      amount: schema.walletTransaction.amount,
      currency: schema.wallet.currency,
      decimals: schema.currency.decimals,
      depositedAt: schema.walletTransaction.createdAt,
      transactionId: schema.walletTransaction.id,
      userId: schema.wallet.userId,
      walletId: schema.wallet.id,
    })
    .from(schema.walletTransaction)
    .innerJoin(
      schema.wallet,
      eq(schema.wallet.id, schema.walletTransaction.walletId),
    )
    .innerJoin(
      schema.currency,
      eq(schema.currency.code, schema.wallet.currency),
    )
    .where(
      and(
        eq(schema.wallet.userId, user.id),
        eq(schema.walletTransaction.referenceType, WALLET_REFERENCES.deposit),
        gte(schema.walletTransaction.createdAt, user.createdAt),
        lt(schema.walletTransaction.createdAt, windowEnd),
      ),
    )
    .orderBy(asc(schema.walletTransaction.createdAt))

  for (const row of rows) {
    if (!isPromotionCurrency(row.currency)) {
      continue
    }
    const preset = findDepositBonusPreset(row.amount, row.decimals)
    if (!preset) {
      continue
    }
    return {
      amount: row.amount,
      bonusBps: preset.bonusBps,
      currency: row.currency,
      decimals: row.decimals,
      depositedAt: row.depositedAt,
      transactionId: row.transactionId,
      userId: row.userId,
      walletId: row.walletId,
    }
  }
  return null
}

async function grantDepositBonus(
  db: Db,
  redis: Pick<Redis, 'publish'>,
  candidate: DepositCandidate,
) {
  const amount = computeBpsAmount(candidate.amount, candidate.bonusBps)
  const result = await db.transaction((tx) =>
    creditPromotionGrantInTransaction(tx, {
      amount,
      currencyCode: candidate.currency,
      grantType: NEW_USER_DEPOSIT_GRANT_TYPE,
      grantedAt: candidate.depositedAt,
      idempotencyKey: `new-user-deposit-bonus:${candidate.userId}`,
      metadata: {
        bonusBps: candidate.bonusBps,
        sourceAmount: candidate.amount.toString(),
        sourceTransactionId: candidate.transactionId,
      },
      referenceId: 'initial',
      referenceType: WALLET_REFERENCES.newUserDepositBonus,
      userId: candidate.userId,
      walletId: candidate.walletId,
    }),
  )

  if (result) {
    await publishWalletBalance(redis, db, candidate.userId, candidate.currency)
  }
  return result
}

async function syncUserDepositBonusById(
  db: Db,
  redis: Pick<Redis, 'publish'>,
  userId: string,
) {
  const user = await loadUser(db, userId)
  if (!user || !isPromotionEligible(user)) {
    return false
  }
  if (await loadGrant(db, userId)) {
    return false
  }
  const candidate = await findDepositCandidate(db, user)
  return candidate
    ? Boolean(await grantDepositBonus(db, redis, candidate))
    : false
}

export async function getNewUserDepositBonus(db: Db, userId?: string) {
  if (!userId) {
    return NewUserDepositBonus.parse({
      claimedAt: null,
      code: NEW_USER_DEPOSIT_PROMOTION_CODE,
      endsAt: null,
      presets: [...NEW_USER_DEPOSIT_BONUS_PRESETS],
      registeredAt: null,
      rewards: [],
      status: 'signed_out',
    })
  }

  const user = await loadUser(db, userId)
  if (!user) {
    throw notFound('User not found')
  }
  if (!isPromotionEligible(user)) {
    return NewUserDepositBonus.parse({
      claimedAt: null,
      code: NEW_USER_DEPOSIT_PROMOTION_CODE,
      endsAt: null,
      presets: [...NEW_USER_DEPOSIT_BONUS_PRESETS],
      registeredAt: user.createdAt.toISOString(),
      rewards: [],
      status: 'unavailable',
    })
  }

  // Reading a promotion must not move money. Grants are created by the explicit
  // claim endpoint or by the deposit-sync runtime; this endpoint only reports.
  const grant = await loadGrant(db, userId)
  const candidate = grant ? null : await findDepositCandidate(db, user)
  const endsAt = addPromotionWindow(user.createdAt, NEW_USER_DEPOSIT_WINDOW_MS)
  const now = new Date()
  const status = depositBonusStatus(
    Boolean(grant),
    Boolean(candidate),
    now,
    endsAt,
  )

  return NewUserDepositBonus.parse({
    claimedAt: grant?.grantedAt.toISOString() ?? null,
    code: NEW_USER_DEPOSIT_PROMOTION_CODE,
    endsAt: endsAt.toISOString(),
    presets: [...NEW_USER_DEPOSIT_BONUS_PRESETS],
    registeredAt: user.createdAt.toISOString(),
    rewards: grant
      ? [
          {
            amount: formatAmount(grant.amount, grant.decimals),
            claimedAt: grant.grantedAt.toISOString(),
            currency: grant.currencyCode,
            decimals: grant.decimals,
          },
        ]
      : [],
    status,
  })
}

export async function getNewUserCashback(db: Db, userId?: string) {
  if (!userId) {
    return NewUserCashback.parse({
      bonusBps: NEW_USER_CASHBACK_BPS,
      code: 'new-user-cashback',
      endsAt: null,
      rewards: [],
      status: 'signed_out',
    })
  }

  const user = await loadUser(db, userId)
  if (!user) {
    throw notFound('User not found')
  }
  const endsAt = addPromotionWindow(user.createdAt, NEW_USER_CASHBACK_WINDOW_MS)
  const rewards = await loadPromotionRewards(
    db,
    userId,
    NEW_USER_CASHBACK_GRANT_TYPE,
  )
  return NewUserCashback.parse({
    bonusBps: NEW_USER_CASHBACK_BPS,
    code: 'new-user-cashback',
    endsAt: endsAt.toISOString(),
    rewards,
    status: newUserActivityStatus(
      isPromotionEligible(user),
      new Date(),
      endsAt,
    ),
  })
}

export async function getNewUserLeaderboardBonus(db: Db, userId?: string) {
  if (!userId) {
    return NewUserLeaderboardBonus.parse({
      bonusAmount: NEW_USER_LEADERBOARD_BONUS,
      code: 'new-user-leaderboard-bonus',
      currency: NEW_USER_LEADERBOARD_CURRENCY,
      endsAt: null,
      rewards: [],
      status: 'signed_out',
    })
  }

  const user = await loadUser(db, userId)
  if (!user) {
    throw notFound('User not found')
  }
  const endsAt = addPromotionWindow(user.createdAt, NEW_USER_CASHBACK_WINDOW_MS)
  const rewards = await loadPromotionRewards(
    db,
    userId,
    NEW_USER_LEADERBOARD_GRANT_TYPE,
  )
  return NewUserLeaderboardBonus.parse({
    bonusAmount: NEW_USER_LEADERBOARD_BONUS,
    code: 'new-user-leaderboard-bonus',
    currency: NEW_USER_LEADERBOARD_CURRENCY,
    endsAt: endsAt.toISOString(),
    rewards,
    status: newUserActivityStatus(
      isPromotionEligible(user),
      new Date(),
      endsAt,
    ),
  })
}

export async function claimNewUserDepositBonus(
  db: Db,
  redis: Pick<Redis, 'publish'>,
  userId: string,
) {
  const user = await loadUser(db, userId)
  if (!user) {
    throw notFound('User not found')
  }
  assertEligible(user)

  const existing = await loadGrant(db, userId)
  if (existing) {
    return ClaimDepositBonus.parse({
      alreadyClaimed: true,
      amount: formatAmount(existing.amount, existing.decimals),
      claimedAt: existing.grantedAt.toISOString(),
      currency: existing.currencyCode,
    })
  }

  const candidate = await findDepositCandidate(db, user)
  if (!candidate) {
    const endsAt = addPromotionWindow(
      user.createdAt,
      NEW_USER_DEPOSIT_WINDOW_MS,
    )
    throw badRequest(
      new Date() >= endsAt
        ? 'The new-user deposit bonus window has ended'
        : 'No qualifying new-user deposit found',
    )
  }

  const grant = await grantDepositBonus(db, redis, candidate)
  if (!grant) {
    const replay = await loadGrant(db, userId)
    if (!replay) {
      throw conflict('Deposit bonus claim conflicted')
    }
    return ClaimDepositBonus.parse({
      alreadyClaimed: true,
      amount: formatAmount(replay.amount, replay.decimals),
      claimedAt: replay.grantedAt.toISOString(),
      currency: replay.currencyCode,
    })
  }

  return ClaimDepositBonus.parse({
    alreadyClaimed: false,
    amount: formatAmount(grant.amount, candidate.decimals),
    claimedAt: grant.grantedAt.toISOString(),
    currency: candidate.currency,
  })
}

export async function syncRecentDeposits(
  db: Db,
  redis: Pick<Redis, 'publish'>,
) {
  const userIds = await db
    .select({ userId: schema.wallet.userId })
    .from(schema.walletTransaction)
    .innerJoin(
      schema.wallet,
      eq(schema.wallet.id, schema.walletTransaction.walletId),
    )
    .where(
      and(
        eq(schema.walletTransaction.referenceType, WALLET_REFERENCES.deposit),
        gte(
          schema.walletTransaction.createdAt,
          new Date(Date.now() - RECENT_DEPOSIT_LOOKBACK_MS),
        ),
      ),
    )
    .groupBy(schema.wallet.userId)
    .limit(RECENT_DEPOSIT_BATCH_SIZE)

  let granted = 0
  for (const row of userIds) {
    try {
      if (await syncUserDepositBonusById(db, redis, row.userId)) {
        granted += 1
      }
    } catch {
      // A failed sync is retried on the next runtime tick. It must not block
      // other users or fail the source deposit.
    }
  }
  return { attempted: userIds.length, granted }
}
