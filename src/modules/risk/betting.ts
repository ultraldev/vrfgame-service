import { randomUUID } from 'node:crypto'

import { and, eq, gt, isNull, lte, or, sql } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import { advisoryLock, LOCK_KEYS } from '@/lib/locks'
import type { WalletTransaction } from '@/modules/wallet/ledger'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import { assertNoActiveExclusion } from './guards'
import { stricterLimit } from './limit-utils'
import { dayBucket, riskRejected, weekBucket } from './util'
import type { RiskRuleCode } from './util'

async function incrementCounter(
  tx: WalletTransaction,
  userId: string,
  currency: string,
  window: 'day' | 'week',
  bucket: string,
  wagered: bigint,
  payout: bigint,
) {
  const [counter] = await tx
    .insert(schema.userBetCounter)
    .values({
      bucket,
      currency,
      payout,
      userId,
      wagered,
      window,
    })
    .onConflictDoUpdate({
      set: {
        payout: sql`${schema.userBetCounter.payout} + ${payout}`,
        updatedAt: new Date(),
        wagered: sql`${schema.userBetCounter.wagered} + ${wagered}`,
      },
      target: [
        schema.userBetCounter.userId,
        schema.userBetCounter.currency,
        schema.userBetCounter.window,
        schema.userBetCounter.bucket,
      ],
    })
    .returning()
  if (!counter) {
    throw new Error('Failed to update risk counter')
  }
  return counter
}

export interface BetRiskContext {
  amount: bigint
  currency: string
  game: string
  idempotencyKey: string
  userId: string
}

export async function assertBetAllowedInTransaction(
  tx: WalletTransaction,
  context: BetRiskContext,
) {
  const now = new Date()
  await advisoryLock(tx, LOCK_KEYS.exclusions(context.userId))
  const exclusions = await tx.query.userExclusion.findMany({
    where: and(
      eq(schema.userExclusion.userId, context.userId),
      eq(schema.userExclusion.active, true),
      lte(schema.userExclusion.startsAt, now),
      or(
        isNull(schema.userExclusion.expiresAt),
        gt(schema.userExclusion.expiresAt, now),
      ),
    ),
  })
  assertNoActiveExclusion(exclusions)

  await advisoryLock(tx, LOCK_KEYS.risk(context.userId, context.currency))

  const day = dayBucket(now)
  const week = weekBucket(now)
  const dayCounter = await incrementCounter(
    tx,
    context.userId,
    context.currency,
    'day',
    day,
    context.amount,
    0n,
  )
  const weekCounter = await incrementCounter(
    tx,
    context.userId,
    context.currency,
    'week',
    week,
    context.amount,
    0n,
  )
  const limits = await tx.query.userRiskLimit.findMany({
    where: and(
      eq(schema.userRiskLimit.userId, context.userId),
      eq(schema.userRiskLimit.currency, context.currency),
    ),
  })
  if (limits.length === 0) {
    return
  }

  const singleBetCap = stricterLimit(limits, 'singleBetCap')
  const dailyBetCap = stricterLimit(limits, 'dailyBetCap')
  const weeklyBetCap = stricterLimit(limits, 'weeklyBetCap')
  const dailyLossCap = stricterLimit(limits, 'dailyLossCap')
  const weeklyLossCap = stricterLimit(limits, 'weeklyLossCap')

  if (singleBetCap !== null && context.amount > singleBetCap) {
    throw riskRejected('single_bet_cap', 'Bet exceeds your single-bet limit')
  }
  if (dailyBetCap !== null && dayCounter.wagered > dailyBetCap) {
    throw riskRejected(
      'daily_bet_cap',
      'You have reached your daily wagering limit',
    )
  }
  if (weeklyBetCap !== null && weekCounter.wagered > weeklyBetCap) {
    throw riskRejected(
      'weekly_bet_cap',
      'You have reached your weekly wagering limit',
    )
  }
  if (
    dailyLossCap !== null &&
    dayCounter.wagered - dayCounter.payout > dailyLossCap
  ) {
    throw riskRejected(
      'daily_loss_cap',
      'You have reached your daily loss limit',
    )
  }
  if (
    weeklyLossCap !== null &&
    weekCounter.wagered - weekCounter.payout > weeklyLossCap
  ) {
    throw riskRejected(
      'weekly_loss_cap',
      'You have reached your weekly loss limit',
    )
  }
}

