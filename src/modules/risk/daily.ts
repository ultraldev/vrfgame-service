import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm'

import * as schema from '@/db/schema'
import { advisoryLock, LOCK_KEYS } from '@/lib/locks'
import type { WalletTransaction } from '@/modules/wallet/ledger'

import { stricterLimit } from './limit-utils'
import { riskRejected } from './util'

const WITHDRAW_OCCUPYING_STATUSES = [
  'pending_review',
  'queued',
  'submitting',
  'submit_unconfirmed',
  'processing',
  'pending_approval',
  'succeeded',
] as const

function utcDayRange(now = new Date()) {
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  )
  return {
    end: new Date(start.getTime() + 86_400_000),
    start,
  }
}

async function sumDailyDeposits(
  tx: WalletTransaction,
  userId: string,
  currency: string,
) {
  const { start, end } = utcDayRange()
  const [crypto] = await tx
    .select({
      total: sql<string>`coalesce(sum(coalesce(${schema.cryptoDeposit.actualAmount}, ${schema.cryptoDeposit.expectedAmount})), 0)::text`,
    })
    .from(schema.cryptoDeposit)
    .where(
      and(
        eq(schema.cryptoDeposit.userId, userId),
        eq(schema.cryptoDeposit.currencyCode, currency),
        eq(schema.cryptoDeposit.status, 'succeeded'),
        gte(schema.cryptoDeposit.createdAt, start),
        lt(schema.cryptoDeposit.createdAt, end),
      ),
    )
  const [fiat] = await tx
    .select({
      total: sql<string>`coalesce(sum(${schema.fiatOrder.amount}), 0)::text`,
    })
    .from(schema.fiatOrder)
    .where(
      and(
        eq(schema.fiatOrder.userId, userId),
        eq(schema.fiatOrder.currencyCode, currency),
        eq(schema.fiatOrder.type, 'deposit'),
        eq(schema.fiatOrder.status, 'succeeded'),
        gte(schema.fiatOrder.createdAt, start),
        lt(schema.fiatOrder.createdAt, end),
      ),
    )
  return BigInt(crypto?.total ?? '0') + BigInt(fiat?.total ?? '0')
}

async function sumDailyWithdrawals(
  tx: WalletTransaction,
  userId: string,
  currency: string,
) {
  const { start, end } = utcDayRange()
  const [crypto] = await tx
    .select({
      total: sql<string>`coalesce(sum(${schema.cryptoWithdrawal.amount}), 0)::text`,
    })
    .from(schema.cryptoWithdrawal)
    .where(
      and(
        eq(schema.cryptoWithdrawal.userId, userId),
        eq(schema.cryptoWithdrawal.currencyCode, currency),
        inArray(schema.cryptoWithdrawal.status, [
          ...WITHDRAW_OCCUPYING_STATUSES,
        ]),
        gte(schema.cryptoWithdrawal.createdAt, start),
        lt(schema.cryptoWithdrawal.createdAt, end),
      ),
    )
  const [fiat] = await tx
    .select({
      total: sql<string>`coalesce(sum(${schema.fiatOrder.amount}), 0)::text`,
    })
    .from(schema.fiatOrder)
    .where(
      and(
        eq(schema.fiatOrder.userId, userId),
        eq(schema.fiatOrder.currencyCode, currency),
        eq(schema.fiatOrder.type, 'payout'),
        inArray(schema.fiatOrder.status, [...WITHDRAW_OCCUPYING_STATUSES]),
        gte(schema.fiatOrder.createdAt, start),
        lt(schema.fiatOrder.createdAt, end),
      ),
    )
  return BigInt(crypto?.total ?? '0') + BigInt(fiat?.total ?? '0')
}

export async function assertDepositWithinDailyLimitInTransaction(
  tx: WalletTransaction,
  userId: string,
  currency: string,
  amount: bigint,
) {
  if (amount <= 0n) {
    return
  }
  await advisoryLock(tx, LOCK_KEYS.depositLimit(userId, currency))
  const limits = await tx.query.userRiskLimit.findMany({
    where: and(
      eq(schema.userRiskLimit.userId, userId),
      eq(schema.userRiskLimit.currency, currency),
    ),
  })
  const cap = stricterLimit(limits, 'dailyDepositCap')
  if (cap === null) {
    return
  }
  if ((await sumDailyDeposits(tx, userId, currency)) + amount > cap) {
    throw riskRejected(
      'daily_deposit_cap',
      'You have reached your daily deposit limit',
    )
  }
}

export async function assertWithdrawalWithinDailyLimitInTransaction(
  tx: WalletTransaction,
  userId: string,
  currency: string,
  amount: bigint,
) {
  if (amount <= 0n) {
    return
  }
  await advisoryLock(tx, LOCK_KEYS.withdrawLimit(userId, currency))
  const limits = await tx.query.userRiskLimit.findMany({
    where: and(
      eq(schema.userRiskLimit.userId, userId),
      eq(schema.userRiskLimit.currency, currency),
    ),
  })
  const cap = stricterLimit(limits, 'dailyWithdrawCap')
  if (cap === null) {
    return
  }
  if ((await sumDailyWithdrawals(tx, userId, currency)) + amount > cap) {
    throw riskRejected(
      'daily_withdraw_cap',
      'You have reached your daily withdrawal limit',
    )
  }
}
