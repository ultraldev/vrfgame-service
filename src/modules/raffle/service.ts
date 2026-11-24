import { createHash, randomBytes, randomUUID } from 'node:crypto'

import { and, desc, eq, inArray, sql } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { currency as findCurrency } from '@/lib/currency'
import { conflict, failedDependency, notFound } from '@/lib/domain-errors'
import { findErrorCode } from '@/lib/errors'
import { parseAmount } from '@/lib/money'
import { decryptSeed, encryptSeed } from '@/lib/seed-cipher'
import {
  assertIdempotentRequest,
  hashGameBetRequest,
} from '@/modules/game/bets'
import {
  FAIRNESS_ALGORITHM_VERSION,
  pfRangedInt,
} from '@/modules/game/fairness'
import {
  assertBetAmount,
  assertBettingCurrency,
  getDefaultBetLimits,
} from '@/modules/game/limits'
import {
  assertBetAllowedInTransaction,
  recordBetPayoutInTransaction,
  recordBetRejected,
} from '@/modules/risk/service'
import { isRiskRejection } from '@/modules/risk/util'
import {
  creditInTransaction,
  debitInTransaction,
  finalBalanceAfter,
} from '@/modules/wallet/ledger'
import { ensureWallet } from '@/modules/wallet/service'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import { requireRound } from './context'
import type { RaffleRoundRow, RaffleSkuRow } from './context'
import type { RaffleEntryResponse } from './schema'
import {
  computeRaffleCapacity,
  RAFFLE_SHARE_PRICE,
  raffleResolution,
} from './util'
import { entryResponse } from './view'

type WalletTransaction = Parameters<Parameters<Db['transaction']>[0]>[0]

interface EnterRaffleInput {
  idempotencyKey: string
  shares: number
}

export async function openRoundForSkuInTransaction(
  tx: WalletTransaction,
  config: AppConfig,
  sku: RaffleSkuRow,
) {
  const open = await tx.query.raffleRound.findFirst({
    where: and(
      eq(schema.raffleRound.skuId, sku.id),
      inArray(schema.raffleRound.status, ['open', 'drawing']),
    ),
  })
  if (open) {
    return open
  }

  const [latest, active] = await Promise.all([
    tx.query.raffleRound.findFirst({
      orderBy: [desc(schema.raffleRound.roundNumber)],
      where: eq(schema.raffleRound.skuId, sku.id),
    }),
    findCurrency(tx, sku.payoutCurrency),
  ])
  const sharePrice = parseAmount(RAFFLE_SHARE_PRICE, active.decimals)
  const capacity = computeRaffleCapacity(
    sku.payoutAmount,
    sharePrice,
    sku.tauBps,
  )
  const serverSeed = randomBytes(32).toString('hex')
  const startsAt = new Date()
  const [created] = await tx
    .insert(schema.raffleRound)
    .values({
      botShares: 0,
      capacity,
      earlyWindowSec: sku.earlyWindowSec,
      endsAt: new Date(startsAt.getTime() + sku.durationSec * 1000),
      fairnessAlgorithmVersion: FAIRNESS_ALGORITHM_VERSION,
      giftCapBps: sku.giftCapBps,
      id: randomUUID(),
      payoutAmount: sku.payoutAmount,
      payoutCurrency: sku.payoutCurrency,
      roundNumber: (latest?.roundNumber ?? 0) + 1,
      serverSeed: encryptSeed(serverSeed, config),
      serverSeedHash: createHash('sha256').update(serverSeed).digest('hex'),
      sharePrice,
      skuId: sku.id,
      sold: 0,
      soldGift: 0,
      startsAt,
      status: 'open',
      tauBps: sku.tauBps,
      tauEarlyBps: sku.tauEarlyBps,
      winnerIsPlatform: false,
    })
    .onConflictDoNothing()
    .returning()
  if (!created) {
    const existing = await tx.query.raffleRound.findFirst({
      where: and(
        eq(schema.raffleRound.skuId, sku.id),
        inArray(schema.raffleRound.status, ['open', 'drawing']),
      ),
    })
    if (!existing) {
      throw failedDependency('Failed to open raffle round')
    }
    return existing
  }
  return created
}

export async function ensureOpenRaffleRounds(db: Db, config: AppConfig) {
  const skus = await db.query.raffleSku.findMany({
    where: eq(schema.raffleSku.status, 'active'),
  })
  for (const sku of skus) {
    await db.transaction((tx) => openRoundForSkuInTransaction(tx, config, sku))
  }
}

