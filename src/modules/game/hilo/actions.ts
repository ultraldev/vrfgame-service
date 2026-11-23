import { and, eq } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { badRequest, conflict, notFound } from '@/lib/domain-errors'
import { advisoryLock, LOCK_KEYS } from '@/lib/locks'
import { formatAmount } from '@/lib/money'
import { parseStored } from '@/lib/stored'
import { consumeNonceInTransaction } from '@/modules/game/fairness'
import { getBetLimits, capPayout } from '@/modules/game/limits'
import { clampRtpBps, DEFAULT_GAME_RTP_BPS } from '@/modules/game/rtp'
import {
  ACTIVE_BET_STATUS,
  currencyInTransaction,
  formatMultiplierBps,
  walletInTransaction,
} from '@/modules/game/util'
import { recordBetPayoutInTransaction } from '@/modules/risk/service'
import { settleLockInTransaction } from '@/modules/wallet/ledger'
import { WALLET_REFERENCES } from '@/modules/wallet/util'

import {
  assertSameSeed,
  hiloActionRequestHash,
  isHiloActionReplay,
  withHiloAction,
} from './action'
import { HILO_SLUG, requireHiloGame } from './game'
import { gameResponse, guessResponse } from './response'
import { HiloBetResultSchema } from './schema'
import type { HiloActionMarker, HiloCashOutResponse } from './schema'
import type { HiloDirection } from './util'
import {
  bpsToCenti,
  canCashOutHilo,
  calculateHiloPayoutBps,
  compoundHiloMultiplierBps,
  didWin,
  drawHiloCard,
  getHiloMultiplierBps,
  hiloPayableMultiplierBps,
  HILO_MAX_ROUNDS,
  isValidDirection,
  readCumulativeMultiplierBps,
  readFairMultiplierBps,
} from './util'

