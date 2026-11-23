import { and, desc, eq, inArray, lt, or } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'

import type { Db } from '@/db'
import * as schema from '@/db/schema'
import type { AppConfig } from '@/lib/config'
import { decodeCursor, pageFromRows } from '@/lib/cursor'
import { badRequest, notFound } from '@/lib/domain-errors'
import { formatAmount } from '@/lib/money'
import { decryptSeed } from '@/lib/seed-cipher'
import { parseStored } from '@/lib/stored'
import { getSeedById } from '@/modules/game/fairness'
import {
  ACTIVE_BET_STATUS,
  currencyInTransaction,
  formatMultiplierBps,
  walletInTransaction,
} from '@/modules/game/util'

import { requireHiloGame } from './game'
import { hiloStatus } from './response'
import { HiloBetResultSchema } from './schema'
import type {
  HiloGameResponse,
  HiloHistoryFilters,
  HiloHistoryResponse,
} from './schema'
import {
  availableDirections,
  drawHiloCard,
  readCumulativeMultiplierBps,
} from './util'

export async function getActiveHiloBet(db: Db, userId: string) {
  const game = await requireHiloGame(db)
  return db.transaction(async (tx) => {
    const bet = await tx.query.gameBet.findFirst({
      where: and(
        eq(schema.gameBet.userId, userId),
        eq(schema.gameBet.gameId, game.id),
        eq(schema.gameBet.status, ACTIVE_BET_STATUS),
      ),
    })
    if (!bet) {
      return null
    }
    const state = await walletInTransaction(tx, bet.walletId)
    const result = parseStored(
      HiloBetResultSchema,
      bet.result,
      'game_bet.result',
      bet.id,
    )
    const seed = await getSeedById(db, bet.seedId)
    const active = await currencyInTransaction(tx, bet.currency, 'hilo')
    return {
      amount: formatAmount(bet.amount, active.decimals),
      balanceAfter: formatAmount(state.balance, active.decimals),
      betId: bet.id,
      currency: bet.currency,
      currentCard: result.currentCard,
      directions: [...availableDirections(result.currentCard)],
      lockedBalanceAfter: formatAmount(state.lockedBalance, active.decimals),
      multiplier: formatMultiplierBps(readCumulativeMultiplierBps(result)),
      nextNonce: seed.nonce,
      rounds: result.rounds,
      serverSeedHash: seed.serverSeedHash,
      status: hiloStatus(bet.status),
    } satisfies HiloGameResponse
  })
}
export async function listHiloBets(
  db: Db,
  userId: string,
  query: HiloHistoryFilters,
): Promise<HiloHistoryResponse> {
  const game = await requireHiloGame(db)
  const filters: SQL[] = [
    eq(schema.gameBet.userId, userId),
    eq(schema.gameBet.gameId, game.id),
  ]
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor)
    const createdAt = new Date(cursor.createdAt)
    const condition = or(
      lt(schema.gameBet.createdAt, createdAt),
      and(
        eq(schema.gameBet.createdAt, createdAt),
        lt(schema.gameBet.id, cursor.id),
      ),
    )
    if (condition) {
      filters.push(condition)
    }
  }

  const rows = await db.query.gameBet.findMany({
    limit: query.limit + 1,
    orderBy: [desc(schema.gameBet.createdAt), desc(schema.gameBet.id)],
    where: and(...filters),
  })
  const { nextCursor, page } = pageFromRows(rows, query.limit)
  const codes = [...new Set(page.map((bet) => bet.currency))]
  const currencies = codes.length
    ? await db
        .select()
        .from(schema.currency)
        .where(inArray(schema.currency.code, codes))
    : []
  const decimals = new Map(
    currencies.map((currency) => [currency.code, currency.decimals]),
  )
  return {
    items: page.map((bet) => {
      const scale = decimals.get(bet.currency)
      if (scale === undefined) {
        throw new Error(`Currency missing for hilo bet ${bet.id}`)
      }
      const result = parseStored(
        HiloBetResultSchema,
        bet.result,
        'game_bet.result',
        bet.id,
      )
      return {
        amount: formatAmount(bet.amount, scale),
        clientSeed: bet.clientSeed,
        createdAt: bet.createdAt.toISOString(),
        currency: bet.currency,
        guesses: result.rounds.filter((round) => round.type === 'guess').length,
        id: bet.id,
        multiplier: formatMultiplierBps(readCumulativeMultiplierBps(result)),
        nonce: bet.nonce,
        payout: formatAmount(bet.payout, scale),
        rounds: result.rounds,
        status: hiloStatus(bet.status),
      }
    }),
    nextCursor,
  }
}
export async function verifyHiloBet(
  db: Db,
  config: AppConfig,
  userId: string,
  betId: string,
) {
  const game = await requireHiloGame(db)
  const bet = await db.query.gameBet.findFirst({
    where: and(
      eq(schema.gameBet.id, betId),
      eq(schema.gameBet.userId, userId),
      eq(schema.gameBet.gameId, game.id),
    ),
  })
  if (!bet) {
    throw notFound('Bet not found')
  }
  if (bet.status === ACTIVE_BET_STATUS) {
    throw badRequest('Verification is available after the game ends')
  }

  const result = parseStored(
    HiloBetResultSchema,
    bet.result,
    'game_bet.result',
    bet.id,
  )
  const seed = await getSeedById(db, bet.seedId)
  const decryptedSeed = decryptSeed(seed.serverSeed, config)
  const expectedCards = result.rounds.map((round) =>
    drawHiloCard(
      decryptedSeed,
      bet.clientSeed,
      round.nonce,
      bet.fairnessAlgorithmVersion,
    ),
  )
  const cards = result.rounds.map((round) => round.card)
  const base = {
    betId: bet.id,
    cards,
    clientSeed: bet.clientSeed,
    expectedCards,
    nonce: bet.nonce,
    serverSeedHash: seed.serverSeedHash,
    valid: cards.join(',') === expectedCards.join(','),
  }

  if (seed.status !== 'revealed') {
    return {
      ...base,
      message: 'Server seed is not revealed yet',
      serverSeed: null,
    }
  }

  return {
    ...base,
    message: 'Verification data is complete',
    serverSeed: decryptedSeed,
  }
}