async function refundRound(tx: WalletTransaction, round: RaffleRoundRow) {
  const entries = await tx
    .select()
    .from(schema.raffleEntry)
    .where(
      and(
        eq(schema.raffleEntry.roundId, round.id),
        eq(schema.raffleEntry.refunded, false),
      ),
    )
  for (const entry of entries) {
    await creditInTransaction(tx, {
      amount: entry.amount,
      idempotencyKey: `raffle-refund:${entry.id}`,
      reference: {
        referenceId: entry.id,
        referenceType: WALLET_REFERENCES.raffleRefund,
      },
      walletId: entry.walletId,
    })
    await tx
      .update(schema.raffleEntry)
      .set({ refunded: true })
      .where(eq(schema.raffleEntry.id, entry.id))
  }
}

async function drawRound(
  tx: WalletTransaction,
  config: AppConfig,
  round: RaffleRoundRow,
) {
  if (!round.serverSeed || round.sold <= 0) {
    throw conflict('Raffle round cannot be drawn')
  }
  const winningNumber =
    pfRangedInt(
      decryptSeed(round.serverSeed, config),
      round.id,
      0,
      0,
      round.sold,
      round.fairnessAlgorithmVersion,
    ) + 1
  const winner = await tx.query.raffleEntry.findFirst({
    where: and(
      eq(schema.raffleEntry.roundId, round.id),
      sql`${schema.raffleEntry.firstNumber} <= ${winningNumber}`,
      sql`${schema.raffleEntry.lastNumber} >= ${winningNumber}`,
    ),
  })
  if (!winner) {
    throw failedDependency('Raffle winning entry is missing')
  }

  await recordBetPayoutInTransaction(
    tx,
    {
      amount: winner.amount,
      currency: winner.currency,
      game: 'raffle',
      idempotencyKey: winner.idempotencyKey,
      userId: winner.userId,
    },
    round.payoutAmount,
    winner.createdAt,
  )
  await creditInTransaction(tx, {
    amount: round.payoutAmount,
    idempotencyKey: `raffle-prize:${round.id}`,
    reference: {
      referenceId: round.id,
      referenceType: WALLET_REFERENCES.rafflePrize,
    },
    walletId: winner.walletId,
  })
  await tx
    .update(schema.raffleRound)
    .set({
      settledAt: new Date(),
      status: 'settled',
      winnerIsPlatform: false,
      winnerUserId: winner.userId,
      winningNumber,
    })
    .where(eq(schema.raffleRound.id, round.id))
}

export function settleRaffleRoundIfDue(
  db: Db,
  config: AppConfig,
  roundId: string,
) {
  return db.transaction(async (tx) => {
    const [round] = await tx
      .select()
      .from(schema.raffleRound)
      .where(eq(schema.raffleRound.id, roundId))
      .for('update')
    if (!round || round.status !== 'open') {
      return null
    }
    const resolution = raffleResolution(round)
    if (resolution === 'wait') {
      return null
    }

    await tx
      .update(schema.raffleRound)
      .set({ status: 'drawing' })
      .where(eq(schema.raffleRound.id, round.id))

    if (resolution === 'draw') {
      await drawRound(tx, config, round)
    } else {
      await refundRound(tx, round)
      await tx
        .update(schema.raffleRound)
        .set({ settledAt: new Date(), status: 'voided' })
        .where(eq(schema.raffleRound.id, round.id))
    }

    const sku = await tx.query.raffleSku.findFirst({
      where: eq(schema.raffleSku.id, round.skuId),
    })
    if (sku?.status === 'active') {
      await openRoundForSkuInTransaction(tx, config, sku)
    }
    return await tx.query.raffleRound.findFirst({
      where: eq(schema.raffleRound.id, round.id),
    })
  })
}

export async function settleDueRaffleRounds(db: Db, config: AppConfig) {
  const rounds = await db.query.raffleRound.findMany({
    where: eq(schema.raffleRound.status, 'open'),
  })
  const settled: string[] = []
  for (const round of rounds) {
    if (raffleResolution(round) !== 'wait') {
      const result = await settleRaffleRoundIfDue(db, config, round.id)
      if (result) {
        settled.push(result.id)
      }
    }
  }
  return settled
}

