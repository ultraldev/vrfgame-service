import { randomUUID } from 'node:crypto'

import { and, eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { currency as findCurrency } from '@/lib/currency'
import { conflict, notFound } from '@/lib/domain-errors'
import { advisoryLock, LOCK_KEYS } from '@/lib/locks'
import { parseAmount } from '@/lib/money'
import {
  assertIdempotentRequest,
  findGameBet,
  hashGameBetRequest,
} from '@/modules/game/bets'
import {
  consumeNonceInTransaction,
  FAIRNESS_ALGORITHM_VERSION,
} from '@/modules/game/fairness'
import {
  assertBetAmount,
  assertBettingCurrency,
  getBetLimits,
} from '@/modules/game/limits'
import { gameSeedOperations } from '@/modules/game/single-shot'
import { ACTIVE_BET_STATUS, walletInTransaction } from '@/modules/game/util'
import {
  assertBetAllowedInTransaction,
  recordBetRejected,
} from '@/modules/risk/service'
import { isRiskRejection } from '@/modules/risk/util'
import { lockInTransaction } from '@/modules/wallet/ledger'
import { ensureWallet } from '@/modules/wallet/service'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import { HILO_SLUG, requireHiloGame } from './game'
import { gameResponse } from './response'
import type { HiloStartRequest } from './schema'
import { drawHiloCard, HILO_ONE_BPS } from './util'

const hiloSeeds = gameSeedOperations(HILO_SLUG, 'Hilo')

interface HiloStartInput extends HiloStartRequest {
  idempotencyKey: string
}

export function getHiloActiveSeed(db: Db, config: AppConfig, userId: string) {
  return hiloSeeds.active(db, config, userId)
}

export function rotateHiloSeed(db: Db, config: AppConfig, userId: string) {
  return hiloSeeds.rotate(db, config, userId)
}

export async function startHiloBet(
  db: Db,
  config: AppConfig,
  userId: string,
  input: HiloStartInput,
) {
  const [game, active] = await Promise.all([
    requireHiloGame(db),
    findCurrency(db, input.currency),
  ])
  const amount = parseAmount(input.amount, active.decimals)
  const requestHash = hashGameBetRequest(HILO_SLUG, {
    amount,
    clientSeed: input.clientSeed,
    currency: active.code,
  })
  const existing = await findGameBet(db, userId, input.idempotencyKey)
  const wallet = await ensureWallet(db, userId, active.code)
  if (existing) {
    assertIdempotentRequest(existing.requestHash, requestHash)
    const currentWallet = await db.query.wallet.findFirst({
      where: eq(schema.wallet.id, wallet.id),
    })
    if (!currentWallet) {
      throw notFound('Wallet not found')
    }
    return gameResponse(
      db,
      existing,
      currentWallet.balance,
      currentWallet.lockedBalance,
    )
  }

  assertBettingCurrency(active)
  const limits = await getBetLimits(db, config, game.id, active)
  assertBetAmount(amount, limits)
  const riskContext = {
    amount,
    currency: active.code,
    game: HILO_SLUG,
    idempotencyKey: input.idempotencyKey,
    userId,
  }

  try {
    const settlement = await db.transaction(async (tx) => {
      await advisoryLock(tx, LOCK_KEYS.hilo(userId))
      const existingInTx = await tx.query.gameBet.findFirst({
        where: and(
          eq(schema.gameBet.userId, userId),
          eq(schema.gameBet.idempotencyKey, input.idempotencyKey),
        ),
      })
      if (existingInTx) {
        assertIdempotentRequest(existingInTx.requestHash, requestHash)
        const state = await walletInTransaction(tx, wallet.id)
        return {
          balanceAfter: state.balance,
          bet: existingInTx,
          lockedBalanceAfter: state.lockedBalance,
        }
      }

      const activeBet = await tx.query.gameBet.findFirst({
        where: and(
          eq(schema.gameBet.userId, userId),
          eq(schema.gameBet.gameId, game.id),
          eq(schema.gameBet.status, ACTIVE_BET_STATUS),
        ),
      })
      if (activeBet) {
        throw conflict('You already have an active hilo game')
      }

      await assertBetAllowedInTransaction(tx, riskContext)
      const seed = await consumeNonceInTransaction(tx, config, userId, game.id)
      const currentCard = drawHiloCard(
        seed.serverSeed,
        input.clientSeed,
        seed.nonce,
      )
      const betId = randomUUID()
      const locked = await lockInTransaction(tx, {
        amount,
        idempotencyKey: `hilo:${input.idempotencyKey}:lock`,
        reference: {
          referenceId: betId,
          referenceType: WALLET_REFERENCES.hiloBet,
        },
        walletId: wallet.id,
      })
      const [bet] = await tx
        .insert(schema.gameBet)
        .values({
          amount,
          clientSeed: input.clientSeed,
          currency: active.code,
          fairnessAlgorithmVersion: FAIRNESS_ALGORITHM_VERSION,
          gameId: game.id,
          id: betId,
          idempotencyKey: input.idempotencyKey,
          nonce: seed.nonce,
          payout: 0n,
          requestHash,
          result: {
            cumulativeMultiplierBps: HILO_ONE_BPS,
            cumulativeMultiplierCenti: 100,
            currentCard,
            fairMultiplierBps: HILO_ONE_BPS,
            rounds: [{ card: currentCard, nonce: seed.nonce, type: 'deal' }],
          },
          seedId: seed.seedId,
          status: ACTIVE_BET_STATUS,
          userId,
          walletId: wallet.id,
        })
        .returning()
      if (!bet || locked.lockedBalanceAfter === null) {
        throw new Error('Failed to start hilo bet')
      }

      await tx
        .insert(schema.userRecentGame)
        .values({ gameId: game.id, userId })
        .onConflictDoUpdate({
          set: { playedAt: new Date() },
          target: [schema.userRecentGame.userId, schema.userRecentGame.gameId],
        })

      return {
        balanceAfter: locked.balanceAfter,
        bet,
        lockedBalanceAfter: locked.lockedBalanceAfter,
      }
    })

    return gameResponse(
      db,
      settlement.bet,
      settlement.balanceAfter,
      settlement.lockedBalanceAfter,
    )
  } catch (error) {
    if (isRiskRejection(error)) {
      await recordBetRejected(db, riskContext, error.code)
    }
    throw error
  }
}

export { cashOutHiloBet, guessHiloCard, skipHiloCard } from './actions'
export { getActiveHiloBet, listHiloBets, verifyHiloBet } from './queries'