export async function recordBetPayoutInTransaction(
  tx: WalletTransaction,
  context: BetRiskContext,
  payout: bigint,
  occurredAt = new Date(),
) {
  if (payout <= 0n) {
    return
  }

  await advisoryLock(tx, LOCK_KEYS.risk(context.userId, context.currency))
  const now = occurredAt
  await incrementCounter(
    tx,
    context.userId,
    context.currency,
    'day',
    dayBucket(now),
    0n,
    payout,
  )
  await incrementCounter(
    tx,
    context.userId,
    context.currency,
    'week',
    weekBucket(now),
    0n,
    payout,
  )
}

export async function recordBetRefundInTransaction(
  tx: WalletTransaction,
  context: BetRiskContext,
  occurredAt = new Date(),
) {
  await advisoryLock(tx, LOCK_KEYS.risk(context.userId, context.currency))
  const now = occurredAt
  await tx
    .update(schema.userBetCounter)
    .set({
      updatedAt: now,
      wagered: sql`greatest(${schema.userBetCounter.wagered} - ${context.amount}, 0)`,
    })
    .where(
      and(
        eq(schema.userBetCounter.userId, context.userId),
        eq(schema.userBetCounter.currency, context.currency),
        eq(schema.userBetCounter.window, 'day'),
        eq(schema.userBetCounter.bucket, dayBucket(now)),
      ),
    )
  await tx
    .update(schema.userBetCounter)
    .set({
      updatedAt: now,
      wagered: sql`greatest(${schema.userBetCounter.wagered} - ${context.amount}, 0)`,
    })
    .where(
      and(
        eq(schema.userBetCounter.userId, context.userId),
        eq(schema.userBetCounter.currency, context.currency),
        eq(schema.userBetCounter.window, 'week'),
        eq(schema.userBetCounter.bucket, weekBucket(now)),
      ),
    )
}

/**
 * Records a wallet that went into debt because a payment was reversed after the
 * funds had already been spent. The debt is intentional, but it must surface as
 * a risk event so operators can decide whether to restrict the account.
 */
export async function recordChargebackDebtInTransaction(
  tx: WalletTransaction,
  input: {
    amount: bigint
    balanceAfter: bigint
    currency: string
    referenceId: string
    userId: string
  },
) {
  if (input.balanceAfter >= 0n) {
    return
  }
  const debt = -input.balanceAfter
  try {
    await tx
      .insert(schema.riskEvent)
      .values({
        dedupeKey: `chargeback_debt:${input.referenceId}`,
        details: {
          balanceAfter: input.balanceAfter.toString(),
          chargebackAmount: input.amount.toString(),
          debt: debt.toString(),
        },
        detector: 'chargeback_debt',
        id: randomUUID(),
        referenceId: input.referenceId,
        referenceType: WALLET_REFERENCES.depositRefund,
        severity: 'critical',
        type: 'chargeback_debt',
        userId: input.userId,
      })
      .onConflictDoNothing()
  } catch {
    // A risk event failure must never roll back a settled chargeback.
  }
}

export async function recordBetRejected(
  db: Db,
  context: BetRiskContext,
  code: RiskRuleCode,
) {
  try {
    await db
      .insert(schema.riskEvent)
      .values({
        dedupeKey: `bet_rejected:${context.userId}:${context.idempotencyKey}:${code}`,
        details: {
          amount: context.amount.toString(),
          currency: context.currency,
          game: context.game,
        },
        detector: code,
        id: randomUUID(),
        referenceId: context.idempotencyKey,
        referenceType: 'bet_idempotency_key',
        severity: 'warning',
        type: 'bet_rejected',
        userId: context.userId,
      })
      .onConflictDoNothing()
  } catch {
    // Risk event persistence must never mask the original rejection.
  }
}