export async function enterRaffleRound(
  db: Db,
  config: AppConfig,
  userId: string,
  roundId: string,
  input: EnterRaffleInput,
): Promise<RaffleEntryResponse> {
  const round = await requireRound(db, roundId)
  const requestHash = hashGameBetRequest('raffle', {
    roundId,
    shares: input.shares,
  })
  const existing = await db.query.raffleEntry.findFirst({
    where: and(
      eq(schema.raffleEntry.roundId, roundId),
      eq(schema.raffleEntry.userId, userId),
      eq(schema.raffleEntry.idempotencyKey, input.idempotencyKey),
    ),
  })
  if (existing) {
    assertIdempotentRequest(existing.requestHash, requestHash)
    const wallet = await ensureWallet(db, userId, existing.currency)
    const balance = await finalBalanceAfter(db, wallet.id, [
      `raffle-entry:${roundId}:${input.idempotencyKey}`,
    ])
    if (balance === null) {
      throw failedDependency('Raffle entry balance transaction is missing')
    }
    return entryResponse(db, config, existing, balance)
  }

  const active = await findCurrency(db, round.payoutCurrency)
  assertBettingCurrency(active)
  const amount = round.sharePrice * BigInt(input.shares)
  const limits = getDefaultBetLimits(config, active)
  assertBetAmount(amount, limits)
  const wallet = await ensureWallet(db, userId, active.code)
  const riskContext = {
    amount,
    currency: active.code,
    game: 'raffle',
    idempotencyKey: input.idempotencyKey,
    userId,
  }

  try {
    const result = await db.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(schema.raffleRound)
        .where(eq(schema.raffleRound.id, roundId))
        .for('update')
      if (!locked) {
        throw notFound('Raffle round not found')
      }
      if (locked.status !== 'open') {
        throw conflict('This raffle is no longer open')
      }
      if (locked.endsAt.getTime() <= Date.now()) {
        throw conflict('This raffle has ended')
      }
      if (locked.sold + input.shares > locked.capacity) {
        throw conflict('Not enough raffle shares remaining')
      }
      await assertBetAllowedInTransaction(tx, riskContext)
      const entryId = randomUUID()
      const debit = await debitInTransaction(tx, {
        amount,
        idempotencyKey: `raffle-entry:${roundId}:${input.idempotencyKey}`,
        reference: {
          referenceId: entryId,
          referenceType: WALLET_REFERENCES.raffleEntry,
        },
        walletId: wallet.id,
      })
      const [created] = await tx
        .insert(schema.raffleEntry)
        .values({
          amount,
          currency: active.code,
          firstNumber: locked.sold + 1,
          id: entryId,
          idempotencyKey: input.idempotencyKey,
          lastNumber: locked.sold + input.shares,
          requestHash,
          roundId,
          shareCount: input.shares,
          userId,
          walletId: wallet.id,
        })
        .returning()
      if (!created) {
        throw failedDependency('Failed to record raffle entry')
      }
      const [updated] = await tx
        .update(schema.raffleRound)
        .set({ sold: locked.sold + input.shares })
        .where(
          and(
            eq(schema.raffleRound.id, roundId),
            eq(schema.raffleRound.status, 'open'),
            sql`${schema.raffleRound.sold} + ${input.shares} <= ${schema.raffleRound.capacity}`,
          ),
        )
        .returning()
      if (!updated) {
        throw conflict('Raffle round was filled by another player')
      }
      return { balanceAfter: debit.balanceAfter, entry: created }
    })

    return entryResponse(db, config, result.entry, result.balanceAfter)
  } catch (error) {
    if (isRiskRejection(error)) {
      await recordBetRejected(db, riskContext, error.code)
      throw error
    }
    if (findErrorCode(error) !== '23505') {
      throw error
    }
    const replay = await db.query.raffleEntry.findFirst({
      where: and(
        eq(schema.raffleEntry.roundId, roundId),
        eq(schema.raffleEntry.userId, userId),
        eq(schema.raffleEntry.idempotencyKey, input.idempotencyKey),
      ),
    })
    if (!replay) {
      throw error
    }
    assertIdempotentRequest(replay.requestHash, requestHash)
    const balance = await finalBalanceAfter(db, wallet.id, [
      `raffle-entry:${roundId}:${input.idempotencyKey}`,
    ])
    if (balance === null) {
      throw failedDependency('Raffle entry balance transaction is missing', {
        cause: error,
      })
    }
    return entryResponse(db, config, replay, balance)
  }
}