export async function skipHiloCard(
  db: Db,
  config: AppConfig,
  userId: string,
  betId: string,
  idempotencyKey: string,
) {
  const game = await requireHiloGame(db)
  return db.transaction(async (tx) => {
    await advisoryLock(tx, LOCK_KEYS.hilo(userId))
    const [bet] = await tx
      .select()
      .from(schema.gameBet)
      .where(
        and(
          eq(schema.gameBet.id, betId),
          eq(schema.gameBet.userId, userId),
          eq(schema.gameBet.gameId, game.id),
        ),
      )
      .for('update')
    if (!bet) {
      throw notFound('Bet not found')
    }
    const result = parseStored(
      HiloBetResultSchema,
      bet.result,
      'game_bet.result',
      bet.id,
    )
    const action: HiloActionMarker = {
      key: idempotencyKey,
      requestHash: hiloActionRequestHash('skip', bet.id),
      type: 'skip',
    }
    if (isHiloActionReplay(result, action)) {
      const state = await walletInTransaction(tx, bet.walletId)
      return gameResponse(tx, bet, state.balance, state.lockedBalance)
    }
    if (bet.status !== ACTIVE_BET_STATUS) {
      throw badRequest('Game is not active')
    }
    if (result.rounds.length >= HILO_MAX_ROUNDS) {
      throw badRequest(
        `This game has reached its ${HILO_MAX_ROUNDS}-round limit; cash out to return your stake`,
      )
    }

    const seed = await consumeNonceInTransaction(tx, config, userId, game.id)
    assertSameSeed(bet.seedId, seed.seedId)
    const card = drawHiloCard(seed.serverSeed, bet.clientSeed, seed.nonce)
    const updatedResult = withHiloAction(
      {
        ...result,
        currentCard: card,
        rounds: [...result.rounds, { card, nonce: seed.nonce, type: 'skip' }],
      },
      action,
    )
    const [updated] = await tx
      .update(schema.gameBet)
      .set({ result: updatedResult })
      .where(eq(schema.gameBet.id, bet.id))
      .returning()
    if (!updated) {
      throw new Error('Failed to skip hilo card')
    }
    const state = await walletInTransaction(tx, bet.walletId)
    return gameResponse(tx, updated, state.balance, state.lockedBalance)
  })
}
export async function guessHiloCard(
  db: Db,
  config: AppConfig,
  userId: string,
  betId: string,
  direction: HiloDirection,
  idempotencyKey: string,
) {
  const game = await requireHiloGame(db)
  return db.transaction(async (tx) => {
    await advisoryLock(tx, LOCK_KEYS.hilo(userId))
    const [bet] = await tx
      .select()
      .from(schema.gameBet)
      .where(
        and(
          eq(schema.gameBet.id, betId),
          eq(schema.gameBet.userId, userId),
          eq(schema.gameBet.gameId, game.id),
        ),
      )
      .for('update')
    if (!bet) {
      throw notFound('Bet not found')
    }
    const result = parseStored(
      HiloBetResultSchema,
      bet.result,
      'game_bet.result',
      bet.id,
    )
    const action: HiloActionMarker = {
      key: idempotencyKey,
      requestHash: hiloActionRequestHash('guess', bet.id, direction),
      type: 'guess',
    }
    if (isHiloActionReplay(result, action)) {
      const lastRound = result.rounds.at(-1)
      if (lastRound?.type !== 'guess') {
        throw conflict('Stored hilo action result is incomplete')
      }
      const state = await walletInTransaction(tx, bet.walletId)
      const active = await currencyInTransaction(tx, bet.currency, 'hilo')
      return guessResponse(
        bet,
        result,
        lastRound.won === true,
        lastRound.card,
        active.decimals,
        state.balance,
        state.lockedBalance,
      )
    }
    if (bet.status !== ACTIVE_BET_STATUS) {
      throw badRequest('Game is not active')
    }
    if (result.rounds.length >= HILO_MAX_ROUNDS) {
      throw badRequest(
        `This game has reached its ${HILO_MAX_ROUNDS}-round limit; cash out to return your stake`,
      )
    }
    if (!isValidDirection(result.currentCard, direction)) {
      throw badRequest(`Direction ${direction} is not available for this card`)
    }

    const seed = await consumeNonceInTransaction(tx, config, userId, game.id)
    assertSameSeed(bet.seedId, seed.seedId)
    const nextCard = drawHiloCard(seed.serverSeed, bet.clientSeed, seed.nonce)
    const won = didWin(result.currentCard, nextCard, direction)
    const active = await currencyInTransaction(tx, bet.currency, 'hilo')
    if (!won) {
      const updatedResult = withHiloAction(
        {
          ...result,
          rounds: [
            ...result.rounds,
            {
              card: nextCard,
              currentCard: result.currentCard,
              direction,
              nonce: seed.nonce,
              type: 'guess' as const,
              won: false,
            },
          ],
        },
        action,
      )
      const settled = await settleLockInTransaction(tx, {
        idempotencyKey: `hilo:${bet.idempotencyKey}:settle`,
        lockedAmount: bet.amount,
        payout: 0n,
        reference: {
          referenceId: bet.id,
          referenceType: WALLET_REFERENCES.hiloPayout,
        },
        walletId: bet.walletId,
      })
      const [updated] = await tx
        .update(schema.gameBet)
        .set({ payout: 0n, result: updatedResult, status: 'lost' })
        .where(eq(schema.gameBet.id, bet.id))
        .returning()
      if (!updated || settled.lockedBalanceAfter === null) {
        throw new Error('Failed to settle losing hilo bet')
      }
      return guessResponse(
        updated,
        updatedResult,
        false,
        nextCard,
        active.decimals,
        settled.balanceAfter,
        settled.lockedBalanceAfter,
      )
    }

    const rtpBps = clampRtpBps(game.rtp ?? DEFAULT_GAME_RTP_BPS)
    const fairStepBps = getHiloMultiplierBps(result.currentCard, direction)
    const fairMultiplierBps = compoundHiloMultiplierBps(
      readFairMultiplierBps(result),
      fairStepBps,
    )
    const cumulativeMultiplierBps = hiloPayableMultiplierBps(
      { ...result, fairMultiplierBps },
      rtpBps,
    )
    const updatedResult = withHiloAction(
      {
        cumulativeMultiplierBps,
        cumulativeMultiplierCenti: bpsToCenti(cumulativeMultiplierBps),
        currentCard: nextCard,
        fairMultiplierBps,
        rounds: [
          ...result.rounds,
          {
            card: nextCard,
            currentCard: result.currentCard,
            direction,
            nonce: seed.nonce,
            type: 'guess' as const,
            won: true,
          },
        ],
      },
      action,
    )
    const [updated] = await tx
      .update(schema.gameBet)
      .set({ result: updatedResult })
      .where(eq(schema.gameBet.id, bet.id))
      .returning()
    if (!updated) {
      throw new Error('Failed to update winning hilo bet')
    }
    const state = await walletInTransaction(tx, bet.walletId)
    return guessResponse(
      updated,
      updatedResult,
      true,
      nextCard,
      active.decimals,
      state.balance,
      state.lockedBalance,
    )
  })
}
export async function cashOutHiloBet(
  db: Db,
  config: AppConfig,
  userId: string,
  betId: string,
  idempotencyKey: string,
): Promise<HiloCashOutResponse> {
  const game = await requireHiloGame(db)
  return db.transaction(async (tx) => {
    await advisoryLock(tx, LOCK_KEYS.hilo(userId))
    const [bet] = await tx
      .select()
      .from(schema.gameBet)
      .where(
        and(
          eq(schema.gameBet.id, betId),
          eq(schema.gameBet.userId, userId),
          eq(schema.gameBet.gameId, game.id),
        ),
      )
      .for('update')
    if (!bet) {
      throw notFound('Bet not found')
    }
    const result = parseStored(
      HiloBetResultSchema,
      bet.result,
      'game_bet.result',
      bet.id,
    )
    const action: HiloActionMarker = {
      key: idempotencyKey,
      requestHash: hiloActionRequestHash('cashout', bet.id),
      type: 'cashout',
    }
    if (isHiloActionReplay(result, action)) {
      const active = await currencyInTransaction(tx, bet.currency, 'hilo')
      const state = await walletInTransaction(tx, bet.walletId)
      return {
        balanceAfter: formatAmount(state.balance, active.decimals),
        betId: bet.id,
        lockedBalanceAfter: formatAmount(state.lockedBalance, active.decimals),
        multiplier: formatMultiplierBps(readCumulativeMultiplierBps(result)),
        payout: formatAmount(bet.payout, active.decimals),
        rounds: result.rounds,
        status: 'cashed_out',
      }
    }
    if (bet.status !== ACTIVE_BET_STATUS) {
      throw badRequest('Game is not active')
    }
    if (!canCashOutHilo(result)) {
      throw badRequest('Win at least one guess before cashing out')
    }

    const active = await currencyInTransaction(tx, bet.currency, 'hilo')
    const limits = await getBetLimits(tx, config, game.id, active)
    const payout = capPayout(
      calculateHiloPayoutBps(bet.amount, readCumulativeMultiplierBps(result)),
      limits.maxPayout,
    )
    await recordBetPayoutInTransaction(
      tx,
      {
        amount: bet.amount,
        currency: bet.currency,
        game: HILO_SLUG,
        idempotencyKey: bet.idempotencyKey,
        userId,
      },
      payout,
      bet.createdAt,
    )
    const settled = await settleLockInTransaction(tx, {
      idempotencyKey: `hilo:${bet.idempotencyKey}:settle`,
      lockedAmount: bet.amount,
      payout,
      reference: {
        referenceId: bet.id,
        referenceType: WALLET_REFERENCES.hiloPayout,
      },
      walletId: bet.walletId,
    })
    const updatedResult = withHiloAction(result, action)
    const [updated] = await tx
      .update(schema.gameBet)
      .set({ payout, result: updatedResult, status: 'cashed_out' })
      .where(eq(schema.gameBet.id, bet.id))
      .returning()
    if (!updated || settled.lockedBalanceAfter === null) {
      throw new Error('Failed to cash out hilo bet')
    }
    return {
      balanceAfter: formatAmount(settled.balanceAfter, active.decimals),
      betId: bet.id,
      lockedBalanceAfter: formatAmount(
        settled.lockedBalanceAfter,
        active.decimals,
      ),
      multiplier: formatMultiplierBps(
        readCumulativeMultiplierBps(updatedResult),
      ),
      payout: formatAmount(payout, active.decimals),
      rounds: updatedResult.rounds,
      status: 'cashed_out',
    }
  })
}
